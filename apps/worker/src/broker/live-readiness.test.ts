import { describe, expect, it } from 'vitest'
import { DEFAULT_LIVE_CONTROLS, evaluateLiveReadiness, parseLiveLimits, parseMaxRiskAmount } from './live-readiness'

const now = Date.parse('2026-12-03T12:00:00.000Z')
const account = { environment: 'LIVE', deviceActive: true, observedAt: new Date(now - 5_000).toISOString() }
const validation = {
  demoOrderReference: 'DEMO-123',
  stopVerifiedAt: now - 60_000,
  historyReconciledAt: now - 60_000,
  liveToolsVerifiedAt: now - 60_000,
  operatorReviewedAt: now - 30_000,
}

describe('LIVE readiness policy', () => {
  it('starts disabled and paused when no account validation exists', () => {
    const result = evaluateLiveReadiness(account, DEFAULT_LIVE_CONTROLS, null, now)
    expect(result.ready).toBe(false)
    expect(result.entryEnabled).toBe(false)
    expect(result.reasons).toContain('Verified DEMO fill and LIVE broker readiness are pending.')
  })

  it('accepts only exact integer limits within the system ceilings', () => {
    expect(parseMaxRiskAmount('9.99')).toBe(999)
    expect(parseMaxRiskAmount('0.01')).toBe(1)
    expect(parseMaxRiskAmount('50')).toBe(5000)
    for (const amount of ['0', '-1', '1.234', '1000000', '1e3', 5, null]) expect(() => parseMaxRiskAmount(amount)).toThrow()
    expect(parseLiveLimits({ maxRiskBps: 50, maxDailyLossBps: 200, maxDrawdownBps: 1000 })).toEqual({ maxRiskBps: 50, maxDailyLossBps: 200, maxDrawdownBps: 1000 })
    expect(parseLiveLimits({ maxRiskBps: 10, maxDailyLossBps: 100, maxDrawdownBps: 500 })).toEqual({ maxRiskBps: 10, maxDailyLossBps: 100, maxDrawdownBps: 500 })
    for (const value of [
      { maxRiskBps: 0, maxDailyLossBps: 200, maxDrawdownBps: 1000 },
      { maxRiskBps: 51, maxDailyLossBps: 200, maxDrawdownBps: 1000 },
      { maxRiskBps: 1.5, maxDailyLossBps: 200, maxDrawdownBps: 1000 },
      { maxRiskBps: 50, maxDailyLossBps: 201, maxDrawdownBps: 1000 },
      { maxRiskBps: 50, maxDailyLossBps: 200, maxDrawdownBps: 1001 },
      { maxRiskBps: 50, maxDailyLossBps: 200, maxDrawdownBps: 1000, enabled: true },
      null,
    ]) expect(() => parseLiveLimits(value)).toThrow('Invalid LIVE risk limits')
  })

  it('requires a fresh, bound LIVE account and complete operator evidence', () => {
    const controls = { ...DEFAULT_LIVE_CONTROLS, enabled: true, paused: false, maxRiskAmountCents: 1000 }
    expect(evaluateLiveReadiness(account, controls, validation, now)).toEqual({ ready: true, entryEnabled: true, reasons: [] })
    for (const changed of [
      { ...account, environment: 'DEMO' },
      { ...account, deviceActive: false },
      { ...account, observedAt: new Date(now - 31_000).toISOString() },
      { ...account, observedAt: new Date(now + 1_000).toISOString() },
      { ...account, observedAt: null },
    ]) expect(evaluateLiveReadiness(changed, controls, validation, now).entryEnabled).toBe(false)
    expect(evaluateLiveReadiness(account, controls, { ...validation, stopVerifiedAt: 0 }, now).entryEnabled).toBe(false)
    expect(evaluateLiveReadiness(account, controls, { ...validation, operatorReviewedAt: now + 1_000 }, now).entryEnabled).toBe(false)
  })

  it('keeps a ready account off until separately enabled and unpaused', () => {
    expect(evaluateLiveReadiness(account, { ...DEFAULT_LIVE_CONTROLS, maxRiskAmountCents: 1000 }, validation, now)).toMatchObject({ ready: true, entryEnabled: false })
    expect(evaluateLiveReadiness(account, { ...DEFAULT_LIVE_CONTROLS, enabled: true, maxRiskAmountCents: 1000 }, validation, now)).toMatchObject({ ready: true, entryEnabled: false })
  })
})
