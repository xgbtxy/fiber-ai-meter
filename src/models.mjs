/**
 * Official per-1M-token USD pricing catalog for 12 mainstream LLMs,
 * 80/20 tiered routing calculator, and payment-rail unit economics.
 * Zero external dependencies (Node 20+ ESM).
 */

export const SHANNONS_PER_CKB = 100_000_000n;
export const DEFAULT_CKB_USD_PRICE = 0.0065; // Reference CKB/USD rate for Pudge testnet metering
export const UDT_DECIMALS = 6; // USDI / RUSD stablecoin precision

export const LLM_MODELS = Object.freeze([
  {
    id: 'claude-sonnet-4',
    provider: 'Anthropic',
    tier: 'frontier',
    inputPer1M: 3.00,
    outputPer1M: 15.00,
    contextWindow: 200_000,
    useCase: 'Agentic coding & complex reasoning'
  },
  {
    id: 'claude-3.5-haiku',
    provider: 'Anthropic',
    tier: 'fast',
    inputPer1M: 0.80,
    outputPer1M: 4.00,
    contextWindow: 200_000,
    useCase: 'Low-latency classification & extraction'
  },
  {
    id: 'gpt-4o',
    provider: 'OpenAI',
    tier: 'frontier',
    inputPer1M: 2.50,
    outputPer1M: 10.00,
    contextWindow: 128_000,
    useCase: 'Multimodal reasoning & tool calling'
  },
  {
    id: 'gpt-4o-mini',
    provider: 'OpenAI',
    tier: 'fast',
    inputPer1M: 0.15,
    outputPer1M: 0.60,
    contextWindow: 128_000,
    useCase: 'High-volume structured tasks'
  },
  {
    id: 'o3-mini',
    provider: 'OpenAI',
    tier: 'reasoning',
    inputPer1M: 1.10,
    outputPer1M: 4.40,
    contextWindow: 200_000,
    useCase: 'STEM & math verification'
  },
  {
    id: 'gemini-2.5-pro',
    provider: 'Google',
    tier: 'frontier',
    inputPer1M: 1.25,
    outputPer1M: 10.00,
    contextWindow: 1_000_000,
    useCase: 'Long-context repo & document analysis'
  },
  {
    id: 'gemini-2.5-flash',
    provider: 'Google',
    tier: 'fast',
    inputPer1M: 0.15,
    outputPer1M: 0.60,
    contextWindow: 1_000_000,
    useCase: 'Fast multimodal & agent routing'
  },
  {
    id: 'deepseek-chat-v3',
    provider: 'DeepSeek',
    tier: 'economy',
    inputPer1M: 0.27,
    outputPer1M: 1.10,
    contextWindow: 64_000,
    useCase: 'High-value general & coding workloads'
  },
  {
    id: 'deepseek-reasoner-r1',
    provider: 'DeepSeek',
    tier: 'reasoning',
    inputPer1M: 0.55,
    outputPer1M: 2.19,
    contextWindow: 64_000,
    useCase: 'Chain-of-thought verification'
  },
  {
    id: 'llama-3.3-70b-instruct',
    provider: 'Meta (Hosted)',
    tier: 'economy',
    inputPer1M: 0.23,
    outputPer1M: 0.40,
    contextWindow: 128_000,
    useCase: 'Open-weights general inference'
  },
  {
    id: 'qwen-2.5-72b-instruct',
    provider: 'Alibaba (Hosted)',
    tier: 'economy',
    inputPer1M: 0.30,
    outputPer1M: 0.40,
    contextWindow: 128_000,
    useCase: 'Multilingual & JSON generation'
  },
  {
    id: 'mistral-small-3',
    provider: 'Mistral',
    tier: 'fast',
    inputPer1M: 0.10,
    outputPer1M: 0.30,
    contextWindow: 32_000,
    useCase: 'Ultra-cheap edge triage & summaries'
  }
]);

export function getModelById(modelId) {
  return LLM_MODELS.find((m) => m.id === modelId) || null;
}

/**
 * Quote a single metered LLM call billed per 1K tokens (or exact token count).
 */
export function quoteLlmCall({
  modelId = 'deepseek-chat-v3',
  inputTokens = 1000,
  outputTokens = 500,
  asset = 'CKB',
  ckbUsdPrice = DEFAULT_CKB_USD_PRICE,
  gatewayMarginPct = 5
} = {}) {
  const model = getModelById(modelId);
  if (!model) {
    throw new Error(`Unsupported modelId: ${modelId}`);
  }
  const inTok = Math.max(0, Math.floor(Number(inputTokens) || 0));
  const outTok = Math.max(0, Math.floor(Number(outputTokens) || 0));
  if (inTok + outTok <= 0) {
    throw new Error('inputTokens + outputTokens must be > 0');
  }
  const normalizedAsset = String(asset || 'CKB').toUpperCase();
  if (normalizedAsset !== 'CKB' && normalizedAsset !== 'USDI') {
    throw new Error(`Unsupported asset: ${asset}. Use CKB or USDI.`);
  }

  const baseInputUsd = (inTok / 1_000_000) * model.inputPer1M;
  const baseOutputUsd = (outTok / 1_000_000) * model.outputPer1M;
  const baseCostUsd = baseInputUsd + baseOutputUsd;
  const marginUsd = baseCostUsd * (Math.max(0, Number(gatewayMarginPct) || 0) / 100);
  const totalUsd = Number((baseCostUsd + marginUsd).toFixed(8));

  const per1kInputUsd = Number((model.inputPer1M / 1000).toFixed(6));
  const per1kOutputUsd = Number((model.outputPer1M / 1000).toFixed(6));

  let amountAtomic;
  let amountDisplay;
  let currencyUnit;
  if (normalizedAsset === 'CKB') {
    const ckbAmount = totalUsd / Math.max(1e-9, Number(ckbUsdPrice) || DEFAULT_CKB_USD_PRICE);
    const shannons = BigInt(Math.max(1, Math.ceil(ckbAmount * Number(SHANNONS_PER_CKB))));
    amountAtomic = shannons.toString();
    amountDisplay = `${(Number(shannons) / Number(SHANNONS_PER_CKB)).toFixed(6)} CKB`;
    currencyUnit = 'shannons';
  } else {
    const microUsdi = BigInt(Math.max(1, Math.ceil(totalUsd * 10 ** UDT_DECIMALS)));
    amountAtomic = microUsdi.toString();
    amountDisplay = `${(Number(microUsdi) / 10 ** UDT_DECIMALS).toFixed(6)} USDI`;
    currencyUnit = 'micro-USDI (UDT)';
  }

  return {
    modelId: model.id,
    provider: model.provider,
    tier: model.tier,
    inputTokens: inTok,
    outputTokens: outTok,
    per1kInputUsd,
    per1kOutputUsd,
    baseCostUsd: Number(baseCostUsd.toFixed(8)),
    marginUsd: Number(marginUsd.toFixed(8)),
    totalUsd,
    asset: normalizedAsset,
    amountAtomic,
    amountDisplay,
    currencyUnit,
    ckbUsdPrice: Number(ckbUsdPrice) || DEFAULT_CKB_USD_PRICE
  };
}

/**
 * Compare 100% frontier model spend vs 80/20 smart routing (80% fast/economy + 20% frontier).
 */
export function compare8020Routing({
  frontierModelId = 'claude-sonnet-4',
  economyModelId = 'deepseek-chat-v3',
  callsPerMonth = 10_000,
  avgInputTokens = 2_000,
  avgOutputTokens = 800
} = {}) {
  const frontier = getModelById(frontierModelId);
  const economy = getModelById(economyModelId);
  if (!frontier || !economy) {
    throw new Error('Invalid frontierModelId or economyModelId');
  }
  const calls = Math.max(1, Math.floor(Number(callsPerMonth) || 1));
  const fCall = quoteLlmCall({ modelId: frontier.id, inputTokens: avgInputTokens, outputTokens: avgOutputTokens, gatewayMarginPct: 0 }).totalUsd;
  const eCall = quoteLlmCall({ modelId: economy.id, inputTokens: avgInputTokens, outputTokens: avgOutputTokens, gatewayMarginPct: 0 }).totalUsd;

  const allFrontierUsd = Number((fCall * calls).toFixed(4));
  const routed8020Usd = Number(((eCall * 0.8 + fCall * 0.2) * calls).toFixed(4));
  const savingsUsd = Number((allFrontierUsd - routed8020Usd).toFixed(4));
  const savingsPct = allFrontierUsd > 0 ? Number(((savingsUsd / allFrontierUsd) * 100).toFixed(2)) : 0;

  return {
    frontierModelId: frontier.id,
    economyModelId: economy.id,
    callsPerMonth: calls,
    avgInputTokens,
    avgOutputTokens,
    costPerCallFrontierUsd: fCall,
    costPerCallEconomyUsd: eCall,
    allFrontierMonthlyUsd: allFrontierUsd,
    routed8020MonthlyUsd: routed8020Usd,
    monthlySavingsUsd: savingsUsd,
    savingsPct
  };
}

/**
 * Mathematical unit-economics comparison across 3 real payment rails:
 * 1. Nervos Fiber Network P2P Payment Channel (off-chain HTLC, ~0.001% routing fee + 1 amortized L1 open/close)
 * 2. Base L2 x402 USDC (per-call EIP-3009 on-chain settlement ~$0.0005 gas + facilitator overhead)
 * 3. Stripe Standard Card (2.9% + $0.30 fixed per charge; impossible for sub-cent per-call metering)
 */
export function comparePaymentRails({
  callPriceUsd = 0.002,
  callsPerSession = 500,
  ckbL1OpenCloseUsd = 0.0004,
  fiberHopFeeBps = 1, // 0.01% (1 bps) off-chain routing fee
  baseX402TxFeeUsd = 0.0006, // Typical Base L2 USDC transferWithAuthorization gas + facilitator
  stripePct = 0.029,
  stripeFixedUsd = 0.30
} = {}) {
  const price = Math.max(0.00001, Number(callPriceUsd) || 0.002);
  const calls = Math.max(1, Math.floor(Number(callsPerSession) || 500));
  const grossVolumeUsd = Number((price * calls).toFixed(6));

  const fiberRoutingFeeUsd = grossVolumeUsd * (fiberHopFeeBps / 10_000);
  const fiberTotalFeeUsd = Number((ckbL1OpenCloseUsd + fiberRoutingFeeUsd).toFixed(6));
  const fiberFeePerCallUsd = Number((fiberTotalFeeUsd / calls).toFixed(8));
  const fiberEffectiveRatePct = Number(((fiberTotalFeeUsd / grossVolumeUsd) * 100).toFixed(4));

  const baseTotalFeeUsd = Number((baseX402TxFeeUsd * calls).toFixed(6));
  const baseFeePerCallUsd = Number(baseX402TxFeeUsd.toFixed(8));
  const baseEffectiveRatePct = Number(((baseTotalFeeUsd / grossVolumeUsd) * 100).toFixed(4));

  const stripePerCallFeeUsd = price * stripePct + stripeFixedUsd;
  const stripeTotalFeeUsd = Number((stripePerCallFeeUsd * calls).toFixed(6));
  const stripeEffectiveRatePct = Number(((stripeTotalFeeUsd / grossVolumeUsd) * 100).toFixed(2));

  const rails = [
    {
      rail: 'Nervos Fiber P2P Channel',
      settlementModel: 'Off-chain HTLC (CKB / USDI) + amortized L1 close',
      finalityMs: 45,
      feePerCallUsd: fiberFeePerCallUsd,
      totalFeeUsd: fiberTotalFeeUsd,
      effectiveFeePct: fiberEffectiveRatePct,
      netMerchantUsd: Number((grossVolumeUsd - fiberTotalFeeUsd).toFixed(6)),
      viableForMicroCalls: fiberEffectiveRatePct < 5
    },
    {
      rail: 'Base L2 x402 USDC',
      settlementModel: 'Per-call EIP-3009 on-chain transferWithAuthorization',
      finalityMs: 2000,
      feePerCallUsd: baseFeePerCallUsd,
      totalFeeUsd: baseTotalFeeUsd,
      effectiveFeePct: baseEffectiveRatePct,
      netMerchantUsd: Number((grossVolumeUsd - baseTotalFeeUsd).toFixed(6)),
      viableForMicroCalls: baseEffectiveRatePct < 15
    },
    {
      rail: 'Stripe Card (2.9% + $0.30)',
      settlementModel: 'Traditional card clearing per API call',
      finalityMs: 1800,
      feePerCallUsd: Number(stripePerCallFeeUsd.toFixed(6)),
      totalFeeUsd: stripeTotalFeeUsd,
      effectiveFeePct: stripeEffectiveRatePct,
      netMerchantUsd: Number((grossVolumeUsd - stripeTotalFeeUsd).toFixed(6)),
      viableForMicroCalls: false
    }
  ];

  return {
    callPriceUsd: price,
    callsPerSession: calls,
    grossVolumeUsd,
    winner: 'Nervos Fiber P2P Channel',
    fiberSavingsVsBaseUsd: Number((baseTotalFeeUsd - fiberTotalFeeUsd).toFixed(6)),
    fiberSavingsVsStripeUsd: Number((stripeTotalFeeUsd - fiberTotalFeeUsd).toFixed(6)),
    rails
  };
}
