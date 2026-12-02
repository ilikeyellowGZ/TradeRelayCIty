"""Deterministic, research-only strategies over fully closed underlying candles."""
from __future__ import annotations

from dataclasses import dataclass
from statistics import median

from .strategy import Candle, CandidateSignal, Evaluation, atr, confirmed_swings, evaluate_closed_bars, validate_bars


@dataclass(frozen=True)
class Parameter:
    name: str
    default: float
    minimum: float
    maximum: float
    integer: bool = False


@dataclass(frozen=True)
class StrategyDefinition:
    id: str
    version: str
    name: str
    timeframes: tuple[str, ...]
    minimum_bars: int
    parameters: tuple[Parameter, ...]
    complexity: int = 3
    holding_period: str = "Until stop or target"


REGISTRY = {
    item.id: item for item in (
        StrategyDefinition("ict_baseline_v1", "0.1.0", "ICT sweep and FVG", ("M15",), 100, ()),
        StrategyDefinition("ema50_pullback_v1", "1.0.0", "50 EMA Pullback", ("M15",), 55, (
            Parameter("proximity_atr", .25, .01, 2), Parameter("stop_buffer_atr", .25, .01, 2),
            Parameter("reward_risk", 1.8, .5, 10), Parameter("slope_bars", 5, 1, 20, True),
            Parameter("wick_body_ratio", 2, 1, 10),
        ), 3),
        StrategyDefinition("breakout_retest_v1", "1.0.0", "Breakout and Retest", ("H1", "H4"), 105, (
            Parameter("lookback", 100, 30, 500, True), Parameter("touches", 3, 2, 10, True),
            Parameter("tolerance_atr", .25, .01, 2), Parameter("breakout_atr", .25, .01, 2),
            Parameter("minimum_body_fraction", .6, .1, 1), Parameter("retest_bars", 10, 1, 30, True),
            Parameter("stop_buffer_atr", .25, .01, 2), Parameter("reward_risk", 2, .5, 10),
        ), 4),
        StrategyDefinition("daily_rsi_divergence_v1", "1.0.0", "Daily RSI Divergence", ("D1",), 34, (
            Parameter("rsi_period", 14, 2, 50, True), Parameter("minimum_pivot_gap", 5, 3, 30, True),
            Parameter("maximum_pivot_gap", 30, 5, 100, True), Parameter("minimum_rsi_difference", 3, .1, 30),
            Parameter("confirmation_bars", 3, 1, 10, True), Parameter("stop_buffer_atr", .25, .01, 2),
            Parameter("reward_risk", 2, .5, 10),
        ), 4),
        StrategyDefinition("fibonacci_pullback_v1", "1.0.0", "Fibonacci Pullback", ("H1", "H4"), 30, (), 4, "Up to 10 closed candles after the impulse"),
        StrategyDefinition("scalping_preset_v1", "1.0.0", "Scalping Preset", ("M5", "M1"), 25, (), 5, "At most five closed candles"),
        StrategyDefinition("trend_following_v1", "1.0.0", "Trend Following", ("H1", "H4", "D1"), 55, (), 1),
        StrategyDefinition("momentum_v1", "1.0.0", "Momentum", ("H1", "M15", "H4"), 55, (), 2),
        StrategyDefinition("breakout_v1", "1.0.0", "Breakout", ("M15", "H1"), 25, (), 2),
        StrategyDefinition("range_trading_v1", "1.0.0", "Range Trading", ("M15", "H1"), 35, (), 3),
        StrategyDefinition("mean_reversion_v1", "1.0.0", "Mean Reversion", ("M15", "H1"), 25, (), 3),
        StrategyDefinition("end_of_day_breakout_v1", "1.0.0", "End-of-Day Breakout", ("M15",), 25, (), 4, "Until five minutes before session close"),
        StrategyDefinition("news_breakout_v1", "1.0.0", "News Breakout", ("M1",), 20, (), 5, "At most 30 minutes"),
    )
}


def settings_for(strategy_id: str, overrides: dict | None = None) -> dict[str, float]:
    if strategy_id not in REGISTRY:
        raise ValueError(f"Unknown strategy: {strategy_id}")
    definition = REGISTRY[strategy_id]
    values = {parameter.name: parameter.default for parameter in definition.parameters}
    for key, value in (overrides or {}).items():
        parameter = next((item for item in definition.parameters if item.name == key), None)
        if parameter is None or isinstance(value, bool) or not isinstance(value, (float, int)) or not parameter.minimum <= value <= parameter.maximum or (parameter.integer and not isinstance(value, int)):
            raise ValueError(f"Invalid {strategy_id} parameter: {key}")
        values[key] = value
    if strategy_id == "daily_rsi_divergence_v1" and values["minimum_pivot_gap"] > values["maximum_pivot_gap"]:
        raise ValueError("minimum_pivot_gap must not exceed maximum_pivot_gap")
    return values


def required_bars(strategy_id: str, settings: dict[str, float]) -> int:
    base = REGISTRY[strategy_id].minimum_bars
    if strategy_id == "ema50_pullback_v1":
        return max(base, 50 + int(settings["slope_bars"]))
    if strategy_id == "breakout_retest_v1":
        return max(base, int(settings["lookback"]) + 5)
    if strategy_id == "daily_rsi_divergence_v1":
        return max(base, int(settings["rsi_period"]) + 6)
    return base


def _ema(bars: list[Candle], length: int = 50) -> list[float | None]:
    values: list[float | None] = [None] * len(bars)
    if len(bars) < length:
        return values
    current = sum(bar.close for bar in bars[:length]) / length
    values[length - 1] = current
    for index in range(length, len(bars)):
        current += (bars[index].close - current) * 2 / (length + 1)
        values[index] = current
    return values


def _rsi(bars: list[Candle], period: int) -> list[float | None]:
    values: list[float | None] = [None] * len(bars)
    if len(bars) <= period:
        return values
    changes = [bars[i].close - bars[i - 1].close for i in range(1, len(bars))]
    gain = sum(max(0, change) for change in changes[:period]) / period
    loss = sum(max(0, -change) for change in changes[:period]) / period
    def reading() -> float:
        return 100 if loss == 0 else 100 - 100 / (1 + gain / loss)
    values[period] = reading()
    for index in range(period + 1, len(bars)):
        change = changes[index - 1]
        gain = (gain * (period - 1) + max(0, change)) / period
        loss = (loss * (period - 1) + max(0, -change)) / period
        values[index] = reading()
    return values


def _engulf(previous: Candle, bar: Candle, direction: str) -> bool:
    if direction == "BUY":
        return previous.close < previous.open and bar.close > bar.open and bar.open <= previous.close and bar.close >= previous.open
    return previous.close > previous.open and bar.close < bar.open and bar.open >= previous.close and bar.close <= previous.open


def _signal(direction: str, symbol: str, bar: Candle, stop: float, reward: float, evidence: str) -> Evaluation:
    risk = bar.close - stop if direction == "BUY" else stop - bar.close
    if risk <= 0:
        return Evaluation(None, "Stop is on the wrong side of the signal close")
    target = bar.close + reward * risk if direction == "BUY" else bar.close - reward * risk
    return Evaluation(CandidateSignal(direction, symbol, bar.close, stop, target, bar.timestamp, 1, evidence), evidence)


def _pullback(symbol: str, bars: list[Candle], config: dict[str, float]) -> Evaluation:
    current = len(bars) - 1
    averages, volatility = _ema(bars), atr(bars)[current]
    if volatility is None or volatility <= 0 or current - int(config["slope_bars"]) < 49:
        return Evaluation(None, "ATR(14) is unavailable")
    bar, previous = bars[current], bars[current - 1]
    slope = int(config["slope_bars"])
    for direction in ("BUY", "SELL"):
        ema_now, ema_then, ema_previous = averages[current], averages[current - slope], averages[current - 1]
        assert ema_now is not None and ema_then is not None and ema_previous is not None
        trending = ema_now > ema_then and previous.close > ema_previous if direction == "BUY" else ema_now < ema_then and previous.close < ema_previous
        near = bar.low <= ema_now + config["proximity_atr"] * volatility and bar.high >= ema_now - config["proximity_atr"] * volatility
        closes_side = bar.close > ema_now if direction == "BUY" else bar.close < ema_now
        body = abs(bar.close - bar.open)
        wick = min(bar.open, bar.close) - bar.low if direction == "BUY" else bar.high - max(bar.open, bar.close)
        rejection = body > 0 and (bar.close > bar.open if direction == "BUY" else bar.close < bar.open) and wick >= config["wick_body_ratio"] * body
        if trending and near and closes_side and (_engulf(previous, bar, direction) or rejection):
            stop = (bar.low - config["stop_buffer_atr"] * volatility) if direction == "BUY" else (bar.high + config["stop_buffer_atr"] * volatility)
            return _signal(direction, symbol, bar, stop, config["reward_risk"], f"{direction} EMA50={ema_now:.6g}; ATR14={volatility:.6g}; {'engulfing' if _engulf(previous, bar, direction) else 'rejection'}")
    return Evaluation(None, "No confirmed 50 EMA pullback candle")


def _level(bars: list[Candle], breakout: int, direction: str, config: dict[str, float], volatility: float) -> tuple[float, float] | None:
    lookback, touches = int(config["lookback"]), int(config["touches"])
    prior = bars[breakout - 1].close
    start = max(0, breakout - lookback)
    highs, lows = confirmed_swings(bars[:breakout])
    pivots = [(index, price) for index, price in (highs if direction == "BUY" else lows) if start <= index and index + 2 < breakout]
    tolerance = config["tolerance_atr"] * volatility
    candidates: list[tuple[float, float]] = []
    for _, price in pivots:
        group = [other for _, other in pivots if abs(other - price) <= tolerance]
        if len(group) < touches:
            continue
        level = median(group)
        if (level > prior if direction == "BUY" else level < prior):
            candidates.append((level, tolerance))
    if not candidates:
        return None
    return min(candidates, key=lambda item: abs(item[0] - prior))


def _retest(symbol: str, bars: list[Candle], config: dict[str, float]) -> Evaluation:
    current = len(bars) - 1
    volatilities = atr(bars)
    window = int(config["retest_bars"])
    # Rebuild setup state from closed bars. No future candle can affect a past decision.
    active: tuple[int, str, float, float] | None = None
    last_reason = "No confirmed breakout above or below a three-touch swing level"
    for index in range(int(config["lookback"]) + 4, current + 1):
        bar = bars[index]
        if active is not None:
            armed_at, direction, level, tolerance = active
            if index - armed_at > window:
                active, last_reason = None, "Retest expired after the configured closed-candle window"
            elif (bar.close < level - tolerance if direction == "BUY" else bar.close > level + tolerance):
                active, last_reason = None, "Retest invalidated by a close beyond the frozen tolerance zone"
            elif index > armed_at:
                touched = bar.low <= level + tolerance and bar.high >= level - tolerance
                reclaimed = bar.close > level if direction == "BUY" else bar.close < level
                if touched and reclaimed and _engulf(bars[index - 1], bar, direction):
                    if index == current:
                        volatility = volatilities[index]
                        if volatility is None:
                            return Evaluation(None, "ATR(14) is unavailable")
                        stop = min(bar.low, level) - config["stop_buffer_atr"] * volatility if direction == "BUY" else max(bar.high, level) + config["stop_buffer_atr"] * volatility
                        return _signal(direction, symbol, bar, stop, config["reward_risk"], f"{direction} retest; frozen level={level:.6g}; tolerance={tolerance:.6g}; breakout={bars[armed_at].timestamp.isoformat()}")
                    active, last_reason = None, "Retest already signaled"
                    continue
                last_reason = f"Retest waiting at frozen level {level:.6g}; {index - armed_at}/{window} closed candles"
        if active is not None:
            continue
        volatility = volatilities[index]
        if volatility is None or volatility <= 0 or bar.high <= bar.low:
            continue
        body_fraction = abs(bar.close - bar.open) / (bar.high - bar.low)
        if body_fraction < config["minimum_body_fraction"]:
            continue
        for direction in ("BUY", "SELL"):
            if (bar.close <= bar.open if direction == "BUY" else bar.close >= bar.open):
                continue
            found = _level(bars, index, direction, config, volatility)
            if found is None:
                continue
            level, tolerance = found
            if (bar.close >= level + config["breakout_atr"] * volatility if direction == "BUY" else bar.close <= level - config["breakout_atr"] * volatility):
                active = (index, direction, level, tolerance)
                last_reason = f"Breakout armed; retest waiting at frozen level {level:.6g}; 0/{window} closed candles"
                break
    return Evaluation(None, last_reason)


def _divergence(symbol: str, bars: list[Candle], config: dict[str, float]) -> Evaluation:
    current = len(bars) - 1
    readings = _rsi(bars, int(config["rsi_period"]))
    highs, lows = confirmed_swings(bars)
    candidates: list[tuple[int, str, float, float, int]] = []
    for direction, pivots in (("BUY", lows), ("SELL", highs)):
        for (first, first_price), (second, second_price) in zip(pivots, pivots[1:]):
            gap = second - first
            if not config["minimum_pivot_gap"] <= gap <= config["maximum_pivot_gap"] or second + 2 >= current:
                continue
            first_rsi, second_rsi = readings[first], readings[second]
            if first_rsi is None or second_rsi is None:
                continue
            divergence = second_price < first_price and second_rsi >= first_rsi + config["minimum_rsi_difference"] if direction == "BUY" else second_price > first_price and second_rsi <= first_rsi - config["minimum_rsi_difference"]
            if divergence and second + 2 < current <= second + 2 + int(config["confirmation_bars"]):
                candidates.append((second, direction, first_rsi, second_rsi, first))
    if not candidates:
        return Evaluation(None, "No confirmed RSI divergence pivot pair in its trigger window")
    second, direction, first_rsi, second_rsi, first = max(candidates)
    pivot = bars[second]
    triggered = bars[current].close > pivot.high if direction == "BUY" else bars[current].close < pivot.low
    if not triggered:
        return Evaluation(None, f"Divergence confirmed at pivot {second}; waiting for a close beyond its {'high' if direction == 'BUY' else 'low'}")
    # The first qualifying close owns the pair; later closes cannot resignal it.
    for index in range(second + 3, current):
        if (bars[index].close > pivot.high if direction == "BUY" else bars[index].close < pivot.low):
            return Evaluation(None, "Divergence pivot pair already signaled")
    volatility = atr(bars)[current]
    if volatility is None:
        return Evaluation(None, "ATR(14) is unavailable")
    stop = pivot.low - config["stop_buffer_atr"] * volatility if direction == "BUY" else pivot.high + config["stop_buffer_atr"] * volatility
    return _signal(direction, symbol, bars[current], stop, config["reward_risk"], f"{direction} RSI divergence; pivots={first},{second}; RSI={first_rsi:.2f},{second_rsi:.2f}; trigger={current}")


def _breakout(symbol: str, bars: list[Candle], *, lookback: int = 20, reward: float = 2) -> Evaluation:
    bar = bars[-1]
    volatility = atr(bars)[-1]
    if volatility is None or volatility <= 0:
        return Evaluation(None, "ATR(14) is unavailable")
    previous = bars[-lookback - 1:-1]
    high, low = max(item.high for item in previous), min(item.low for item in previous)
    if bar.close > high + .25 * volatility:
        direction, stop = "BUY", high - .5 * volatility
    elif bar.close < low - .25 * volatility:
        direction, stop = "SELL", low + .5 * volatility
    else:
        return Evaluation(None, f"No close beyond the previous {lookback} candles plus 0.25 ATR")
    result = _signal(direction, symbol, bar, stop, reward, f"{direction} breakout; frozen high={high:.6g}; low={low:.6g}; ATR14={volatility:.6g}")
    if result.signal and (result.signal.target <= bar.close if direction == "BUY" else result.signal.target >= bar.close):
        return Evaluation(None, "Breakout target is invalid")
    return result


def _fibonacci(symbol: str, bars: list[Candle]) -> Evaluation:
    current = len(bars) - 1
    highs, lows = confirmed_swings(bars)
    volatility = atr(bars)[current]
    if volatility is None or volatility <= 0:
        return Evaluation(None, "ATR(14) is unavailable")
    # A pivot enters the set only after both candles to its right have closed.
    impulses: list[tuple[int, str, int, float, float]] = []
    expired = False
    for direction in ("BUY", "SELL"):
        ending = highs if direction == "BUY" else lows
        starting = lows if direction == "BUY" else highs
        for pos in range(1, len(ending)):
            end_index, end_price = ending[pos]
            confirmed_at = end_index + 2
            if confirmed_at >= current:
                continue
            prior_ends = [item for item in ending[:pos] if item[0] + 2 <= confirmed_at]
            prior_starts = [item for item in starting if item[0] < end_index and item[0] + 2 <= confirmed_at]
            if not prior_ends or len(prior_starts) < 2:
                continue
            start_index, start_price = prior_starts[-1]
            if (start_price <= prior_starts[-2][1] or end_price <= prior_ends[-1][1]) if direction == "BUY" else (start_price >= prior_starts[-2][1] or end_price >= prior_ends[-1][1]):
                continue
            if (end_price <= start_price if direction == "BUY" else start_price <= end_price):
                continue
            if current - confirmed_at > 10:
                expired = True
                continue
            impulses.append((confirmed_at, direction, start_index, start_price, end_price))
    if not impulses:
        return Evaluation(None, "Fibonacci pullback window expired after 10 closed candles" if expired else "No confirmed rising or falling swing impulse in its 10-candle window")
    confirmed_at, direction, start_index, start, end = max(impulses, key=lambda item: (item[0], item[2]))
    span = abs(end - start)
    level_382 = end - .382 * span if direction == "BUY" else end + .382 * span
    level_50 = end - .5 * span if direction == "BUY" else end + .5 * span
    level_618 = end - .618 * span if direction == "BUY" else end + .618 * span
    for index in range(confirmed_at - 1, current + 1):
        bar = bars[index]
        if (bar.low <= start if direction == "BUY" else bar.high >= start):
            return Evaluation(None, "Impulse invalidated by a break of its origin")
        if index <= confirmed_at:
            continue
        in_zone = bar.low <= level_382 and bar.high >= level_618 if direction == "BUY" else bar.high >= level_382 and bar.low <= level_618
        reclaimed = bar.close > level_50 and bar.close > bar.open if direction == "BUY" else bar.close < level_50 and bar.close < bar.open
        if in_zone and reclaimed:
            if index < current:
                return Evaluation(None, "Impulse already signaled; one entry per impulse")
            stop = start - .25 * volatility if direction == "BUY" else start + .25 * volatility
            target = end
            if (stop >= bar.close or target <= bar.close if direction == "BUY" else stop <= bar.close or target >= bar.close) or stop <= 0 or target <= 0:
                return Evaluation(None, "Fibonacci stop or target is invalid or target already passed")
            evidence = f"{direction} Fibonacci pullback; impulse={bars[start_index].timestamp.isoformat()} to {bars[confirmed_at-2].timestamp.isoformat()}; 38.2={level_382:.6g}; 50={level_50:.6g}; 61.8={level_618:.6g}"
            return Evaluation(CandidateSignal(direction, symbol, bar.close, stop, target, bar.timestamp, 1, evidence), evidence)
    return Evaluation(None, f"Frozen Fibonacci impulse waiting for a 50% reclaim; {current - confirmed_at}/10 closed candles")


def _simple_strategies(strategy_id: str, symbol: str, bars: list[Candle], *, session_close=None, events=None, spread=None, spread_cap=None) -> Evaluation:
    bar, previous = bars[-1], bars[-2]
    volatility = atr(bars)[-1]
    if volatility is None or volatility <= 0:
        return Evaluation(None, "ATR(14) is unavailable")
    if strategy_id == "breakout_v1":
        return _breakout(symbol, bars)
    if strategy_id == "end_of_day_breakout_v1":
        if session_close is None:
            return Evaluation(None, "Missing session schedule and timezone")
        minutes = (session_close - bar.timestamp).total_seconds() / 60
        if not 15 <= minutes <= 60:
            return Evaluation(None, "Outside the 15–60 minute session-close entry window")
        return _breakout(symbol, bars)
    if strategy_id == "news_breakout_v1":
        if not events:
            return Evaluation(None, "Missing timestamped high-impact event data")
        if spread_cap is None or spread is None:
            return Evaluation(None, "Missing observed spread or configured spread cap")
        if spread > spread_cap:
            return Evaluation(None, "Observed spread exceeds configured cap")
        event = next((event for event in events if 5 <= (bar.timestamp - event).total_seconds() / 60 <= 15), None)
        if event is None:
            return Evaluation(None, "No relevant event in the 5–15 minute entry window")
        prior = [item for item in bars if event - __import__('datetime').timedelta(minutes=15) <= item.timestamp < event]
        if len(prior) < 15:
            return Evaluation(None, "Incomplete pre-release M1 candles")
        high, low = max(item.high for item in prior), min(item.low for item in prior)
        direction = "BUY" if bar.close > high else "SELL" if bar.close < low else None
        if direction is None:
            return Evaluation(None, "No news range breakout")
        for earlier in bars:
            if event + __import__('datetime').timedelta(minutes=5) <= earlier.timestamp < bar.timestamp and (earlier.close > high or earlier.close < low):
                return Evaluation(None, "Event already signaled")
        return _signal(direction, symbol, bar, low if direction == "BUY" else high, 1.5, "First close beyond frozen pre-release range")
    if strategy_id == "trend_following_v1":
        fast, slow = _ema(bars, 20), _ema(bars, 50)
        direction = "BUY" if fast[-2] <= slow[-2] and fast[-1] > slow[-1] else "SELL" if fast[-2] >= slow[-2] and fast[-1] < slow[-1] else None
        return _signal(direction, symbol, bar, bar.close + (-2 if direction == "BUY" else 2) * volatility, 2, "EMA20/50 crossover") if direction else Evaluation(None, "No EMA20/50 crossover")
    if strategy_id == "momentum_v1":
        ema = _ema(bars, 50)[-1]
        now = (bar.close / bars[-11].close - 1) * 100
        before = (previous.close / bars[-12].close - 1) * 100
        direction = "BUY" if before <= .5 < now and bar.close > ema else "SELL" if before >= -.5 > now and bar.close < ema else None
        return _signal(direction, symbol, bar, bar.close + (-2 if direction == "BUY" else 2) * volatility, 2, "10-bar rate-of-change threshold and EMA50 filter") if direction else Evaluation(None, "No filtered momentum threshold crossing")
    if strategy_id == "range_trading_v1":
        prior = bars[-31:-1]
        high, low = max(item.high for item in prior), min(item.low for item in prior)
        if bar.low <= low and bar.high >= high:
            return Evaluation(None, "Candle touched both range boundaries")
        rsi = _rsi(bars, 14)[-1]
        direction = "BUY" if bar.low <= low < bar.close and rsi < 35 else "SELL" if bar.high >= high > bar.close and rsi > 65 else None
        if direction:
            stop = low - .5 * volatility if direction == "BUY" else high + .5 * volatility
            target = high if direction == "BUY" else low
            if (stop < bar.close < target if direction == "BUY" else target < bar.close < stop):
                return Evaluation(CandidateSignal(direction, symbol, bar.close, stop, target, bar.timestamp, 1, "Frozen 30-bar range boundary and RSI14"), "Range reversal")
        return Evaluation(None, "No valid range reversal")
    if strategy_id == "mean_reversion_v1":
        def bands(data):
            values = [item.close for item in data[-20:]]
            mean = sum(values) / 20
            deviation = (sum((value - mean) ** 2 for value in values) / 20) ** .5
            return mean, mean - 2 * deviation, mean + 2 * deviation
        middle, lower, upper = bands(bars)
        _, prior_lower, prior_upper = bands(bars[:-1])
        direction = "BUY" if previous.close < prior_lower and bar.close > lower else "SELL" if previous.close > prior_upper and bar.close < upper else None
        if direction:
            stop = previous.low - volatility if direction == "BUY" else previous.high + volatility
            if (stop < bar.close < middle if direction == "BUY" else middle < bar.close < stop):
                return Evaluation(CandidateSignal(direction, symbol, bar.close, stop, middle, bar.timestamp, 1, "SMA20 two-standard-deviation band reclaim"), "Mean reversion")
        return Evaluation(None, "No valid mean-reversion band reclaim")
    return Evaluation(None, f"Unknown strategy: {strategy_id}")


def evaluate_strategy(strategy_id: str, symbol: str, bars: list[Candle], timeframe: str, *, settings: dict | None = None, higher_bars: list[Candle] | None = None, session_close=None, events=None, spread=None, spread_cap=None) -> Evaluation:
    definition = REGISTRY.get(strategy_id)
    if definition is None:
        return Evaluation(None, f"Unknown strategy: {strategy_id}")
    if timeframe not in definition.timeframes:
        return Evaluation(None, f"{definition.name} requires {' or '.join(definition.timeframes)} candles; received {timeframe}")
    if (problem := validate_bars(bars)):
        return Evaluation(None, problem)
    config = settings_for(strategy_id, settings)
    minimum = required_bars(strategy_id, config)
    if len(bars) < minimum:
        return Evaluation(None, f"{definition.name} requires at least {minimum} closed {timeframe} candles; received {len(bars)}")
    if not symbol.strip():
        return Evaluation(None, "Underlying symbol is missing")
    if strategy_id == "ict_baseline_v1":
        if higher_bars is None:
            return Evaluation(None, "ICT baseline requires closed H1 candles")
        return evaluate_closed_bars(symbol, bars, higher_bars)
    if strategy_id == "ema50_pullback_v1":
        return _pullback(symbol, bars, config)
    if strategy_id == "breakout_retest_v1":
        return _retest(symbol, bars, config)
    if strategy_id == "daily_rsi_divergence_v1":
        return _divergence(symbol, bars, config)
    if strategy_id == "fibonacci_pullback_v1":
        return _fibonacci(symbol, bars)
    if strategy_id == "scalping_preset_v1":
        return _breakout(symbol, bars, lookback=10, reward=1.5)
    return _simple_strategies(strategy_id, symbol, bars, session_close=session_close, events=events, spread=spread, spread_cap=spread_cap)
