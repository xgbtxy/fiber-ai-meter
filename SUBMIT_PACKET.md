# CKBoost Submission Packet — Fiber AI Meter (`SUBMIT_PACKET.md`)

Ready-to-paste copy aligned 100% with the official **Show Me the Use Case: Fiber Network Product Hackathon** deliverables checklist (`talk.nervos.org/t/11371`, deadline `2026-12-18 23:59 UTC`).

---

## 1. Project Name & Links
- **Project Name:** Fiber AI Meter
- **One-Liner:** Zero-subscription, pay-as-you-go AI API gateway & MCP server metered per 1K tokens over Nervos Fiber Network (HTTP 402 + SHA-256 HTLC preimage verification).
- **Hosted Product Interface (GitHub Pages):** `https://xgbtxy.github.io/fiber-ai-meter/`
- **Source Repository (MIT, Public):** `https://github.com/xgbtxy/fiber-ai-meter`
- **Live Pudge Testnet Telemetry JSON:** `https://xgbtxy.github.io/fiber-ai-meter/data/snapshot.json`
- **Official MCP Registry (Verified Live):** `https://registry.modelcontextprotocol.io/v0.1/servers?search=fiber-ai-meter` (`io.github.xgbtxy/fiber-ai-meter`, `.mcpb` bundle)
- **Team Name & Members:** `xgbtxy` (Solo Builder — Full-Stack Protocol & AI Agent Engineering)

---

## 2. Project Summary
**Fiber AI Meter** enables developers and autonomous AI agents to pay for LLM inference per 1K tokens over **Nervos Fiber Network** using standard **HTTP 402 Payment Required** challenges and **SHA-256 HTLC preimage proofs** — with zero monthly subscriptions, zero credit cards, and zero custodial API balances.

It ships as three cohesive, zero-dependency user-facing products:
1. **Hosted Interactive Terminal (`docs/index.html`)**: Live CKB Pudge Testnet block/fee telemetry, interactive 4-step Fiber HTTP 402 + WebCrypto SHA-256 HTLC sandbox, real-time wire packet inspector, 12-LLM 80/20 routing calculator, Fiber vs. Base x402 vs. Stripe rail comparator, and CSV/JSON ledger export.
2. **HTTP 402 Metered AI Gateway (`src/meter-gateway.mjs`)**: Issues Fiber invoices in CKB Shannons or USDI (UDT stablecoin), verifies HTLC preimages in constant time, prevents double-spend replays (`409 REPLAY_DETECTED`), and enforces per-call/per-session USD budget guardrails (`403 BUDGET_EXCEEDED`).
3. **4-Tool Stdio MCP Server (`bin/mcp-server.mjs`)**: Allows any MCP-compatible AI agent (Claude, Cursor, custom agents) to quote calls, generate Fiber invoices, verify receipts, and compare payment rails natively.

---

## 3. Target Audience, Market Research, PMF & User Acquisition Strategy
- **Target Audience:**
  1. **Autonomous AI Agent Builders & MCP Developers** running thousands of sub-cent tool/LLM calls per day who cannot bind personal credit cards to autonomous agents.
  2. **Global Indie Developers & Emerging-Market Builders** locked out of USD Stripe billing or frustrated by `$20/mo × 5` fragmented AI subscriptions.
  3. **API Monetization Providers** hosting specialized AI micro-endpoints (auditors, translators, RAG search) who lose >30% to card/L2 gas fees on sub-$0.05 calls.
- **Product-Market Fit (Unit Economics Proof):**
  - At `$0.002/call × 500 individual pay-per-call charges` (`$1.00` gross):
    - **Stripe (`2.9% + $0.30` per individual charge × 500):** `$150.03` in fees (`15,003%` — impossible without prepaid custodial balances).
    - **Base L2 x402 USDC (`~$0.0006/tx` × 500):** `$0.30` in fees (`30%` — erodes margins, `~2s` L2 block confirmation).
    - **Nervos Fiber P2P Channel (`~0.05%` off-chain routing):** `~$0.0005` total (`0.05%` — sub-second off-chain HTLC settlement target, orders of magnitude cheaper than per-call L2 settlement).
  - Combined with **80/20 tiered LLM routing** (80% DeepSeek-V3/Gemini-Flash + 20% Frontier), teams cut monthly AI spend by **>70%**.
- **User Acquisition & Onboarding Strategy:**
  - **Zero-Friction Distribution via MCP Registries:** Published `server.json` (`io.github.xgbtxy/fiber-ai-meter`) for 1-click discovery in MCP directories (`awesome-mcp`, Smithery, Glama) where agent developers already live.
  - **10-Second Zero-Faucet Sandbox:** Hosted GitHub Pages demo lets any developer experience HTTP 402 + Fiber HTLC before spinning up a local Fiber node.
  - **CKB / Fiber Ecosystem Funnel:** Co-market with CKB LSPs and USDI/RGB++ stablecoin wallets as the reference "Pay-As-You-Go AI" showcase.

---

## 4. Technical Breakdown (How It Uses Nervos Fiber & CKB)
- **Live CKB Pudge Testnet RPC (`scripts/refresh-snapshot.mjs`):** Queries `https://testnet.ckbapp.dev/` (`get_tip_header`, `get_blockchain_info`, `get_fee_rate_statistics`) to ground channel open/close cost calculations in real Pudge L1 fee rates, refreshed daily via GitHub Actions.
- **Standard Fiber JSON-RPC 2.0 Adapter (`src/fiber-rpc.mjs`):** Implements `node_info`, `list_channels`, `new_invoice`, `get_invoice`, and `send_payment`. Supports `FIBER_RPC_URL` for live Fiber nodes and deterministic `pudge-sim` mode for instant judge evaluation.
- **Cryptographic HTLC Receipt Verification:** Uses `node:crypto` `sha256` + `timingSafeEqual` to verify `SHA-256(payment_preimage) === payment_hash`, backed by an anti-replay set and hard budget caps.
- **Transparency (Real vs. Simulated):**
  - *Fully Working:* Live CKB Pudge RPC telemetry, HTTP 402 protocol server, SHA-256 HTLC constant-time verification (`crypto.timingSafeEqual`), bounded in-memory anti-replay ledger (SQLite/persistent storage planned for Phase 1 production node), session-bound budget guardrails, 4-tool stdio MCP server (2MB frame cap), automated test suite, live Fiber JSON-RPC client.
  - *Simulated by Default (Zero-Friction Mode):* Fiber channel settlement runs in deterministic `pudge-sim` mode when `FIBER_RPC_URL` is unset, and LLM completions return metered receipt stubs so judges need zero paid API keys.

---

## 5. Future Roadmap & Go-To-Market
- **Phase 1 (Weeks 1–4 Post-Hackathon):** Connect hosted Fiber Pudge/Mainnet LSP node + live OpenRouter/DeepSeek upstream proxy for real USDI-metered completions.
- **Phase 2 (Months 2–3):** Publish `@fiber-ai-meter/sdk` drop-in middleware for Express/Fastify/Hono so any API developer can monetize endpoints in 3 lines of code (`app.use(fiberMeter({ priceUsd: 0.002 }))`).
- **Phase 3 (Months 4–6):** Multi-hop RGB++ stablecoin routing, streaming token-by-token micropayments (pay every 500 streamed tokens), and agent wallet SDK integration.

---

## 6. AI Tooling Allowance Claim
- AI tooling was used to accelerate architecture review, test authoring, and documentation, with 100% automated verification (`24/24` passing tests + live headless browser audit). Eligible for the hackathon's `$20` AI tooling allowance if applicable.
