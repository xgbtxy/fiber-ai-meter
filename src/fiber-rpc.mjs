/**
 * Nervos Fiber Network JSON-RPC 2.0 Adapter
 * Implements standard Fiber RPC methods:
 *   - node_info
 *   - list_channels
 *   - new_invoice
 *   - get_invoice
 *   - send_payment
 *
 * Supports two transparent modes:
 *   1. LIVE mode: connects to a real local/remote Fiber node via `rpcUrl` (e.g. FIBER_RPC_URL=http://127.0.0.1:8227)
 *   2. PUDGE_SIM mode: deterministic zero-funds Pudge Testnet channel & HTLC invoice simulator
 *      using real Node.js `node:crypto` SHA-256 payment_preimage -> payment_hash proofs so judges
 *      can verify the complete HTTP 402 + Fiber payment loop locally in <10 seconds.
 */

import crypto from 'node:crypto';

export function sha256Hex(hexOrString) {
  const clean = String(hexOrString).replace(/^0x/i, '');
  const buf = /^[0-9a-fA-F]+$/.test(clean) && clean.length % 2 === 0
    ? Buffer.from(clean, 'hex')
    : Buffer.from(String(hexOrString), 'utf8');
  return '0x' + crypto.createHash('sha256').update(buf).digest('hex');
}

export function verifyPreimage(preimageHex, expectedPaymentHashHex) {
  if (!preimageHex || !expectedPaymentHashHex) return false;
  const normPre = String(preimageHex).trim().toLowerCase();
  const normHash = String(expectedPaymentHashHex).trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(normPre) || !/^0x[0-9a-f]{64}$/.test(normHash)) {
    return false;
  }
  const computed = sha256Hex(normPre).toLowerCase();
  const a = Buffer.from(computed.slice(2), 'hex');
  const b = Buffer.from(normHash.slice(2), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function toHexBigInt(val) {
  return '0x' + BigInt(val).toString(16);
}

function fromHexBigInt(val) {
  if (typeof val === 'bigint') return val;
  if (typeof val === 'number') return BigInt(Math.floor(val));
  const s = String(val || '0x0');
  return BigInt(s.startsWith('0x') ? s : s);
}

export class FiberRpcClient {
  constructor({ rpcUrl = process.env.FIBER_RPC_URL || '', currency = 'Fibt', initialLocalBalance = 500_000_000_000n, initialRemoteBalance = 100_000_000_000n } = {}) {
    this.rpcUrl = rpcUrl ? String(rpcUrl).trim() : '';
    this.mode = this.rpcUrl ? 'live' : 'pudge-sim';
    this.currency = currency; // Fibt = Fiber Testnet (Pudge)
    this._rpcId = 1;

    // Deterministic Pudge simulation state
    this._nodePubkey = '0x02a7f4c9d3e1b8064f2a9c5e71d38b4f90e1c2a5d6f8b3c4e9a1b2c3d4e5f6a7b8';
    this._peerId = 'QmFiberAiMeterPudgeGatewayNodeV1';
    this._channels = [
      {
        channel_id: '0x9f3b8c7d6e5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c',
        is_public: true,
        channel_outpoint: '0x4d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e00000000',
        peer_id: 'QmNervosPudgeLspRouter01',
        funding_udt_type_script: null,
        state: { state_name: 'CHANNEL_READY' },
        local_balance: toHexBigInt(initialLocalBalance),   // 5,000 CKB in shannons
        remote_balance: toHexBigInt(initialRemoteBalance), // 1,000 CKB in shannons
        offered_tlc_balance: '0x0',
        received_tlc_balance: '0x0',
        asset: 'CKB'
      },
      {
        channel_id: '0x1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b',
        is_public: true,
        channel_outpoint: '0x7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f00000001',
        peer_id: 'QmNervosPudgeUsdiLiquidity02',
        funding_udt_type_script: {
          code_hash: '0x25c29dc317811a6f6f3985a7a97183888726ed63686383e084bff3b49ba8d063',
          hash_type: 'type',
          args: '0x55534449' // USDI testnet marker
        },
        state: { state_name: 'CHANNEL_READY' },
        local_balance: toHexBigInt(250_000_000n), // 250.000000 USDI
        remote_balance: toHexBigInt(50_000_000n), // 50.000000 USDI
        offered_tlc_balance: '0x0',
        received_tlc_balance: '0x0',
        asset: 'USDI'
      }
    ];
    this._invoices = new Map();
    this._payments = new Map();
  }

  async _callLiveRpc(method, params = []) {
    const id = this._rpcId++;
    const payload = { id, jsonrpc: '2.0', method, params };
    const res = await fetch(this.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) {
      throw new Error(`Fiber RPC HTTP ${res.status} on ${method}`);
    }
    const json = await res.json();
    if (json.error) {
      throw new Error(`Fiber RPC error on ${method}: ${json.error.message || JSON.stringify(json.error)}`);
    }
    return json.result;
  }

  async nodeInfo() {
    if (this.mode === 'live') {
      return this._callLiveRpc('node_info', []);
    }
    return {
      version: 'fiber-ai-meter-pudge-sim/1.0.0',
      commit_hash: 'pudge-testnet-sim',
      node_id: this._nodePubkey,
      node_name: 'fiber-ai-meter-gateway',
      peer_id: this._peerId,
      addresses: ['/ip4/127.0.0.1/tcp/8228/p2p/' + this._peerId],
      chain_hash: '0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606', // CKB Pudge Testnet genesis hash
      open_channel_auto_accept_min_ckb_funding_amount: '0x2540be400',
      auto_accept_channel_ckb_funding_amount: '0x2540be400',
      default_funding_lock_script: {
        code_hash: '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8',
        hash_type: 'type',
        args: '0x' + '11'.repeat(20)
      },
      tlc_expiry_delta: '0x5265c00',
      tlc_min_value: '0x1',
      tlc_fee_proportional_millionths: '0x3e8',
      channel_count: this._channels.length,
      pending_channel_count: 0,
      peers_count: this._channels.length,
      mode: 'pudge-sim'
    };
  }

  async listChannels({ peer_id = null } = {}) {
    if (this.mode === 'live') {
      return this._callLiveRpc('list_channels', [peer_id ? { peer_id } : {}]);
    }
    const channels = peer_id
      ? this._channels.filter((c) => c.peer_id === peer_id)
      : this._channels;
    return { channels: channels.map((c) => ({ ...c })) };
  }

  async newInvoice({
    amount,
    description = 'Fiber AI Metered Call',
    currency = this.currency,
    payment_preimage = null,
    expiry = 300,
    asset = 'CKB'
  }) {
    if (this.mode === 'live') {
      const params = {
        amount: typeof amount === 'string' && amount.startsWith('0x') ? amount : toHexBigInt(amount),
        description,
        currency,
        expiry: toHexBigInt(expiry),
        hash_algorithm: 'sha256'
      };
      if (payment_preimage) params.payment_preimage = payment_preimage;
      return this._callLiveRpc('new_invoice', [params]);
    }

    const amountBig = fromHexBigInt(amount);
    if (amountBig <= 0n) {
      throw new Error('Invoice amount must be > 0');
    }
    const preimage = payment_preimage && /^0x[0-9a-fA-F]{64}$/.test(payment_preimage)
      ? payment_preimage.toLowerCase()
      : '0x' + crypto.randomBytes(32).toString('hex');
    const paymentHash = sha256Hex(preimage);
    const nowSec = Math.floor(Date.now() / 1000);
    const invoiceCode = `fibt1${amountBig.toString(36)}p${paymentHash.slice(2, 34)}q${nowSec.toString(36)}`;

    const record = {
      invoice_address: invoiceCode,
      invoice: {
        currency,
        amount: toHexBigInt(amountBig),
        signature: '0x' + crypto.createHash('sha256').update(invoiceCode).digest('hex'),
        data: {
          timestamp: toHexBigInt(nowSec),
          payment_hash: paymentHash,
          attrs: [
            { Description: description },
            { ExpiryTime: toHexBigInt(expiry) },
            { HashAlgorithm: 'sha256' }
          ]
        }
      },
      status: 'Open',
      asset: String(asset || 'CKB').toUpperCase(),
      amount_atomic: amountBig.toString(),
      created_at: nowSec,
      expires_at: nowSec + Number(expiry || 300),
      _sim_preimage: preimage
    };

    this._invoices.set(paymentHash, record);
    return {
      invoice_address: record.invoice_address,
      invoice: record.invoice,
      payment_hash: paymentHash,
      status: record.status,
      mode: 'pudge-sim'
    };
  }

  async getInvoice(paymentHash) {
    if (this.mode === 'live') {
      return this._callLiveRpc('get_invoice', [paymentHash]);
    }
    const rec = this._invoices.get(String(paymentHash).toLowerCase());
    if (!rec) {
      return { status: 'NotFound', invoice_address: null, invoice: null };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (rec.status === 'Open' && nowSec > rec.expires_at) {
      rec.status = 'Expired';
    }
    return {
      invoice_address: rec.invoice_address,
      invoice: rec.invoice,
      status: rec.status
    };
  }

  async sendPayment({ invoice, payment_hash = null }) {
    if (this.mode === 'live') {
      return this._callLiveRpc('send_payment', [{ invoice }]);
    }

    let rec = null;
    if (payment_hash) {
      rec = this._invoices.get(String(payment_hash).toLowerCase()) || null;
    } else if (invoice) {
      for (const item of this._invoices.values()) {
        if (item.invoice_address === invoice) {
          rec = item;
          break;
        }
      }
    }
    if (!rec) {
      throw new Error('Invoice not found in Pudge simulation node');
    }
    if (rec.status === 'Paid') {
      throw new Error('Invoice already paid');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec > rec.expires_at) {
      rec.status = 'Expired';
      throw new Error('Invoice expired');
    }

    const amountBig = fromHexBigInt(rec.invoice.amount);
    const channel = this._channels.find((c) => c.asset === rec.asset) || this._channels[0];
    const localBal = fromHexBigInt(channel.local_balance);
    const remoteBal = fromHexBigInt(channel.remote_balance);
    if (localBal < amountBig) {
      throw new Error(`Insufficient channel local balance (${localBal} < ${amountBig})`);
    }

    // Off-chain HTLC balance update (0.01% routing fee = 1 bps, min 1 unit)
    const feeBig = amountBig / 10_000n > 0n ? amountBig / 10_000n : 1n;
    channel.local_balance = toHexBigInt(localBal - amountBig - feeBig);
    channel.remote_balance = toHexBigInt(remoteBal + amountBig);
    rec.status = 'Paid';

    const paymentResult = {
      payment_hash: rec.invoice.data.payment_hash,
      payment_preimage: rec._sim_preimage,
      status: 'Success',
      created_at: toHexBigInt(nowSec),
      last_updated_at: toHexBigInt(nowSec),
      fee: toHexBigInt(feeBig),
      amount: rec.invoice.amount,
      channel_id: channel.channel_id,
      mode: 'pudge-sim'
    };
    this._payments.set(rec.invoice.data.payment_hash, paymentResult);
    return paymentResult;
  }
}
