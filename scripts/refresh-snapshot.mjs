#!/usr/bin/env node
/**
 * Fetches live Nervos CKB Pudge Testnet JSON-RPC telemetry:
 *   - get_tip_header
 *   - get_blockchain_info
 *   - get_fee_rate_statistics
 * Writes docs/data/snapshot.json with anti-empty-overwrite protection.
 * Zero external dependencies (Node 20+ ESM).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LLM_MODELS, compare8020Routing, comparePaymentRails, DEFAULT_CKB_USD_PRICE } from '../src/models.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RPC_URL = process.env.CKB_RPC_URL || 'https://testnet.ckbapp.dev/';
export const DEFAULT_SNAPSHOT_PATH = path.resolve(__dirname, '..', 'docs', 'data', 'snapshot.json');

export function decodeEpochHex(epochHex) {
  const v = BigInt(epochHex || '0x0');
  const number = Number(v & 0xffffffn);
  const index = Number((v >> 24n) & 0xffffn);
  const length = Number((v >> 40n) & 0xffffn);
  return { number, index, length };
}

async function rpcCall(rpcUrl, method, params = []) {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
    signal: AbortSignal.timeout(15_000)
  });
  if (!res.ok) {
    throw new Error(`CKB RPC HTTP ${res.status} on ${method}`);
  }
  const json = await res.json();
  if (json.error) {
    throw new Error(`CKB RPC error on ${method}: ${json.error.message || JSON.stringify(json.error)}`);
  }
  return json.result;
}

export function validateSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return false;
  if (!snap.network || snap.network.chain !== 'ckb_testnet') return false;
  if (!Number.isInteger(snap.network.tipBlockNumber) || snap.network.tipBlockNumber <= 0) return false;
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(snap.network.tipHash || ''))) return false;
  if (!Array.isArray(snap.models) || snap.models.length < 12) return false;
  return true;
}

export function safeWriteSnapshot(snapshotPath, snap) {
  if (!validateSnapshot(snap)) {
    throw new Error('Refusing to write invalid or empty snapshot (anti-empty-overwrite protection triggered)');
  }
  fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
  const tmpPath = `${snapshotPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(snap, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, snapshotPath);
  return snapshotPath;
}

export async function refreshSnapshot({ rpcUrl = DEFAULT_RPC_URL, outPath = DEFAULT_SNAPSHOT_PATH } = {}) {
  const [tipHeader, chainInfo, feeStats] = await Promise.all([
    rpcCall(rpcUrl, 'get_tip_header'),
    rpcCall(rpcUrl, 'get_blockchain_info'),
    rpcCall(rpcUrl, 'get_fee_rate_statistics')
  ]);

  const tipBlockNumber = parseInt(tipHeader.number, 16);
  const tipTimestampMs = parseInt(tipHeader.timestamp, 16);
  const medianTimeMs = parseInt(chainInfo.median_time, 16);
  const meanFeeShannonsPerKb = parseInt(feeStats?.mean || '0x0', 16);
  const medianFeeShannonsPerKb = parseInt(feeStats?.median || '0x0', 16);
  const epochDecoded = decodeEpochHex(tipHeader.epoch);

  // Typical Fiber channel open/close tx is ~1.2 KB on CKB L1
  const l1ChannelOpenCloseShannons = Math.max(1000, Math.round(medianFeeShannonsPerKb * 1.2 * 2));
  const l1ChannelOpenCloseCkb = Number((l1ChannelOpenCloseShannons / 1e8).toFixed(8));
  const l1ChannelOpenCloseUsd = Number((l1ChannelOpenCloseCkb * DEFAULT_CKB_USD_PRICE).toFixed(6));

  const snapshot = {
    schemaVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    source: {
      rpcEndpoint: rpcUrl,
      methods: ['get_tip_header', 'get_blockchain_info', 'get_fee_rate_statistics']
    },
    network: {
      name: 'Nervos CKB Pudge Testnet',
      chain: chainInfo.chain,
      tipBlockNumber,
      tipHash: tipHeader.hash,
      tipTimestampIso: new Date(tipTimestampMs).toISOString(),
      medianTimeIso: new Date(medianTimeMs).toISOString(),
      epochHex: tipHeader.epoch,
      epoch: epochDecoded,
      difficultyHex: chainInfo.difficulty,
      isInitialBlockDownload: Boolean(chainInfo.is_initial_block_download),
      feeRate: {
        meanShannonsPerKb: meanFeeShannonsPerKb,
        medianShannonsPerKb: medianFeeShannonsPerKb,
        estimatedChannelOpenCloseCkb: l1ChannelOpenCloseCkb,
        estimatedChannelOpenCloseUsd: l1ChannelOpenCloseUsd
      }
    },
    models: LLM_MODELS,
    routing8020Baseline: compare8020Routing(),
    paymentRailsBaseline: comparePaymentRails({
      callPriceUsd: 0.002,
      callsPerSession: 500,
      ckbL1OpenCloseUsd: Math.max(0.0001, l1ChannelOpenCloseUsd)
    })
  };

  safeWriteSnapshot(outPath, snapshot);
  return snapshot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  refreshSnapshot()
    .then((snap) => {
      process.stdout.write(
        `[snapshot] OK chain=${snap.network.chain} block=${snap.network.tipBlockNumber} medianFee=${snap.network.feeRate.medianShannonsPerKb} shannons/KB -> ${DEFAULT_SNAPSHOT_PATH}\n`
      );
    })
    .catch((err) => {
      process.stderr.write(`[snapshot] ERROR (existing snapshot preserved): ${err.message}\n`);
      process.exitCode = 1;
    });
}
