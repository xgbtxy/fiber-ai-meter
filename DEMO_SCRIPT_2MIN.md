# Fiber AI Meter — 2-Minute Live Demo Script (`DEMO_SCRIPT_2MIN.md`)

**Target Audience:** Nervos Fiber Network Product Hackathon Judges (CKB DevRel, BlockDev, BRI Venture & MDI Venture)  
**Total Runtime:** `2:00` (120 seconds)  
**Setup:** Open `https://xgbtxy.github.io/fiber-ai-meter/` in browser + terminal ready in `fiber-ai-meter/`

---

## [0:00 – 0:20] The Problem: AI Agents Can't Use Stripe
- **Visual:** Show the top banner & Payment Rail Comparison table on `https://xgbtxy.github.io/fiber-ai-meter/`.
- **Voiceover:**
  > "Hi judges! Today, if an AI agent or indie developer wants to make a single $0.002 LLM call, Stripe's 2.9% + $0.30 fee charges over 15,000% in fees—making true pay-as-you-go AI impossible. Even L2 on-chain payments like Base x402 pay gas on every single call. **Fiber AI Meter** fixes this using Nervos Fiber Network off-chain payment channels."

## [0:20 – 0:45] Live CKB Pudge Telemetry & Rail Economics
- **Visual:** Point to the 4 live KPI cards (CKB Pudge tip block height, epoch, median/mean fee rate from `testnet.ckbapp.dev`) and adjust the Payment Rail calculator (`$0.002 × 500 calls`).
- **Voiceover:**
  > "Our dashboard pulls live CKB Pudge Testnet block height and fee rates via JSON-RPC. Because Fiber settles off-chain in ~45 milliseconds and amortizes one CKB L1 channel open/close across hundreds of calls, effective fees drop below 0.05%—saving over $150 per 500-call session versus Stripe and beating Base x402."

## [0:45 – 1:25] Live End-to-End HTTP 402 + Fiber HTLC Flow
- **Visual:** In the Interactive Sandbox, select `deepseek-chat-v3` and `CKB (Shannons)`.
  1. Click **"1. Call AI (Trigger HTTP 402)"** -> highlight HTTP `402 Payment Required` headers (`X-Fiber-Invoice: fibt1...`, `X-Fiber-Payment-Hash`) and Fiber `new_invoice` JSON-RPC 2.0 frame in the Wire Inspector.
  2. Click **"2. Pay Fiber Invoice (HTLC)"** -> show channel balance deduct and 32-byte `payment_preimage` revealed in 42ms.
  3. Click **"3. Verify Preimage & Release"** -> show WebCrypto SHA-256 match, `HTTP 200 OK`, and receipt added to the Anti-Replay Ledger.
  4. Click **"Test Anti-Replay (409)"** -> show `409 REPLAY_DETECTED`.
  5. Click **"Test Budget Cap (403)"** -> show `403 BUDGET_CALL_EXCEEDED`.
- **Voiceover:**
  > "Watch the full HTTP 402 loop: calling the AI endpoint without a subscription returns HTTP 402 with a Fiber invoice. Paying over the channel reveals the cryptographic HTLC preimage. The gateway verifies SHA-256(preimage) == payment_hash, releases the metered response, and locks the receipt so replays return 409 Conflict—while budget guardrails block runaway agent loops with 403."

## [1:25 – 1:50] Real Node.js Gateway + 4-Tool MCP Server + Live Fiber RPC Support
- **Visual:** Switch to terminal and run:
  ```bash
  node --test tests/meter.test.mjs
  ```
- **Voiceover:**
  > "Under the hood, it's a zero-dependency Node.js 20 ESM gateway and a 4-tool stdio MCP server for Claude Desktop and AI agents. Point `FIBER_RPC_URL` at any live local Fiber node to switch from deterministic Pudge-Sim mode to live Fiber RPC (`node_info`, `list_channels`, `new_invoice`, `get_invoice`, `send_payment`). All 24 automated E2E, anti-replay, budget, and MCP tests pass."

## [1:50 – 2:00] Closing & Go-To-Market
- **Visual:** Show GitHub repo (`github.com/xgbtxy/fiber-ai-meter`) and MIT license.
- **Voiceover:**
  > "Fiber AI Meter turns Nervos Fiber into the native micropayment rail for autonomous AI agents—zero subscriptions, zero credit cards, sub-cent metering. Thank you!"
