export type StoredStrategyDefinition = {
  id: string
  name: string
  version: number
  timeframe: 'M1' | 'M5' | 'M15' | 'H1' | 'H4' | 'D1'
  signal: string
  stop: string
  exit: string
  requirements: string
  defaults: string
}

export type RankedStrategyDefinition = StoredStrategyDefinition & {
  backtestId: string
  complexity: number
  supported: readonly StoredStrategyDefinition['timeframe'][]
  holdingPeriod: string
}

const storedStrategyDefinitions: readonly StoredStrategyDefinition[] = [
  {
    id: 'trend-following', name: 'Trend following', version: 1, timeframe: 'H1',
    signal: 'Long when EMA(20) crosses above EMA(50); short on the reverse crossover. Use closed H1 candles.',
    stop: 'Start 2 × ATR(14) from the simulated entry. After each closed candle, trail 2 × ATR behind the best close since entry. The stop can only tighten; changes apply from the next candle.',
    exit: 'Exit at the stop or on a reverse EMA crossover.',
    requirements: 'Closed H1 candles and a next tradable fill price.',
    defaults: 'Fast EMA 20; slow EMA 50; ATR 14; initial and trailing stop 2 × ATR.',
  },
  {
    id: 'range-trading', name: 'Range trading', version: 1, timeframe: 'M15',
    signal: 'Use the previous 30 candles, excluding the signal candle, for support and resistance. Long when the candle touches support, closes inside the range, and RSI(14) is below 35; short at resistance with an inside close and RSI above 65. Skip a candle that touches both boundaries.',
    stop: 'Freeze both boundaries at the signal. Place the stop 0.5 × ATR(14) beyond the entry-side boundary.',
    exit: 'Target the opposite frozen boundary or exit at the stop.',
    requirements: 'Closed M15 candles, RSI(14), ATR(14), and a next tradable fill price.',
    defaults: 'Range 30 candles; RSI 14; long below 35; short above 65; ATR 14; stop buffer 0.5 × ATR.',
  },
  {
    id: 'breakout', name: 'Breakout', version: 1, timeframe: 'M15',
    signal: 'Long on a close more than 0.25 × ATR(14) above the previous 20 candles’ high; short below their low. Exclude the signal candle from the range.',
    stop: 'Freeze both range boundaries at the signal. Place the stop 0.5 × ATR inside the broken boundary. Reject a fill that puts the stop or target on the wrong side.',
    exit: 'Target 2 × the initial risk distance from the simulated fill, exit at the stop, or exit early on a close back inside the original range.',
    requirements: 'Closed M15 candles, ATR(14), and a next tradable fill price.',
    defaults: 'Range 20 candles; breakout threshold 0.25 × ATR; ATR 14; stop inset 0.5 × ATR; target 2R.',
  },
  {
    id: 'end-of-day-breakout', name: 'End-of-day breakout', version: 1, timeframe: 'M15',
    signal: 'Use the breakout signal only with 15–60 minutes left in the symbol’s configured trading session. Check the window again at the simulated fill; HOLD when the session schedule is missing.',
    stop: 'Use the breakout strategy’s frozen boundaries and stop 0.5 × ATR inside the broken boundary.',
    exit: 'Use breakout exits and begin closing any remaining position 5 minutes before session end at the first available tradable price at or after the cutoff. Flag the timed exit as unverified when no usable price exists before close.',
    requirements: 'Closed M15 candles, ATR(14), symbol session schedule and timezone with daylight-saving changes, and tradable prices through session close.',
    defaults: 'Breakout range 20 candles; entry window 15–60 minutes before close; timed exit 5 minutes before close; other breakout defaults unchanged.',
  },
  {
    id: 'mean-reversion', name: 'Mean reversion', version: 1, timeframe: 'M15',
    signal: 'Use SMA(20) bands at ±2 rolling standard deviations. Long when price closes back above the lower band after closing below it; short when price closes back below the upper band after closing above it. Compare each close with its own candle’s band.',
    stop: 'Place the stop 1 × ATR(14) beyond the preceding candle’s low for longs or high for shorts.',
    exit: 'Target the SMA at the signal or exit at the stop.',
    requirements: 'Closed M15 candles, rolling standard deviation, ATR(14), and a next tradable fill price.',
    defaults: 'SMA and band window 20; band width 2 standard deviations; ATR 14; stop buffer 1 × ATR.',
  },
  {
    id: 'momentum', name: 'Momentum', version: 1, timeframe: 'H1',
    signal: 'Calculate the 10-bar percentage rate of change. Long when it crosses above +0.5% and price is above EMA(50); short when it crosses below −0.5% and price is below EMA(50).',
    stop: 'Start 2 × ATR(14) from the simulated entry.',
    exit: 'Exit at the stop or when rate of change crosses zero against the position.',
    requirements: 'Closed H1 candles, ATR(14), and a next tradable fill price.',
    defaults: 'Rate-of-change window 10; threshold ±0.5%; EMA 50; ATR 14; stop 2 × ATR.',
  },
  {
    id: 'news-breakout', name: 'News breakout', version: 1, timeframe: 'M1',
    signal: 'For a timestamped high-impact event relevant to the symbol, record the high and low from the 15 minutes before release. From 5 through 15 minutes after release, take the first completed M1 candle closing outside that range when observed spread is within the configured cap. Long above; short below. Allow one entry per symbol per event.',
    stop: 'Place the stop at the opposite edge of the pre-release range.',
    exit: 'Exit at the stop or after 30 minutes.',
    requirements: 'Relevant historical event timestamps, complete M1 candles around the release, observed spread, and a configured spread cap. HOLD with a visible reason when any required input is missing.',
    defaults: 'Pre-release window 15 minutes; entry window 5–15 minutes after release; maximum hold 30 minutes; spread cap must be configured for the symbol.',
  },
  {
    id: 'ema50-pullback', name: '50 EMA Pullback', version: 1, timeframe: 'M15',
    signal: 'Enter after a closed candle pulls back near EMA(50), rejects it and closes with the prevailing EMA slope.',
    stop: 'Place the stop beyond the rejection candle plus 0.25 ATR(14).',
    exit: 'Target 1.8 times initial underlying risk or stop.',
    requirements: 'Closed M15 candles, EMA(50), ATR(14), and timestamped options bid/ask quotes.',
    defaults: 'EMA 50; slope 5 candles; proximity 0.25 ATR; target 1.8R.',
  },
  {
    id: 'breakout-retest', name: 'Breakout and Retest', version: 1, timeframe: 'H1',
    signal: 'Require a confirmed three-touch swing level, a strong breakout, and an engulfing retest within 10 closed candles.',
    stop: 'Place the stop beyond the retest candle and frozen level, plus 0.25 ATR(14).',
    exit: 'Target 2 times initial risk or stop.',
    requirements: 'Closed H1 or H4 candles, confirmed two-sided swings, ATR(14), and timestamped options bid/ask quotes.',
    defaults: '100-candle level search; three touches; 0.25 ATR tolerance and breakout buffer; 10-candle retest window.',
  },
  {
    id: 'daily-rsi-divergence', name: 'Daily RSI Divergence', version: 1, timeframe: 'D1',
    signal: 'Use two confirmed daily swing pivots showing price and RSI(14) divergence, then require a closed-candle break of the pivot.',
    stop: 'Place the stop 0.25 ATR(14) beyond the second pivot.',
    exit: 'Target 2 times initial risk or stop.',
    requirements: 'Closed D1 candles, confirmed swings, RSI(14), ATR(14), and timestamped options bid/ask quotes.',
    defaults: 'Pivot gap 5–30 candles; RSI difference 3 points; confirmation within three candles.',
  },
  {
    id: 'fibonacci-pullback', name: 'Fibonacci Pullback', version: 1, timeframe: 'H1',
    signal: 'Require two rising confirmed highs and lows for a long, or falling highs and lows for a short. Freeze the latest low-to-high or high-to-low impulse after two right-hand candles close. Within 10 later closed candles, enter after a zone touch and directional close through the 50% retracement.',
    stop: '0.25 ATR(14) beyond the frozen impulse origin.',
    exit: 'Target the prior impulse extreme. Cancel on an origin break, expiry, or invalid target. One signal per impulse.',
    requirements: 'Closed H1 or H4 candles, two-sided confirmed swings, ATR(14), and timestamped options bid/ask quotes.',
    defaults: '38.2%–61.8% zone; 50% reclaim; 10-candle window; 0.25 ATR stop buffer.',
  },
  {
    id: 'scalping-preset', name: 'Scalping Preset', version: 1, timeframe: 'M5',
    signal: 'Breakout preset: close beyond the prior 10 candles’ high or low by 0.25 ATR(14).',
    stop: 'Use the Breakout stop rule: 0.5 ATR inside the frozen broken boundary.',
    exit: 'Target 1.5 times initial risk or exit after five closed candles.',
    requirements: 'Closed M5 or M1 candles and fresh timestamped options bid/ask quotes within the configured quote age, spread cap, fees, expiry cutoff, and contract risk limit.',
    defaults: '10-candle range; 0.25 ATR breakout buffer; 1.5R target; five-candle maximum hold.',
  },
]

const metadata: Record<string, Pick<RankedStrategyDefinition, 'backtestId' | 'complexity' | 'supported' | 'holdingPeriod'>> = {
  'trend-following': { backtestId: 'trend_following_v1', complexity: 1, supported: ['H4', 'D1'], holdingPeriod: 'Until trailing stop or reverse crossover' },
  momentum: { backtestId: 'momentum_v1', complexity: 2, supported: ['M15', 'H4'], holdingPeriod: 'Until stop or momentum reversal' },
  breakout: { backtestId: 'breakout_v1', complexity: 2, supported: ['H1'], holdingPeriod: 'Until stop, target, or range re-entry' },
  'range-trading': { backtestId: 'range_trading_v1', complexity: 3, supported: ['H1'], holdingPeriod: 'Until stop or opposite range edge' },
  'mean-reversion': { backtestId: 'mean_reversion_v1', complexity: 3, supported: ['H1'], holdingPeriod: 'Until stop or signal-time SMA' },
  'ema50-pullback': { backtestId: 'ema50_pullback_v1', complexity: 3, supported: [], holdingPeriod: 'Until stop or 1.8R target' },
  'end-of-day-breakout': { backtestId: 'end_of_day_breakout_v1', complexity: 4, supported: [], holdingPeriod: 'Until five minutes before session close' },
  'breakout-retest': { backtestId: 'breakout_retest_v1', complexity: 4, supported: ['H4'], holdingPeriod: 'Until stop or target' },
  'daily-rsi-divergence': { backtestId: 'daily_rsi_divergence_v1', complexity: 4, supported: [], holdingPeriod: 'Until stop or target' },
  'fibonacci-pullback': { backtestId: 'fibonacci_pullback_v1', complexity: 4, supported: ['H4'], holdingPeriod: 'Up to 10 closed candles to enter' },
  'scalping-preset': { backtestId: 'scalping_preset_v1', complexity: 5, supported: ['M1'], holdingPeriod: 'At most five closed candles' },
  'news-breakout': { backtestId: 'news_breakout_v1', complexity: 5, supported: [], holdingPeriod: 'At most 30 minutes' },
}

export const strategyCatalog: readonly RankedStrategyDefinition[] = storedStrategyDefinitions.map((strategy) => ({ ...strategy, ...metadata[strategy.id] }))

export type ChartInterval = StoredStrategyDefinition['timeframe']
export type TimeframeFit = 'Primary' | 'Supported' | 'Unavailable'

export function timeframeFit(strategy: RankedStrategyDefinition, interval: ChartInterval): TimeframeFit {
  return strategy.timeframe === interval ? 'Primary' : strategy.supported.includes(interval) ? 'Supported' : 'Unavailable'
}

export function rankStrategies(strategies: readonly RankedStrategyDefinition[], interval: ChartInterval, sort: 'fit' | 'complexity'): RankedStrategyDefinition[] {
  const rank = { Primary: 0, Supported: 1, Unavailable: 2 }
  return [...strategies].sort((a, b) => sort === 'fit'
    ? rank[timeframeFit(a, interval)] - rank[timeframeFit(b, interval)] || a.complexity - b.complexity || a.name.localeCompare(b.name)
    : a.complexity - b.complexity || a.name.localeCompare(b.name))
}
