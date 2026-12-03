export type LiveLimits = {
  maxRiskBps: number
  maxDailyLossBps: number
  maxDrawdownBps: number
}

export type LiveControls = LiveLimits & { enabled: boolean; paused: boolean }
export type LiveAccountState = { environment: string; deviceActive: boolean; observedAt: string | null }
export type LiveValidation = {
  demoOrderReference: string
  stopVerifiedAt: number
  historyReconciledAt: number
  liveToolsVerifiedAt: number
  operatorReviewedAt: number
}
export type LiveReadiness = { ready: boolean; entryEnabled: boolean; reasons: string[] }

export const DEFAULT_LIVE_CONTROLS: LiveControls = {
  enabled: false,
  paused: true,
  maxRiskBps: 50,
  maxDailyLossBps: 200,
  maxDrawdownBps: 1000,
}

export function parseLiveLimits(value: unknown): LiveLimits {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid LIVE risk limits')
  const keys = Object.keys(value).sort()
  if (keys.join(',') !== 'maxDailyLossBps,maxDrawdownBps,maxRiskBps') throw new Error('Invalid LIVE risk limits')
  const input = value as Record<string, unknown>
  const limits = [
    ['maxRiskBps', 50],
    ['maxDailyLossBps', 200],
    ['maxDrawdownBps', 1000],
  ] as const
  for (const [name, ceiling] of limits) {
    const number = input[name]
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || number > ceiling) throw new Error('Invalid LIVE risk limits')
  }
  return { maxRiskBps: input.maxRiskBps as number, maxDailyLossBps: input.maxDailyLossBps as number, maxDrawdownBps: input.maxDrawdownBps as number }
}

export function evaluateLiveReadiness(account: LiveAccountState, controls: LiveControls, validation: LiveValidation | null, now = Date.now()): LiveReadiness {
  const reasons: string[] = []
  if (account.environment !== 'LIVE') reasons.push('A paired LIVE account is required.')
  if (!account.deviceActive) reasons.push('The connector device is revoked.')
  const observed = account.observedAt ? Date.parse(account.observedAt) : NaN
  if (!Number.isFinite(observed) || now - observed < 0 || now - observed > 30_000) reasons.push('The LIVE account snapshot is missing or stale.')
  const timestamps = validation && [validation.stopVerifiedAt, validation.historyReconciledAt, validation.liveToolsVerifiedAt, validation.operatorReviewedAt]
  if (!validation || !validation.demoOrderReference.trim() || !timestamps?.every((time) => Number.isSafeInteger(time) && time > 0 && time <= now)) {
    reasons.push('Verified DEMO fill and LIVE broker readiness are pending.')
  }
  const ready = reasons.length === 0
  if (!controls.enabled) reasons.push('LIVE trading is not enabled for this account.')
  if (controls.paused) reasons.push('LIVE trading is paused.')
  return { ready, entryEnabled: ready && controls.enabled && !controls.paused, reasons }
}
