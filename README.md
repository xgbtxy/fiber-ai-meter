# Fiber AI Meter

**Zero-subscription, pay-as-you-go AI API gateway & MCP server metered over Nervos Fiber Network (HTTP 402 + SHA-256 HTLC preimage verification).**

- **Live Interactive Terminal (GitHub Pages):** [https://xgbtxy.github.io/fiber-ai-meter/](https://xgbtxy.github.io/fiber-ai-meter/)
- **Live CKB Pudge Telemetry Snapshot:** [`docs/data/snapshot.json`](./docs/data/snapshot.json)
- **Official MCP Registry:** [io.github.xgbtxy/fiber-ai-meter](https://registry.modelcontextprotocol.io/v0.1/servers?search=fiber-ai-meter) (`.mcpb` desktop bundle)
- **Built for:** *Show Me the Use Case: Fiber Network Product Hackathon* (Metered Services & Pay-As-You-Go Access)
- **Runtime:** Zero-dependency Node.js 20+ ESM (`npm install` not required)

---

## Why Fiber Network for AI API Metering?

AI agents and independent developers face a broken billing stack:
- **Subscriptions & $20/mo minimums** force users to pre-fund accounts across 5+ LLM providers.
- **Stripe cards (`2.9% + $0.30`)** charge `15,000%+` effective fees on a `$0.002` LLM call — making true per-call billing mathematically impossible.
- **L2 per-call on-chain payments (e.g. Base x402 USDC)** still pay gas/facilitator overhead on every single API request (`~30%` effective fee on `$0.002` calls, `~2s` finality).

**Nervos Fiber Network** solves this with off-chain P2P payment channels on CKB (supporting native **CKB Shannons** and **USDI / RGB++ UDT stablecoins**):
- **~45ms off-chain HTLC finality** per API request.
- **Amortized L1 open/close cost** (`~$0.0004` across 500+ calls = **<0.05% effective fee**).
- **Cryptographic proof-of-payment** via SHA-256 HTLC `payment_preimage` -> `payment_hash` with zero custodial API keys or credit cards.

---

## Architecture & What Is Real vs. Simulated

In full compliance with hackathon transparency rules:

| Component | Status | Details |
|---|---|---|
| **CKB Pudge Testnet Telemetry** (`scripts/refresh-snapshot.mjs`) | **100% Live RPC** | Directly queries `https://testnet.ckbapp.dev/` (`get_tip_header`, `get_blockchain_info`, `get_fee_rate_statistics`) daily via GitHub Actions with anti-empty-overwrite protection. |
| **HTTP 402 Gateway & HTLC Verification** (`src/meter-gateway.mjs`) | **100% Real** | Real HTTP `402 Payment Required` invoice challenge, constant-time `crypto.timingSafeEqual` SHA-256 preimage verification, anti-replay receipt ledger (`409 REPLAY_DETECTED`), and per-call/per-session USD budget guardrails (`403 BUDGET_*_EXCEEDED`). |
| **Fiber JSON-RPC 2.0 Adapter** (`src/fiber-rpc.mjs`) | **Live + Pudge-Sim** | Connects to any live local/remote Fiber node via `FIBER_RPC_URL` (`node_info`, `list_channels`, `new_invoice`, `get_invoice`, `send_payment`). When `FIBER_RPC_URL` is unset, runs deterministic **Pudge-Sim mode** so judges can run the full E2E flow locally in 10 seconds with zero faucet friction. |
| **4-Tool Stdio MCP Server** (`bin/mcp-server.mjs`) | **100% Real** | Zero-dependency JSON-RPC 2.0 MCP server with strict 2MB frame limit for Claude Desktop, Cursor, and autonomous AI agents. |
| **LLM Inference Backend** | **Metered Stub** | Focuses on the Fiber payment & metering rail; returns deterministic metered completion receipts so demos require no third-party LLM API keys. |

---

## Quick Start (Zero Dependencies, 10 Seconds)

```bash
git clone https://github.com/xgbtxy/fiber-ai-meter.git
cd fiber-ai-meter

# 1. Run all 24 unit, HTTP 402 E2E, anti-replay, budget & MCP tests
node --test tests/meter.test.mjs

# 2. Refresh live CKB Pudge Testnet snapshot
node scripts/refresh-snapshot.mjs

# 3. Start the HTTP 402 Fiber AI Meter Gateway (Pudge-Sim mode)
node src/meter-gateway.mjs
# Or point to your own live local Nervos Fiber node:
# FIBER_RPC_URL=http://127.0.0.1:8227 node src/meter-gateway.mjs
```

### Run the 4-Tool MCP Server (Stdio)

```json
{
  "mcpServers": {
    "fiber-ai-meter": {
      "command": "node",
      "args": ["bin/mcp-server.mjs"]
    }
  }
}
```

Available MCP tools:
1. `fiber_quote_llm_call` — Per-1K-token quote in CKB Shannons or USDI across 12 mainstream LLMs + 80/20 routing savings.
2. `fiber_create_meter_invoice` — Issues a Fiber HTLC invoice with budget guardrail checks.
3. `fiber_verify_receipt` — Verifies `SHA-256(payment_preimage) === payment_hash` and locks the receipt against replays.
4. `fiber_compare_payment_rails` — Exact unit-economics comparison: Fiber P2P vs. Base x402 USDC vs. Stripe.

---

## License

[MIT](./LICENSE)
## Related Live AI Cost & x402 Tools

- **TokenRadar** — Free 12-model LLM cost calculator & 3s BSC self-service audit: https://xgbtxy.github.io/tokenradar/
- **cf-x402-mcp** — Pay-per-call ($0.01 Base USDC) live x402 MCP endpoint: https://cf-x402-mcp.yan8925298.workers.dev/.well-known/x402
