/**
 * Fiber AI Meter Gateway (HTTP 402 Payment Required + Nervos Fiber Network)
 * - Issues Fiber invoice challenges on unpaid AI API calls (HTTP 402)
 * - Verifies SHA-256 HTLC preimage (payment_preimage -> payment_hash)
 * - Enforces anti-replay receipt ledger (rejects reused payment hashes/preimages)
 * - Enforces per-call and per-session USD budget guardrails
 * Zero external dependencies (Node 20+ ESM).
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { FiberRpcClient, verifyPreimage } from './fiber-rpc.mjs';
import {
  LLM_MODELS,
  quoteLlmCall,
  compare8020Routing,
  comparePaymentRails
} from './models.mjs';

export const MAX_BODY_BYTES = 1_048_576; // 1 MB HTTP JSON body cap
export const MAX_PENDING_CHALLENGES = 10_000;
export const MAX_LEDGER_ENTRIES = 10_000;
const HEX_64_RE = /^(?:0x)?[0-9a-f]{64}$/i;

export class MeterGateway {
  constructor({
    fiberClient = null,
    rpcUrl = process.env.FIBER_RPC_URL || '',
    maxCallUsd = 0.25,
    maxSessionUsd = 2.00,
    gatewayMarginPct = 5,
    invoiceExpirySec = 300
  } = {}) {
    this.fiber = fiberClient || new FiberRpcClient({ rpcUrl });
    this.maxCallUsd = Number(maxCallUsd);
    this.maxSessionUsd = Number(maxSessionUsd);
    this.gatewayMarginPct = Number(gatewayMarginPct);
    this.invoiceExpirySec = Number(invoiceExpirySec);
    if (!Number.isFinite(this.maxCallUsd) || this.maxCallUsd <= 0) {
      throw new RangeError('maxCallUsd must be a positive finite number');
    }
    if (!Number.isFinite(this.maxSessionUsd) || this.maxSessionUsd <= 0) {
      throw new RangeError('maxSessionUsd must be a positive finite number');
    }
    if (!Number.isFinite(this.gatewayMarginPct) || this.gatewayMarginPct < 0) {
      throw new RangeError('gatewayMarginPct must be a non-negative finite number');
    }
    if (!Number.isFinite(this.invoiceExpirySec) || this.invoiceExpirySec <= 0) {
      throw new RangeError('invoiceExpirySec must be a positive finite number');
    }

    // Pending challenges: payment_hash -> challenge metadata (bounded + TTL swept)
    this.pendingChallenges = new Map();
    // Settled anti-replay ledger: payment_hash -> receipt
    this.settledReceipts = new Map();
    this.usedPreimages = new Set();
    // Session spend tracker: sessionId -> totalUsd
    this.sessionSpend = new Map();
    this.ledger = [];
  }

  _pruneExpiredChallenges(nowMs = Date.now()) {
    for (const [hash, ch] of this.pendingChallenges.entries()) {
      if (nowMs > Date.parse(ch.expiresAt)) {
        this.pendingChallenges.delete(hash);
      }
    }
    while (this.pendingChallenges.size >= MAX_PENDING_CHALLENGES) {
      const oldestKey = this.pendingChallenges.keys().next().value;
      if (!oldestKey) break;
      this.pendingChallenges.delete(oldestKey);
    }
  }

  getSessionSpend(sessionId = 'default') {
    return Number((this.sessionSpend.get(sessionId) || 0).toFixed(8));
  }

  checkBudget({ sessionId = 'default', callUsd }) {
    if (callUsd > this.maxCallUsd) {
      return {
        ok: false,
        code: 'BUDGET_CALL_EXCEEDED',
        message: `Call cost $${callUsd.toFixed(6)} exceeds per-call guardrail $${this.maxCallUsd.toFixed(4)}`,
        callUsd,
        maxCallUsd: this.maxCallUsd,
        sessionSpendUsd: this.getSessionSpend(sessionId),
        maxSessionUsd: this.maxSessionUsd
      };
    }
    const current = this.getSessionSpend(sessionId);
    const projected = Number((current + callUsd).toFixed(8));
    if (projected > this.maxSessionUsd) {
      return {
        ok: false,
        code: 'BUDGET_SESSION_EXCEEDED',
        message: `Projected session spend $${projected.toFixed(6)} exceeds session cap $${this.maxSessionUsd.toFixed(4)}`,
        callUsd,
        maxCallUsd: this.maxCallUsd,
        sessionSpendUsd: current,
        projectedSessionUsd: projected,
        maxSessionUsd: this.maxSessionUsd
      };
    }
    return {
      ok: true,
      callUsd,
      sessionSpendUsd: current,
      projectedSessionUsd: projected,
      remainingSessionUsd: Number((this.maxSessionUsd - projected).toFixed(8))
    };
  }

  async createChallenge({
    modelId = 'deepseek-chat-v3',
    inputTokens = 1000,
    outputTokens = 500,
    asset = 'CKB',
    sessionId = 'default',
    promptSummary = 'metered-ai-call'
  } = {}) {
    const quote = quoteLlmCall({
      modelId,
      inputTokens,
      outputTokens,
      asset,
      gatewayMarginPct: this.gatewayMarginPct
    });

    const budget = this.checkBudget({ sessionId, callUsd: quote.totalUsd });
    if (!budget.ok) {
      return { status: 403, error: budget };
    }

    const description = `fiber-ai-meter:${quote.modelId}:${quote.inputTokens}in/${quote.outputTokens}out:${quote.asset}`;
    const inv = await this.fiber.newInvoice({
      amount: quote.amountAtomic,
      description,
      expiry: this.invoiceExpirySec,
      asset: quote.asset
    });

    const paymentHash = String(inv.payment_hash || inv.invoice?.data?.payment_hash || '').trim().toLowerCase();
    if (!HEX_64_RE.test(paymentHash)) {
      throw new Error('Fiber RPC returned invalid or empty payment_hash');
    }
    if (this.pendingChallenges.has(paymentHash) || this.settledReceipts.has(paymentHash)) {
      throw new Error('Duplicate payment_hash returned by Fiber RPC');
    }
    this._pruneExpiredChallenges();
    const challenge = {
      payment_hash: paymentHash,
      invoice_address: inv.invoice_address,
      quote,
      sessionId,
      promptSummary,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + this.invoiceExpirySec * 1000).toISOString(),
      mode: this.fiber.mode
    };
    this.pendingChallenges.set(paymentHash, challenge);
    return { status: 402, challenge };
  }

  async verifyAndConsumeReceipt({ paymentHash, paymentPreimage, sessionId = 'default' }) {
    const normHash = String(paymentHash || '').trim().toLowerCase();
    const normPreimage = String(paymentPreimage || '').trim().toLowerCase();

    if (!normHash || !normPreimage || !HEX_64_RE.test(normHash) || !HEX_64_RE.test(normPreimage)) {
      return {
        ok: false,
        status: 402,
        code: 'MISSING_PAYMENT_PROOF',
        message: 'Valid 32-byte hex payment_hash and payment_preimage are required'
      };
    }

    // 1. Anti-replay guard
    if (this.settledReceipts.has(normHash) || this.usedPreimages.has(normPreimage)) {
      return {
        ok: false,
        status: 409,
        code: 'REPLAY_DETECTED',
        message: 'Payment hash or preimage has already been consumed by the anti-replay ledger'
      };
    }

    // 2. Lookup pending challenge
    const challenge = this.pendingChallenges.get(normHash);
    if (!challenge) {
      return {
        ok: false,
        status: 404,
        code: 'INVOICE_NOT_FOUND',
        message: 'No pending Fiber invoice challenge matches this payment_hash'
      };
    }

    if (Date.now() > Date.parse(challenge.expiresAt)) {
      this.pendingChallenges.delete(normHash);
      return {
        ok: false,
        status: 410,
        code: 'INVOICE_EXPIRED',
        message: 'Fiber invoice challenge expired'
      };
    }

    // 3. Cryptographic SHA-256 HTLC preimage proof
    if (!verifyPreimage(normPreimage, normHash)) {
      return {
        ok: false,
        status: 402,
        code: 'INVALID_PREIMAGE',
        message: 'SHA-256(payment_preimage) does not match payment_hash'
      };
    }

    // 4. Budget re-check strictly bound to challenge.sessionId (prevents session rotation bypass)
    const boundSession = challenge.sessionId || 'default';
    if (sessionId && sessionId !== 'default' && sessionId !== boundSession) {
      return {
        ok: false,
        status: 403,
        code: 'SESSION_MISMATCH',
        message: `Settlement session '${sessionId}' does not match invoice session '${boundSession}'`
      };
    }
    const activeSession = boundSession;
    const budget = this.checkBudget({ sessionId: activeSession, callUsd: challenge.quote.totalUsd });
    if (!budget.ok) {
      return { ok: false, status: 403, code: budget.code, message: budget.message, budget };
    }

    // 5. Commit to anti-replay ledger & update session spend
    const receiptId = 'rcpt_' + crypto.randomBytes(8).toString('hex');
    const settledAt = new Date().toISOString();
    const receipt = {
      receiptId,
      payment_hash: normHash,
      payment_preimage: normPreimage,
      invoice_address: challenge.invoice_address,
      sessionId: activeSession,
      modelId: challenge.quote.modelId,
      inputTokens: challenge.quote.inputTokens,
      outputTokens: challenge.quote.outputTokens,
      asset: challenge.quote.asset,
      amountAtomic: challenge.quote.amountAtomic,
      amountDisplay: challenge.quote.amountDisplay,
      totalUsd: challenge.quote.totalUsd,
      settledAt,
      mode: this.fiber.mode
    };

    this.pendingChallenges.delete(normHash);
    this.settledReceipts.set(normHash, receipt);
    this.usedPreimages.add(normPreimage);
    this.sessionSpend.set(activeSession, Number((this.getSessionSpend(activeSession) + challenge.quote.totalUsd).toFixed(8)));
    this.ledger.push(receipt);
    if (this.ledger.length > MAX_LEDGER_ENTRIES) {
      this.ledger.shift();
    }

    return {
      ok: true,
      status: 200,
      receipt,
      sessionSpendUsd: this.getSessionSpend(activeSession),
      remainingSessionUsd: Number((this.maxSessionUsd - this.getSessionSpend(activeSession)).toFixed(8))
    };
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error('Request body exceeds 1MB limit');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-fiber-payment-hash, x-fiber-preimage, x-session-id',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    ...extraHeaders
  });
  res.end(body);
}

export function createMeterServer(options = {}) {
  const gateway = options.gateway || new MeterGateway(options);

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, x-fiber-payment-hash, x-fiber-preimage, x-session-id',
        'access-control-allow-methods': 'GET, POST, OPTIONS'
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;

    try {
      if (req.method === 'GET' && path === '/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'fiber-ai-meter',
          mode: gateway.fiber.mode,
          settledCalls: gateway.ledger.length,
          maxCallUsd: gateway.maxCallUsd,
          maxSessionUsd: gateway.maxSessionUsd
        });
      }

      if (req.method === 'GET' && path === '/v1/models') {
        return sendJson(res, 200, {
          count: LLM_MODELS.length,
          models: LLM_MODELS,
          routing8020Example: compare8020Routing()
        });
      }

      if (req.method === 'GET' && path === '/v1/rails') {
        const callPriceUsd = Number(url.searchParams.get('callPriceUsd') || 0.002);
        const callsPerSession = Number(url.searchParams.get('callsPerSession') || 500);
        return sendJson(res, 200, comparePaymentRails({ callPriceUsd, callsPerSession }));
      }

      if (req.method === 'GET' && path === '/v1/fiber/info') {
        const info = await gateway.fiber.nodeInfo();
        return sendJson(res, 200, info);
      }

      if (req.method === 'GET' && path === '/v1/fiber/channels') {
        const channels = await gateway.fiber.listChannels();
        return sendJson(res, 200, channels);
      }

      if (req.method === 'GET' && path === '/v1/ledger') {
        return sendJson(res, 200, { count: gateway.ledger.length, receipts: gateway.ledger });
      }

      if (req.method === 'POST' && path === '/v1/meter/quote') {
        const body = await readJsonBody(req);
        const quote = quoteLlmCall({ ...body, gatewayMarginPct: gateway.gatewayMarginPct });
        return sendJson(res, 200, quote);
      }

      if (req.method === 'POST' && path === '/v1/fiber/pay-sim') {
        if (gateway.fiber.mode !== 'pudge-sim') {
          return sendJson(res, 400, { error: 'pay-sim endpoint is only available in pudge-sim mode' });
        }
        const body = await readJsonBody(req);
        const payment = await gateway.fiber.sendPayment({
          invoice: body.invoice,
          payment_hash: body.payment_hash
        });
        return sendJson(res, 200, payment);
      }

      if (req.method === 'POST' && path === '/v1/ai/completions') {
        const body = await readJsonBody(req);
        const sessionId = String(req.headers['x-session-id'] || body.sessionId || 'default');
        const paymentHash = req.headers['x-fiber-payment-hash'] || body.payment_hash;
        const paymentPreimage = req.headers['x-fiber-preimage'] || body.payment_preimage;

        // If no payment proof headers -> issue HTTP 402 Payment Required challenge
        if (!paymentHash || !paymentPreimage) {
          const result = await gateway.createChallenge({
            modelId: body.model || body.modelId || 'deepseek-chat-v3',
            inputTokens: body.inputTokens ?? Math.max(100, Math.ceil(String(body.prompt || '').length / 4)),
            outputTokens: body.outputTokens ?? 400,
            asset: body.asset || 'CKB',
            sessionId,
            promptSummary: String(body.prompt || 'metered-request').slice(0, 80)
          });

          if (result.status === 403) {
            return sendJson(res, 403, { error: result.error });
          }

          const ch = result.challenge;
          return sendJson(
            res,
            402,
            {
              error: 'Payment Required',
              protocol: 'nervos-fiber-http-402/v1',
              message: 'Pay the Fiber invoice and retry with X-Fiber-Payment-Hash and X-Fiber-Preimage headers.',
              challenge: ch
            },
            {
              'www-authenticate': `Fiber invoice="${ch.invoice_address}", payment_hash="${ch.payment_hash}", asset="${ch.quote.asset}"`,
              'x-fiber-invoice': ch.invoice_address,
              'x-fiber-payment-hash': ch.payment_hash,
              'x-meter-quote-usd': String(ch.quote.totalUsd),
              'x-meter-amount-atomic': ch.quote.amountAtomic
            }
          );
        }

        // Payment proof supplied -> verify cryptographic preimage & anti-replay
        const verified = await gateway.verifyAndConsumeReceipt({
          paymentHash,
          paymentPreimage,
          sessionId
        });

        if (!verified.ok) {
          return sendJson(res, verified.status, {
            error: verified.code,
            message: verified.message,
            budget: verified.budget || undefined
          });
        }

        return sendJson(res, 200, {
          id: 'cmpl_' + verified.receipt.receiptId,
          object: 'fiber.metered.completion',
          model: verified.receipt.modelId,
          usage: {
            prompt_tokens: verified.receipt.inputTokens,
            completion_tokens: verified.receipt.outputTokens,
            total_tokens: verified.receipt.inputTokens + verified.receipt.outputTokens
          },
          content: `[Metered via Nervos Fiber HTLC] Verified preimage for ${verified.receipt.amountDisplay} ($${verified.receipt.totalUsd}). Prompt "${String(body.prompt || '').slice(0, 60)}" executed under ${verified.receipt.modelId}.`,
          receipt: verified.receipt,
          budget: {
            sessionSpendUsd: verified.sessionSpendUsd,
            remainingSessionUsd: verified.remainingSessionUsd,
            maxSessionUsd: gateway.maxSessionUsd
          }
        });
      }

      return sendJson(res, 404, { error: 'Not Found', path });
    } catch (err) {
      const status = err.statusCode || 500;
      return sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  });

  return { server, gateway };
}

export function startMeterServer({ port = Number(process.env.PORT || 8787), host = '127.0.0.1', ...opts } = {}) {
  const { server, gateway } = createMeterServer(opts);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      resolve({ server, gateway, port: addr.port, host });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMeterServer().then(({ host, port, gateway }) => {
    process.stdout.write(
      `fiber-ai-meter listening on http://${host}:${port} (mode=${gateway.fiber.mode}, maxCall=$${gateway.maxCallUsd}, maxSession=$${gateway.maxSessionUsd})\n`
    );
  });
}
