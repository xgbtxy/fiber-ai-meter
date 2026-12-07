#!/usr/bin/env node
/**
 * Zero-dependency MCP (Model Context Protocol) stdio server for fiber-ai-meter.
 * Implements strict JSON-RPC 2.0 over stdin/stdout with a hard 2MB frame limit.
 *
 * Tools:
 *   1. fiber_quote_llm_call
 *   2. fiber_create_meter_invoice
 *   3. fiber_verify_receipt
 *   4. fiber_compare_payment_rails
 */

import { MeterGateway } from '../src/meter-gateway.mjs';
import { quoteLlmCall, compare8020Routing, comparePaymentRails, LLM_MODELS } from '../src/models.mjs';
import { verifyPreimage } from '../src/fiber-rpc.mjs';

export const MAX_FRAME_BYTES = 2 * 1024 * 1024; // Hard 2MB frame ceiling
const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'fiber-ai-meter', version: '1.0.0' };

const gateway = new MeterGateway();

const TOOLS = [
  {
    name: 'fiber_quote_llm_call',
    description: 'Quote a pay-as-you-go LLM API call in CKB Shannons or USDI (UDT) with 80/20 routing savings across 12 mainstream models.',
    inputSchema: {
      type: 'object',
      properties: {
        modelId: { type: 'string', description: `One of: ${LLM_MODELS.map((m) => m.id).join(', ')}` },
        inputTokens: { type: 'integer', minimum: 1, default: 1000 },
        outputTokens: { type: 'integer', minimum: 0, default: 500 },
        asset: { type: 'string', enum: ['CKB', 'USDI'], default: 'CKB' },
        ckbUsdPrice: { type: 'number', default: 0.0065 }
      }
    }
  },
  {
    name: 'fiber_create_meter_invoice',
    description: 'Create a Nervos Fiber Network HTLC payment invoice challenge for a metered AI call (enforces per-call and session budget guardrails).',
    inputSchema: {
      type: 'object',
      properties: {
        modelId: { type: 'string', default: 'deepseek-chat-v3' },
        inputTokens: { type: 'integer', minimum: 1, default: 1000 },
        outputTokens: { type: 'integer', minimum: 0, default: 500 },
        asset: { type: 'string', enum: ['CKB', 'USDI'], default: 'CKB' },
        sessionId: { type: 'string', default: 'mcp-session' },
        autoSettleSim: { type: 'boolean', default: false, description: 'If true in pudge-sim mode, also simulates Fiber HTLC send_payment and returns payment_preimage.' }
      }
    }
  },
  {
    name: 'fiber_verify_receipt',
    description: 'Verify a Fiber HTLC SHA-256 payment_preimage against payment_hash and optionally consume it against the anti-replay gateway ledger.',
    inputSchema: {
      type: 'object',
      required: ['payment_hash', 'payment_preimage'],
      properties: {
        payment_hash: { type: 'string', description: '0x-prefixed 32-byte SHA-256 payment hash' },
        payment_preimage: { type: 'string', description: '0x-prefixed 32-byte HTLC preimage' },
        consume: { type: 'boolean', default: true, description: 'Consume against anti-replay ledger if pending challenge exists' },
        sessionId: { type: 'string', default: 'mcp-session' }
      }
    }
  },
  {
    name: 'fiber_compare_payment_rails',
    description: 'Compare exact per-call fees and net merchant revenue across Nervos Fiber P2P Channels, Base L2 x402 USDC, and Stripe (2.9% + $0.30).',
    inputSchema: {
      type: 'object',
      properties: {
        callPriceUsd: { type: 'number', default: 0.002 },
        callsPerSession: { type: 'integer', minimum: 1, default: 500 },
        ckbL1OpenCloseUsd: { type: 'number', default: 0.0004 },
        baseX402TxFeeUsd: { type: 'number', default: 0.0006 }
      }
    }
  }
];

function writeResponse(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function makeResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function makeError(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error: err };
}

async function handleToolCall(name, args = {}) {
  if (name === 'fiber_quote_llm_call') {
    const quote = quoteLlmCall(args);
    const routing8020 = compare8020Routing({
      frontierModelId: quote.tier === 'frontier' ? quote.modelId : 'claude-sonnet-4',
      economyModelId: quote.tier === 'frontier' ? 'deepseek-chat-v3' : quote.modelId
    });
    return { quote, routing8020 };
  }

  if (name === 'fiber_create_meter_invoice') {
    const res = await gateway.createChallenge({
      modelId: args.modelId || 'deepseek-chat-v3',
      inputTokens: args.inputTokens ?? 1000,
      outputTokens: args.outputTokens ?? 500,
      asset: args.asset || 'CKB',
      sessionId: args.sessionId || 'mcp-session'
    });
    if (res.status === 403) {
      return { blocked: true, status: 403, error: res.error };
    }
    const out = { status: 402, challenge: res.challenge };
    if (args.autoSettleSim && gateway.fiber.mode === 'pudge-sim') {
      out.simulatedPayment = await gateway.fiber.sendPayment({
        payment_hash: res.challenge.payment_hash
      });
    }
    return out;
  }

  if (name === 'fiber_verify_receipt') {
    const cryptoValid = verifyPreimage(args.payment_preimage, args.payment_hash);
    if (args.consume === false) {
      return {
        cryptographicMatch: cryptoValid,
        consumed: false,
        payment_hash: args.payment_hash
      };
    }
    const consumed = await gateway.verifyAndConsumeReceipt({
      paymentHash: args.payment_hash,
      paymentPreimage: args.payment_preimage,
      sessionId: args.sessionId || 'mcp-session'
    });
    return {
      cryptographicMatch: cryptoValid,
      ...consumed
    };
  }

  if (name === 'fiber_compare_payment_rails') {
    return comparePaymentRails(args);
  }

  throw Object.assign(new Error(`Unknown tool: ${name}`), { rpcCode: -32602 });
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return makeError(msg?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 Request');
  }

  const { id, method, params } = msg;

  // Notifications have no id and expect no response
  if (id === undefined && method.startsWith('notifications/')) {
    return null;
  }

  try {
    if (method === 'initialize') {
      return makeResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO
      });
    }

    if (method === 'ping') {
      return makeResult(id, {});
    }

    if (method === 'tools/list') {
      return makeResult(id, { tools: TOOLS });
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const data = await handleToolCall(toolName, toolArgs);
      return makeResult(id, {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      });
    }

    return makeError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    return makeError(id, err.rpcCode || -32603, err.message || 'Internal error');
  }
}

let buffer = Buffer.alloc(0);

async function processFrame(rawStr) {
  const trimmed = rawStr.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeResponse(makeError(null, -32700, 'Parse error'));
    return;
  }
  const resp = await handleMessage(parsed);
  if (resp) writeResponse(resp);
}

let processing = Promise.resolve();

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);

  if (buffer.length > MAX_FRAME_BYTES) {
    buffer = Buffer.alloc(0);
    writeResponse(makeError(null, -32600, `Frame exceeds maximum allowed size (${MAX_FRAME_BYTES} bytes)`));
    return;
  }

  while (buffer.length > 0) {
    // Support Content-Length framed messages
    const headerEnd = buffer.indexOf('\r\n\r\n');
    const preview = buffer.slice(0, Math.min(32, buffer.length)).toString('utf8');
    if (preview.toLowerCase().startsWith('content-length:')) {
      if (headerEnd === -1) break;
      const headerText = buffer.slice(0, headerEnd).toString('utf8');
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        buffer = Buffer.alloc(0);
        writeResponse(makeError(null, -32600, 'Malformed Content-Length header'));
        return;
      }
      const len = Number(match[1]);
      if (len > MAX_FRAME_BYTES) {
        buffer = Buffer.alloc(0);
        writeResponse(makeError(null, -32600, `Frame exceeds maximum allowed size (${MAX_FRAME_BYTES} bytes)`));
        return;
      }
      const totalNeeded = headerEnd + 4 + len;
      if (buffer.length < totalNeeded) break;
      const bodyStr = buffer.slice(headerEnd + 4, totalNeeded).toString('utf8');
      buffer = buffer.slice(totalNeeded);
      processing = processing.then(() => processFrame(bodyStr));
      continue;
    }

    // Support newline-delimited JSON-RPC messages
    const nlIndex = buffer.indexOf('\n');
    if (nlIndex === -1) break;
    const lineStr = buffer.slice(0, nlIndex).toString('utf8');
    buffer = buffer.slice(nlIndex + 1);
    processing = processing.then(() => processFrame(lineStr));
  }
});

process.stdin.on('end', () => {
  processing.finally(() => process.exit(0));
});
