import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  LLM_MODELS,
  getModelById,
  quoteLlmCall,
  compare8020Routing,
  comparePaymentRails
} from '../src/models.mjs';
import { FiberRpcClient, sha256Hex, verifyPreimage } from '../src/fiber-rpc.mjs';
import { MeterGateway, startMeterServer } from '../src/meter-gateway.mjs';
import { decodeEpochHex, validateSnapshot, safeWriteSnapshot, DEFAULT_SNAPSHOT_PATH } from '../scripts/refresh-snapshot.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/* ---------- 1. Syntax & Metadata Integrity ---------- */

test('1. node --check passes on all ESM source, bin, script, and test files', () => {
  const files = [
    'src/models.mjs',
    'src/fiber-rpc.mjs',
    'src/meter-gateway.mjs',
    'bin/mcp-server.mjs',
    'scripts/refresh-snapshot.mjs',
    'tests/meter.test.mjs'
  ];
  for (const rel of files) {
    const res = spawnSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
    assert.equal(res.status, 0, `Syntax check failed for ${rel}: ${res.stderr}`);
  }
});

test('2. server.json conforms to <=100c description and valid JSON metadata', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8');
  const meta = JSON.parse(raw);
  assert.equal(meta.name, 'io.github.xgbtxy/fiber-ai-meter');
  assert.ok(meta.description.length > 10 && meta.description.length <= 100, `description length ${meta.description.length} > 100`);
  assert.equal(meta.packages[0].transport.type, 'stdio');
});

test('3. docs/data/snapshot.json exists and passes anti-empty validation', () => {
  const snap = JSON.parse(fs.readFileSync(DEFAULT_SNAPSHOT_PATH, 'utf8'));
  assert.equal(validateSnapshot(snap), true);
  assert.equal(snap.network.chain, 'ckb_testnet');
  assert.ok(snap.network.tipBlockNumber > 20_000_000);
});

test('4. safeWriteSnapshot refuses invalid/empty snapshot payloads', () => {
  const tmpFile = path.join(os.tmpdir(), `fiber-snap-test-${Date.now()}.json`);
  assert.throws(() => safeWriteSnapshot(tmpFile, { network: { chain: 'ckb_testnet', tipBlockNumber: 0 } }), /anti-empty-overwrite/);
  assert.equal(fs.existsSync(tmpFile), false);
});

test('5. decodeEpochHex accurately decodes CKB Pudge epoch format', () => {
  const decoded = decodeEpochHex('0x708033b0037f4');
  assert.equal(decoded.number, 14324);
  assert.equal(decoded.index, 827);
  assert.equal(decoded.length, 1800);
});

/* ---------- 2. 12-LLM Pricing, 80/20 Routing & Payment Rails ---------- */

test('6. Catalog includes exactly 12 mainstream LLMs with valid pricing', () => {
  assert.equal(LLM_MODELS.length, 12);
  for (const m of LLM_MODELS) {
    assert.ok(m.inputPer1M > 0 && m.outputPer1M > 0);
    assert.ok(getModelById(m.id));
  }
});

test('7. quoteLlmCall computes CKB shannons accurately', () => {
  const q = quoteLlmCall({ modelId: 'deepseek-chat-v3', inputTokens: 2000, outputTokens: 1000, asset: 'CKB' });
  assert.equal(q.asset, 'CKB');
  assert.equal(q.currencyUnit, 'shannons');
  assert.ok(BigInt(q.amountAtomic) > 0n);
  assert.ok(q.totalUsd > q.baseCostUsd);
});

test('8. quoteLlmCall computes USDI (UDT 6-decimal) accurately', () => {
  const q = quoteLlmCall({ modelId: 'claude-sonnet-4', inputTokens: 1000, outputTokens: 500, asset: 'USDI' });
  assert.equal(q.asset, 'USDI');
  assert.equal(q.currencyUnit, 'micro-USDI (UDT)');
  assert.ok(BigInt(q.amountAtomic) >= 10000n);
});

test('9. quoteLlmCall rejects unknown model or unsupported asset', () => {
  assert.throws(() => quoteLlmCall({ modelId: 'nonexistent-llm' }), /Unsupported modelId/);
  assert.throws(() => quoteLlmCall({ modelId: 'gpt-4o', asset: 'DOGE' }), /Unsupported asset/);
});

test('10. compare8020Routing proves >60% savings over 100% frontier usage', () => {
  const cmp = compare8020Routing({ frontierModelId: 'claude-sonnet-4', economyModelId: 'deepseek-chat-v3', callsPerMonth: 10_000 });
  assert.ok(cmp.savingsPct > 60, `Expected >60% savings, got ${cmp.savingsPct}%`);
  assert.ok(cmp.routed8020MonthlyUsd < cmp.allFrontierMonthlyUsd);
});

test('11. comparePaymentRails proves Nervos Fiber beats Base x402 and Stripe on micro-AI calls', () => {
  const cmp = comparePaymentRails({ callPriceUsd: 0.002, callsPerSession: 500 });
  assert.equal(cmp.winner, 'Nervos Fiber P2P Channel');
  assert.ok(cmp.fiberSavingsVsBaseUsd > 0);
  assert.ok(cmp.fiberSavingsVsStripeUsd > 100);
  assert.equal(cmp.rails[0].viableForMicroCalls, true);
  assert.equal(cmp.rails[2].viableForMicroCalls, false);
});

/* ---------- 3. Fiber JSON-RPC 2.0 Adapter & SHA-256 HTLC ---------- */

test('12. sha256Hex and verifyPreimage validate 32-byte HTLC pairs strictly', () => {
  const preimage = '0x' + 'ab'.repeat(32);
  const hash = sha256Hex(preimage);
  assert.equal(verifyPreimage(preimage, hash), true);
  assert.equal(verifyPreimage('0x' + 'cd'.repeat(32), hash), false);
  assert.equal(verifyPreimage('not-hex', hash), false);
});

test('13. FiberRpcClient pudge-sim implements node_info, list_channels, new_invoice, get_invoice, send_payment', async () => {
  const rpc = new FiberRpcClient();
  const info = await rpc.nodeInfo();
  assert.equal(info.mode, 'pudge-sim');
  const ch = await rpc.listChannels();
  assert.equal(ch.channels.length, 2);

  const inv = await rpc.newInvoice({ amount: 50_000_000n, description: 'test-call', asset: 'CKB' });
  assert.ok(inv.invoice_address.startsWith('fibt1'));
  const fetched = await rpc.getInvoice(inv.payment_hash);
  assert.equal(fetched.status, 'Open');

  const paid = await rpc.sendPayment({ invoice: inv.invoice_address });
  assert.equal(paid.status, 'Success');
  assert.equal(verifyPreimage(paid.payment_preimage, inv.payment_hash), true);

  const after = await rpc.getInvoice(inv.payment_hash);
  assert.equal(after.status, 'Paid');
});

test('14. FiberRpcClient deducts local channel balance and rejects double-payment', async () => {
  const rpc = new FiberRpcClient();
  const before = BigInt((await rpc.listChannels()).channels[0].local_balance);
  const inv = await rpc.newInvoice({ amount: 100_000_000n, asset: 'CKB' });
  await rpc.sendPayment({ payment_hash: inv.payment_hash });
  const after = BigInt((await rpc.listChannels()).channels[0].local_balance);
  assert.ok(after < before);
  await assert.rejects(() => rpc.sendPayment({ payment_hash: inv.payment_hash }), /already paid/);
});

/* ---------- 4. HTTP 402 End-to-End Gateway, Anti-Replay & Budget Guardrails ---------- */

test('15. HTTP 402 E2E: unpaid call -> 402 invoice -> Fiber pay -> 200 OK with verified receipt', async () => {
  const { server, port } = await startMeterServer({ port: 0, maxCallUsd: 0.25, maxSessionUsd: 2.0 });
  const base = `http://127.0.0.1:${port}`;
  try {
    const r1 = await fetch(`${base}/v1/ai/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session-id': 'e2e-1' },
      body: JSON.stringify({ model: 'deepseek-chat-v3', prompt: 'Hello Nervos Fiber', inputTokens: 1200, outputTokens: 500, asset: 'CKB' })
    });
    assert.equal(r1.status, 402);
    assert.ok(r1.headers.get('x-fiber-invoice')?.startsWith('fibt1'));
    const body1 = await r1.json();
    const paymentHash = body1.challenge.payment_hash;

    const rPay = await fetch(`${base}/v1/fiber/pay-sim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payment_hash: paymentHash })
    });
    assert.equal(rPay.status, 200);
    const paid = await rPay.json();

    const r2 = await fetch(`${base}/v1/ai/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-session-id': 'e2e-1',
        'x-fiber-payment-hash': paymentHash,
        'x-fiber-preimage': paid.payment_preimage
      },
      body: JSON.stringify({ model: 'deepseek-chat-v3', prompt: 'Hello Nervos Fiber' })
    });
    assert.equal(r2.status, 200);
    const body2 = await r2.json();
    assert.equal(body2.object, 'fiber.metered.completion');
    assert.equal(body2.receipt.payment_hash, paymentHash);
  } finally {
    server.close();
  }
});

test('16. HTTP Gateway rejects forged/mismatched preimage with 402 INVALID_PREIMAGE', async () => {
  const { server, port } = await startMeterServer({ port: 0 });
  const base = `http://127.0.0.1:${port}`;
  try {
    const r1 = await fetch(`${base}/v1/ai/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 300 })
    });
    const { challenge } = await r1.json();
    const rBad = await fetch(`${base}/v1/ai/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fiber-payment-hash': challenge.payment_hash,
        'x-fiber-preimage': '0x' + '00'.repeat(32)
      },
      body: JSON.stringify({ model: 'gpt-4o-mini' })
    });
    assert.equal(rBad.status, 402);
    const err = await rBad.json();
    assert.equal(err.error, 'INVALID_PREIMAGE');
  } finally {
    server.close();
  }
});

test('17. Anti-replay ledger blocks reusing a settled payment_hash/preimage with 409 REPLAY_DETECTED', async () => {
  const { server, port } = await startMeterServer({ port: 0 });
  const base = `http://127.0.0.1:${port}`;
  try {
    const r1 = await fetch(`${base}/v1/ai/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-2.5-flash', inputTokens: 1000, outputTokens: 400, asset: 'USDI' })
    });
    const { challenge } = await r1.json();
    const paid = await (await fetch(`${base}/v1/fiber/pay-sim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payment_hash: challenge.payment_hash })
    })).json();

    const headers = {
      'content-type': 'application/json',
      'x-fiber-payment-hash': challenge.payment_hash,
      'x-fiber-preimage': paid.payment_preimage
    };
    const okRes = await fetch(`${base}/v1/ai/completions`, { method: 'POST', headers, body: '{}' });
    assert.equal(okRes.status, 200);

    const replayRes = await fetch(`${base}/v1/ai/completions`, { method: 'POST', headers, body: '{}' });
    assert.equal(replayRes.status, 409);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.error, 'REPLAY_DETECTED');
  } finally {
    server.close();
  }
});

test('18. Per-call budget guardrail blocks oversized calls with 403 BUDGET_CALL_EXCEEDED', async () => {
  const gw = new MeterGateway({ maxCallUsd: 0.01, maxSessionUsd: 1.0 });
  const res = await gw.createChallenge({ modelId: 'claude-sonnet-4', inputTokens: 20_000, outputTokens: 10_000 });
  assert.equal(res.status, 403);
  assert.equal(res.error.code, 'BUDGET_CALL_EXCEEDED');
});

test('19. Per-session budget guardrail blocks cumulative overspend with 403 BUDGET_SESSION_EXCEEDED', async () => {
  const gw = new MeterGateway({ maxCallUsd: 0.10, maxSessionUsd: 0.025 });
  // First call ~$0.011025 succeeds
  const c1 = await gw.createChallenge({ modelId: 'claude-sonnet-4', inputTokens: 1000, outputTokens: 500, sessionId: 'sess-cap' });
  assert.equal(c1.status, 402);
  const p1 = await gw.fiber.sendPayment({ payment_hash: c1.challenge.payment_hash });
  const v1 = await gw.verifyAndConsumeReceipt({ paymentHash: c1.challenge.payment_hash, paymentPreimage: p1.payment_preimage, sessionId: 'sess-cap' });
  assert.equal(v1.ok, true);

  // Second call ~$0.011025 succeeds (total ~$0.02205)
  const c2 = await gw.createChallenge({ modelId: 'claude-sonnet-4', inputTokens: 1000, outputTokens: 500, sessionId: 'sess-cap' });
  const p2 = await gw.fiber.sendPayment({ payment_hash: c2.challenge.payment_hash });
  const v2 = await gw.verifyAndConsumeReceipt({ paymentHash: c2.challenge.payment_hash, paymentPreimage: p2.payment_preimage, sessionId: 'sess-cap' });
  assert.equal(v2.ok, true);

  // Third call exceeds $0.025 session cap
  const c3 = await gw.createChallenge({ modelId: 'claude-sonnet-4', inputTokens: 1000, outputTokens: 500, sessionId: 'sess-cap' });
  assert.equal(c3.status, 403);
  assert.equal(c3.error.code, 'BUDGET_SESSION_EXCEEDED');
});

test('20. HTTP health, models, rails, fiber info & channels endpoints return 200 OK', async () => {
  const { server, port } = await startMeterServer({ port: 0 });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (const p of ['/health', '/v1/models', '/v1/rails', '/v1/fiber/info', '/v1/fiber/channels', '/v1/ledger']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 200, `Expected 200 on ${p}`);
    }
  } finally {
    server.close();
  }
});

/* ---------- 5. MCP Stdio Server Protocol Tests ---------- */

function runMcpSession(messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'mcp-server.mjs')], {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', () => {
      const lines = stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
      resolve({ lines, stderr });
    });
    for (const m of messages) {
      child.stdin.write(typeof m === 'string' ? m : JSON.stringify(m) + '\n');
    }
    child.stdin.end();
  });
}

test('21. MCP stdio server handles initialize and tools/list with 4 tools', async () => {
  const { lines } = await runMcpSession([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
  ]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].result.serverInfo.name, 'fiber-ai-meter');
  const names = lines[1].result.tools.map((t) => t.name);
  assert.deepEqual(names, [
    'fiber_quote_llm_call',
    'fiber_create_meter_invoice',
    'fiber_verify_receipt',
    'fiber_compare_payment_rails'
  ]);
});

test('22. MCP stdio tools/call executes fiber_quote_llm_call and fiber_compare_payment_rails', async () => {
  const { lines } = await runMcpSession([
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'fiber_quote_llm_call', arguments: { modelId: 'deepseek-chat-v3', inputTokens: 1000, outputTokens: 500, asset: 'CKB' } } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'fiber_compare_payment_rails', arguments: { callPriceUsd: 0.002, callsPerSession: 500 } } }
  ]);
  const q = JSON.parse(lines[0].result.content[0].text);
  assert.equal(q.quote.modelId, 'deepseek-chat-v3');
  assert.ok(q.routing8020.savingsPct > 60);

  const cmp = JSON.parse(lines[1].result.content[0].text);
  assert.equal(cmp.winner, 'Nervos Fiber P2P Channel');
});

test('23. MCP stdio end-to-end invoice creation, simulated HTLC settle, verify & anti-replay', async () => {
  // Interactive single process so in-memory gateway persists between tool calls
  const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'mcp-server.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const nextLine = () => new Promise((resolve) => {
    let buf = '';
    const onData = (d) => {
      buf += d.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx !== -1) {
        child.stdout.off('data', onData);
        resolve(JSON.parse(buf.slice(0, idx)));
      }
    };
    child.stdout.on('data', onData);
  });

  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'fiber_create_meter_invoice', arguments: { modelId: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 500, asset: 'CKB', autoSettleSim: true } }
  }) + '\n');
  const r1 = await nextLine();
  const invData = JSON.parse(r1.result.content[0].text);
  const hash = invData.challenge.payment_hash;
  const preimage = invData.simulatedPayment.payment_preimage;

  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'fiber_verify_receipt', arguments: { payment_hash: hash, payment_preimage: preimage } }
  }) + '\n');
  const r2 = await nextLine();
  const vData = JSON.parse(r2.result.content[0].text);
  assert.equal(vData.ok, true);
  assert.equal(vData.cryptographicMatch, true);

  // Replay attempt must fail with 409 REPLAY_DETECTED
  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'fiber_verify_receipt', arguments: { payment_hash: hash, payment_preimage: preimage } }
  }) + '\n');
  const r3 = await nextLine();
  const replayData = JSON.parse(r3.result.content[0].text);
  assert.equal(replayData.ok, false);
  assert.equal(replayData.code, 'REPLAY_DETECTED');

  child.stdin.end();
});

test('24. MCP stdio server enforces strict 2MB frame limit', async () => {
  const oversized = 'Content-Length: 3145728\r\n\r\n{}';
  const { lines } = await runMcpSession([oversized]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].error.code, -32600);
  assert.match(lines[0].error.message, /exceeds maximum allowed size/);
});
