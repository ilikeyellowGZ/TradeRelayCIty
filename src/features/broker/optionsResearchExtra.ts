import { atr, ema, rsi, swings, type Candle, type ResearchStrategyId, type Signal } from './optionsResearch'

type Direction = 'BUY' | 'SELL'
type Result = [Signal | null, string]

function candidate(direction: Direction, bars: Candle[], stop: number, reward: number, evidence: string, target?: number, maxHoldBars?: number): Result {
  const current = bars.at(-1)!
  const valid = direction === 'BUY' ? stop < current.close && (target === undefined || target > current.close) : stop > current.close && (target === undefined || target < current.close)
  if (!valid || stop <= 0 || (target !== undefined && target <= 0)) return [null, 'Underlying stop or target is invalid or target already passed.']
  return [{ direction, stop, reward, evidence, key: String(current.time), target, maxHoldBars }, evidence]
}

function breakout(bars: Candle[], lookback: number, reward: number, maxHoldBars?: number): Result {
  const current = bars.at(-1)!, volatility = atr(bars).at(-1)!
  if (!(volatility > 0)) return [null, 'ATR(14) is unavailable.']
  const previous = bars.slice(-lookback - 1, -1)
  const high = Math.max(...previous.map((bar) => bar.high)), low = Math.min(...previous.map((bar) => bar.low))
  if (current.close > high + .25 * volatility) return candidate('BUY', bars, high - .5 * volatility, reward, `BUY breakout; frozen high=${high}; low=${low}`, undefined, maxHoldBars)
  if (current.close < low - .25 * volatility) return candidate('SELL', bars, low + .5 * volatility, reward, `SELL breakout; frozen high=${high}; low=${low}`, undefined, maxHoldBars)
  return [null, `No close beyond the prior ${lookback} candles plus 0.25 ATR.`]
}

function fibonacci(bars: Candle[]): Result {
  const current = bars.length - 1, structure = swings(bars), volatility = atr(bars)[current]
  if (!(volatility > 0)) return [null, 'ATR(14) is unavailable.']
  const impulses: { confirmed: number; direction: Direction; startIndex: number; start: number; end: number }[] = []
  let expired = false
  for (const direction of ['BUY', 'SELL'] as const) {
    const ending = structure[direction === 'BUY' ? 'highs' : 'lows'], starting = structure[direction === 'BUY' ? 'lows' : 'highs']
    const price = (index: number, kind: 'start' | 'end') => direction === 'BUY' ? (kind === 'start' ? bars[index].low : bars[index].high) : (kind === 'start' ? bars[index].high : bars[index].low)
    for (let position = 1; position < ending.length; position++) {
      const endIndex = ending[position], confirmed = endIndex + 2
      if (confirmed >= current) continue
      const earlierEnds = ending.slice(0, position).filter((index) => index + 2 <= confirmed)
      const earlierStarts = starting.filter((index) => index < endIndex && index + 2 <= confirmed)
      if (!earlierEnds.length || earlierStarts.length < 2) continue
      const startIndex = earlierStarts.at(-1)!, start = price(startIndex, 'start'), end = price(endIndex, 'end')
      const rising = direction === 'BUY'
        ? start > price(earlierStarts.at(-2)!, 'start') && end > price(earlierEnds.at(-1)!, 'end') && end > start
        : start < price(earlierStarts.at(-2)!, 'start') && end < price(earlierEnds.at(-1)!, 'end') && start > end
      if (!rising) continue
      if (current - confirmed > 10) { expired = true; continue }
      impulses.push({ confirmed, direction, startIndex, start, end })
    }
  }
  if (!impulses.length) return [null, expired ? 'Fibonacci pullback window expired after 10 closed candles.' : 'No confirmed rising or falling swing impulse in its 10-candle window.']
  impulses.sort((a, b) => b.confirmed - a.confirmed || b.startIndex - a.startIndex)
  const { confirmed, direction, start, end, startIndex } = impulses[0]
  const span = Math.abs(end - start)
  const level382 = direction === 'BUY' ? end - .382 * span : end + .382 * span
  const level50 = direction === 'BUY' ? end - .5 * span : end + .5 * span
  const level618 = direction === 'BUY' ? end - .618 * span : end + .618 * span
  for (let index = confirmed - 1; index <= current; index++) {
    const bar = bars[index]
    if (direction === 'BUY' ? bar.low <= start : bar.high >= start) return [null, 'Impulse invalidated by a break of its origin.']
    if (index <= confirmed) continue
    const inZone = direction === 'BUY' ? bar.low <= level382 && bar.high >= level618 : bar.high >= level382 && bar.low <= level618
    const reclaimed = direction === 'BUY' ? bar.close > level50 && bar.close > bar.open : bar.close < level50 && bar.close < bar.open
    if (inZone && reclaimed) {
      if (index < current) return [null, 'Impulse already signaled; one entry per impulse.']
      const stop = direction === 'BUY' ? start - .25 * volatility : start + .25 * volatility
      return candidate(direction, bars, stop, 0, `${direction} Fibonacci pullback; impulse ${new Date(bars[startIndex].time).toISOString()} to ${new Date(bars[confirmed - 2].time).toISOString()}; 38.2=${level382}; 50=${level50}; 61.8=${level618}`, end)
    }
  }
  return [null, `Frozen Fibonacci impulse waiting for a 50% reclaim; ${current - confirmed}/10 closed candles.`]
}

export function evaluateExtra(id: ResearchStrategyId, bars: Candle[]): Result {
  const current = bars.at(-1)!, previous = bars.at(-2)!, volatility = atr(bars).at(-1)!
  if (id === 'fibonacci_pullback_v1') return fibonacci(bars)
  if (id === 'scalping_preset_v1') return breakout(bars, 10, 1.5, 5)
  if (id === 'breakout_v1') return breakout(bars, 20, 2)
  if (id === 'end_of_day_breakout_v1') return [null, 'Missing session schedule and timezone for End-of-Day Breakout.']
  if (id === 'news_breakout_v1') return [null, 'Missing timestamped event data and observed underlying spread for News Breakout.']
  if (id === 'trend_following_v1') {
    const fast = ema(bars, 20), slow = ema(bars, 50), index = bars.length - 1
    const direction = fast[index - 1] <= slow[index - 1] && fast[index] > slow[index] ? 'BUY' : fast[index - 1] >= slow[index - 1] && fast[index] < slow[index] ? 'SELL' : null
    return direction ? candidate(direction, bars, current.close + (direction === 'BUY' ? -2 : 2) * volatility, 2, 'EMA20/50 crossover') : [null, 'No EMA20/50 crossover.']
  }
  if (id === 'momentum_v1') {
    const index = bars.length - 1, average = ema(bars, 50)[index]
    const now = (current.close / bars[index - 10].close - 1) * 100, prior = (previous.close / bars[index - 11].close - 1) * 100
    const direction = prior <= .5 && now > .5 && current.close > average ? 'BUY' : prior >= -.5 && now < -.5 && current.close < average ? 'SELL' : null
    return direction ? candidate(direction, bars, current.close + (direction === 'BUY' ? -2 : 2) * volatility, 2, '10-bar rate-of-change threshold with EMA50 filter') : [null, 'No filtered momentum threshold crossing.']
  }
  if (id === 'range_trading_v1') {
    const prior = bars.slice(-31, -1), high = Math.max(...prior.map((bar) => bar.high)), low = Math.min(...prior.map((bar) => bar.low))
    if (current.low <= low && current.high >= high) return [null, 'Candle touched both range boundaries.']
    const reading = rsi(bars, 14).at(-1)!
    if (current.low <= low && current.close > low && reading < 35) return candidate('BUY', bars, low - .5 * volatility, 0, 'Frozen 30-bar range boundary and RSI14', high)
    if (current.high >= high && current.close < high && reading > 65) return candidate('SELL', bars, high + .5 * volatility, 0, 'Frozen 30-bar range boundary and RSI14', low)
    return [null, 'No valid range reversal.']
  }
  if (id === 'mean_reversion_v1') {
    const bands = (data: Candle[]) => { const values = data.slice(-20).map((bar) => bar.close), middle = values.reduce((a, b) => a + b, 0) / 20, sd = Math.sqrt(values.reduce((sum, value) => sum + (value - middle) ** 2, 0) / 20); return { middle, lower: middle - 2 * sd, upper: middle + 2 * sd } }
    const currentBands = bands(bars), priorBands = bands(bars.slice(0, -1))
    if (previous.close < priorBands.lower && current.close > currentBands.lower) return candidate('BUY', bars, previous.low - volatility, 0, 'SMA20 lower-band reclaim', currentBands.middle)
    if (previous.close > priorBands.upper && current.close < currentBands.upper) return candidate('SELL', bars, previous.high + volatility, 0, 'SMA20 upper-band reclaim', currentBands.middle)
    return [null, 'No valid mean-reversion band reclaim.']
  }
  return [null, 'HOLD is the default strategy.']
}
