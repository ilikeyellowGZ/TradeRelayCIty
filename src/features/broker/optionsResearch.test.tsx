import { describe, expect, it } from 'vitest'
import { defaultOptionRules, parseCandles, parseQuotes, runOptionsResearch, type Candle, type Quote, type ResearchStrategyId, type Timeframe } from './optionsResearch'

const start = Date.UTC(2026, 0, 1)
const bars = (values: number[][], minutes: number): Candle[] => values.map(([open, high, low, close], index) => ({ time: start + index * minutes * 60000, open, high, low, close }))
const mirror = (input: Candle[]): Candle[] => input.map((bar) => ({ time: bar.time, open: 200 - bar.open, high: 200 - bar.low, low: 200 - bar.high, close: 200 - bar.close }))
function pullback(): Candle[] { const values = Array.from({ length: 60 }, (_, index) => [100 + index * .05, 100.4 + index * .05, 99.6 + index * .05, 100 + index * .05]); const reference = values.at(-1)![3] - 1.1; values.push([reference + .15, reference + .30, reference - .16, reference + .25]); return bars(values, 15) }
function breakout(): Candle[] { const values = Array.from({ length: 104 }, () => [100, 100.35, 99.65, 100]); for (const index of [20, 40, 60]) values[index] = [100, 101, 99.65, 100]; values.push([100, 102, 99.9, 101.8], [101.3, 101.4, 100.8, 100.9], [100.85, 101.5, 100.8, 101.45]); return bars(values, 60) }
function divergence(): Candle[] { const values = Array.from({ length: 42 }, (_, index) => { const close = 100 + (index % 4 - 2) * .12 + index * .015; return [close - .04, close + .35, close - .35, close] }); values[20] = [100, 100.4, 98, 100.15]; values[30] = [100.3, 100.7, 97, 100.5]; values[33] = [100.5, 101.2, 100.2, 101]; return bars(values, 1440) }
function fibonacci(): Candle[] { const values = Array.from({ length: 30 }, () => [100, 100.5, 99.5, 100]); for (const [index, low] of [[5, 97], [12, 98], [20, 99]]) values[index] = [100, 100.5, low, 100]; for (const [index, high] of [[8, 103], [16, 105], [24, 107]]) values[index] = [100, high, 99.5, 100]; values[27] = [104.5, 105, 104, 104.5]; values[28] = [104.5, 105, 104, 104.5]; values[29] = [102.8, 104.5, 102.5, 103.5]; return bars(values, 60) }
function scalping(): Candle[] { const values = Array.from({ length: 24 }, () => [100, 100.4, 99.6, 100]); values.push([100.2, 101.2, 100.1, 101]); return bars(values, 5) }
const rules = { ...defaultOptionRules, minimumDte: 0, maximumDte: 90, maximumPremiumRisk: 500, startingEquity: 100000 }
function chain(signal: Candle, next: Candle, kind: 'CALL' | 'PUT'): Quote[] { const base: Quote = { time: signal.time - 60000, symbol: 'XYZ', contractId: kind, kind, strike: signal.close, expiry: Date.UTC(2026, 2, 1, 23, 59, 59), bid: 1, ask: 1.2, multiplier: 100 }; return [base, { ...base, time: signal.time + 60000, bid: 1.1, ask: 1.3 }, { ...base, time: next.time + 60000, bid: 1.7, ask: 1.9 }] }
function replay(strategyId: ResearchStrategyId, input: Candle[], timeframe: Timeframe, minutes: number, kind: 'CALL' | 'PUT') { const signal = input.at(-1)!, next: Candle = { time: signal.time + minutes * 60000, open: signal.close, high: signal.close + 1, low: signal.close - 1, close: signal.close }; return runOptionsResearch({ strategyId, timeframe, symbol: 'XYZ', candles: [...input, next], quotes: chain(signal, next, kind), rules }) }

describe('browser options research', () => {
  it('validates CSV schema, timestamps and contract multiplier', () => {
    expect(parseCandles('timestamp,open,high,low,close\n2026-01-01T00:00:00Z,1,2,0.5,1')).toHaveLength(1)
    expect(() => parseCandles('timestamp,open,high,low,close\n2026-01-01,1,2,0.5,1')).toThrow('UTC offset')
    expect(parseQuotes('quote_timestamp,underlying_symbol,contract_id,call_put,strike,expiry,bid,ask,contract_multiplier\n2026-01-01T00:00:00Z,XYZ,C1,CALL,100,2026-03-01,1,1.2,150')[0].multiplier).toBe(150)
    expect(() => parseQuotes('quote_timestamp,underlying_symbol,contract_id,call_put,strike,expiry,bid,ask\n2026-01-01T00:00:00Z,XYZ,C1,CALL,100,2026-03-01,1,1.2')).toThrow('contract_multiplier')
  })
  it('maps bullish signals to calls and bearish signals to puts for all three setups', () => {
    for (const [id, input, timeframe, minutes] of [['ema50_pullback_v1', pullback(), 'M15', 15], ['breakout_retest_v1', breakout(), 'H1', 60], ['daily_rsi_divergence_v1', divergence().slice(0, 34), 'D1', 1440]] as const) {
      for (const [candles, kind, direction] of [[input, 'CALL', 'BUY'], [mirror(input), 'PUT', 'SELL']] as const) {
        const trade = replay(id, candles, timeframe, minutes, kind).trades[0]
        expect(trade, `${id} ${kind}`).toMatchObject({ signal: direction, kind, contract: kind, status: 'closed', netPnl: 40 })
      }
    }
  })
  it('keeps the 50 EMA Pullback on M15', () => {
    const hourly = pullback().map((bar, index) => ({ ...bar, time: start + index * 60 * 60000 }))
    const result = replay('ema50_pullback_v1', hourly, 'H1', 60, 'CALL')
    expect(result.trades).toHaveLength(0)
    expect(result.decisions[0].reason).toMatch(/requires M15/)
  })
  it('does not enter on the breakout candle or before a divergence pivot is confirmed', () => {
    const breakoutOnly = breakout().slice(0, 105), next = { ...breakoutOnly.at(-1)!, time: breakoutOnly.at(-1)!.time + 3600000, open: 101.8, high: 102, low: 101.5, close: 101.8 }
    const pending = runOptionsResearch({ strategyId: 'breakout_retest_v1', timeframe: 'H1', symbol: 'XYZ', candles: [...breakoutOnly, next], quotes: chain(breakoutOnly.at(-1)!, next, 'CALL'), rules })
    expect(pending.trades).toHaveLength(0)
    expect(pending.decisions.some((decision) => /waiting/.test(decision.reason))).toBe(true)
    const early = divergence().slice(0, 32), future = { ...early.at(-1)!, time: early.at(-1)!.time + 86400000 }
    const unconfirmed = runOptionsResearch({ strategyId: 'daily_rsi_divergence_v1', timeframe: 'D1', symbol: 'XYZ', candles: [...early, future], quotes: chain(early.at(-1)!, future, 'CALL'), rules })
    expect(unconfirmed.trades).toHaveLength(0)
  })
  it('rejects stale quotes and never selects a future contract', () => {
    const input = pullback(), signal = input.at(-1)!, next: Candle = { ...signal, time: signal.time + 900000, open: signal.close, high: signal.close + 1, low: signal.close - 1 }
    const future = { ...chain(signal, next, 'CALL')[0], contractId: 'FUTURE', time: signal.time + 1000 }
    const stale = { ...chain(signal, next, 'CALL')[0], time: signal.time - 7200000 }
    const result = runOptionsResearch({ strategyId: 'ema50_pullback_v1', timeframe: 'M15', symbol: 'XYZ', candles: [...input, next], quotes: [stale, future], rules })
    expect(result.trades[0]).toMatchObject({ status: 'skipped', contract: null })
    expect(result.decisions.some((decision) => /stale/i.test(decision.reason))).toBe(true)
  })
  it('skips a next fill that falls after the expiry exit cutoff', () => {
    const input = divergence().slice(0, 34), signal = input.at(-1)!, next = { ...divergence()[34] }
    const quotes = chain(signal, next, 'CALL').map((quote) => ({ ...quote, expiry: Date.UTC(2026, 1, 4, 23, 59, 59) }))
    const report = runOptionsResearch({ strategyId: 'daily_rsi_divergence_v1', timeframe: 'D1', symbol: 'XYZ', candles: [...input, next], quotes, rules: { ...rules, exitCutoffDays: 1 } })
    expect(report.trades[0]).toMatchObject({ status: 'skipped', reason: expect.stringContaining('expiry exit cutoff') })
  })
  it('signals a frozen Fibonacci impulse only after confirmed swings and preserves its target', () => {
    const input = fibonacci(), report = replay('fibonacci_pullback_v1', input, 'H1', 60, 'CALL')
    expect(report.trades[0]).toMatchObject({ signal: 'BUY', kind: 'CALL', target: 107, status: 'closed' })
    const late = [...input]; late[24] = { ...late[24], high: 100.5 }; late[27] = { ...late[27], high: 107 }
    expect(replay('fibonacci_pullback_v1', late, 'H1', 60, 'CALL').trades).toHaveLength(0)
    expect(replay('fibonacci_pullback_v1', mirror(input), 'H1', 60, 'PUT').trades[0]).toMatchObject({ signal: 'SELL', kind: 'PUT' })
    const fourHour = input.map((bar, index) => ({ ...bar, time: start + index * 240 * 60000 }))
    expect(replay('fibonacci_pullback_v1', fourHour, 'H4', 240, 'CALL').trades[0]).toMatchObject({ signal: 'BUY', kind: 'CALL', status: 'closed' })
    expect(runOptionsResearch({ strategyId: 'fibonacci_pullback_v1', timeframe: 'M15', symbol: 'XYZ', candles: [...input, { ...input.at(-1)!, time: input.at(-1)!.time + 3600000 }], quotes: [], rules }).decisions[0].reason).toMatch(/requires H1 or H4/)
  })
  it('runs the Scalping breakout preset and exits after five closed candles', () => {
    const input = scalping(), signal = input.at(-1)!
    const future = Array.from({ length: 6 }, (_, index) => ({ time: signal.time + (index + 1) * 5 * 60000, open: 101, high: 101.1, low: 100.9, close: 101 }))
    const quotes = chain(signal, future[4], 'CALL')
    const report = runOptionsResearch({ strategyId: 'scalping_preset_v1', timeframe: 'M5', symbol: 'XYZ', candles: [...input, ...future], quotes, rules })
    expect(report.trades[0]).toMatchObject({ signal: 'BUY', kind: 'CALL', status: 'closed', reason: 'time_exit' })
    expect(report.trades[0].exitTime).toBe(new Date(future[4].time).toISOString())
    expect(report.summary.signalFrequency).toMatch(/1 signals across \d+ eligible sessions/)
    expect(report.summary.winRateSampleSize).toBe(1)
    const oneMinute = input.map((bar, index) => ({ ...bar, time: start + index * 60000 }))
    const oneMinuteFuture = future.map((bar, index) => ({ ...bar, time: oneMinute.at(-1)!.time + (index + 1) * 60000 }))
    const oneMinuteReport = runOptionsResearch({ strategyId: 'scalping_preset_v1', timeframe: 'M1', symbol: 'XYZ', candles: [...oneMinute, ...oneMinuteFuture], quotes: chain(oneMinute.at(-1)!, oneMinuteFuture[4], 'CALL'), rules })
    expect(oneMinuteReport.trades[0]).toMatchObject({ kind: 'CALL', status: 'closed', reason: 'time_exit' })
  })
})
