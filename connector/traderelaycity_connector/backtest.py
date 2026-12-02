"""Small, event-driven research harness for user-supplied closed-bar CSV data.

CSV columns: timestamp (ISO-8601), open, high, low, close. All times must include
an offset or be UTC. Costs are expressed in instrument price units per round trip.
This is research tooling only; it has no broker or Worker dependencies.
"""
from __future__ import annotations

import argparse
import csv
import json
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
from pathlib import Path
from collections import Counter
from decimal import Decimal
from math import isfinite

from .strategy import Candle, CandidateSignal, evaluate_closed_bars, validate_bars
from .research_strategies import REGISTRY, evaluate_strategy, required_bars, settings_for
from .options import OptionQuote, OptionSettings, expiry_cutoff, next_contract_quote, read_options_chain, select_contract
from .risk import AccountRisk, RiskLimits, evaluate_simulated_premium_risk


@dataclass(frozen=True)
class BacktestTrade:
    direction: str
    signal_time: str
    entry_time: str | None
    exit_time: str | None
    entry: float
    stop: float
    target: float
    exit_price: float | None
    result_r: float
    status: str


def _timestamp(raw: str) -> datetime:
    value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("timestamps must include a UTC offset")
    return value


def read_candles(path: Path) -> list[Candle]:
    candles: list[Candle] = []
    with path.open(newline="", encoding="utf-8-sig") as stream:
        reader = csv.DictReader(stream)
        required = {"timestamp", "open", "high", "low", "close"}
        if not reader.fieldnames or not required.issubset(reader.fieldnames):
            raise ValueError(f"{path}: expected columns {', '.join(sorted(required))}")
        for row in reader:
            candles.append(Candle(_timestamp(row["timestamp"]), *(float(row[k]) for k in ("open", "high", "low", "close"))))
    return candles


def _simulate(signal: CandidateSignal, future: list[Candle], spread: float, slippage: float, commission: float) -> BacktestTrade:
    risk = abs(signal.entry_context - signal.stop)
    if risk <= 0:
        return BacktestTrade(signal.direction, signal.setup_time.isoformat(), None, None, signal.entry_context, signal.stop, signal.target, None, 0, "invalid")
    entry_index = next((i for i, bar in enumerate(future[:signal.expires_after_bars]) if bar.low <= signal.entry_context <= bar.high), None)
    if entry_index is None:
        return BacktestTrade(signal.direction, signal.setup_time.isoformat(), None, None, signal.entry_context, signal.stop, signal.target, None, 0, "expired_unfilled")
    entry_bar = future[entry_index]
    exit_price: float | None = None
    status = "expired_open"
    exit_time: str | None = None
    for bar in future[entry_index:entry_index + signal.expires_after_bars]:
        if signal.direction == "BUY":
            stop_hit, target_hit = bar.low <= signal.stop, bar.high >= signal.target
        else:
            stop_hit, target_hit = bar.high >= signal.stop, bar.low <= signal.target
        # Conservative OHLC handling: if both boundaries occur in one bar, assume stop first.
        if stop_hit:
            exit_price, status = signal.stop, "stopped" if not target_hit else "both_touched_stop_assumed"
        elif target_hit:
            exit_price, status = signal.target, "target"
        if exit_price is not None:
            exit_time = bar.timestamp.isoformat()
            break
    if exit_price is None:
        last = future[min(len(future), entry_index + signal.expires_after_bars) - 1]
        exit_price, exit_time, status = last.close, last.timestamp.isoformat(), "time_exit"
    gross = (exit_price - signal.entry_context) if signal.direction == "BUY" else (signal.entry_context - exit_price)
    costs = max(0.0, spread) + max(0.0, slippage) * 2 + max(0.0, commission)
    return BacktestTrade(signal.direction, signal.setup_time.isoformat(), entry_bar.timestamp.isoformat(), exit_time, signal.entry_context, signal.stop, signal.target, exit_price, (gross - costs) / risk, status)


def run_backtest(m15: list[Candle], h1: list[Candle], symbol: str, *, spread: float = 0, slippage: float = 0, commission: float = 0) -> dict[str, object]:
    if not m15 or not h1:
        raise ValueError("both M15 and H1 datasets must contain candles")
    trades: list[BacktestTrade] = []
    seen: set[tuple[str, str, float]] = set()
    m15_index = {bar.timestamp: index for index, bar in enumerate(m15)}
    for current in range(99, len(m15) - 1):
        signal_time = m15[current].timestamp
        closed_h1 = [bar for bar in h1 if bar.timestamp <= signal_time]
        result = evaluate_closed_bars(symbol, m15[:current + 1], closed_h1)
        signal = result.signal
        if signal is None:
            continue
        key = (signal.direction, signal.setup_time.isoformat(), signal.entry_context)
        if key in seen:
            continue
        seen.add(key)
        setup_index = m15_index.get(signal.setup_time)
        if setup_index is None:
            continue
        expiry_index = min(len(m15), setup_index + signal.expires_after_bars + 1)
        trades.append(_simulate(signal, m15[current + 1:expiry_index], spread, slippage, commission))
    return {"strategy_version": "ict-baseline-v1", "symbol": symbol, "dataset": {"m15_bars": len(m15), "h1_bars": len(h1), "start": min(m15[0].timestamp, h1[0].timestamp).isoformat(), "end": m15[-1].timestamp.isoformat()}, "costs_price_units": {"spread_round_trip": spread, "slippage_per_side": slippage, "commission_round_trip": commission}, "trades": [asdict(trade) for trade in trades], "summary": _summary(trades)}


def _summary(trades: list[BacktestTrade]) -> dict[str, float | int]:
    values = [trade.result_r for trade in trades if trade.entry_time is not None]
    equity, peak, drawdown = 0.0, 0.0, 0.0
    for value in values:
        equity += value
        peak = max(peak, equity)
        drawdown = max(drawdown, peak - equity)
    return {"signals": len(trades), "filled": len(values), "net_r": round(sum(values), 4), "mean_r": round(sum(values) / len(values), 4) if values else 0.0, "max_drawdown_r": round(drawdown, 4)}


def _timeframe_reason(bars: list[Candle], timeframe: str) -> str | None:
    expected = {"M1": 1, "M5": 5, "M15": 15, "H1": 60, "H4": 240, "D1": 1440}.get(timeframe)
    if expected is None:
        return f"Unsupported timeframe {timeframe}"
    if len(bars) < 2:
        return "At least two candle timestamps are required to confirm timeframe"
    intervals = Counter(round((right.timestamp - left.timestamp).total_seconds() / 60) for left, right in zip(bars, bars[1:]))
    if intervals.most_common(1)[0][0] != expected:
        return f"Imported candles are incompatible with {timeframe}; most common interval is {intervals.most_common(1)[0][0]} minutes"
    return None


def _underlying_exit(bars: list[Candle], entry_index: int, direction: str, stop: float, target: float, cutoff, max_hold_bars: int | None = None, session_close: datetime | None = None) -> tuple[int, float, str]:
    last_eligible = entry_index
    end = len(bars) if max_hold_bars is None else min(len(bars), entry_index + max_hold_bars)
    for index in range(entry_index, end):
        bar = bars[index]
        if cutoff is not None and bar.timestamp >= cutoff:
            return last_eligible, bars[last_eligible].close, "expiry_cutoff"
        if session_close is not None and bar.timestamp >= session_close:
            return last_eligible, bars[last_eligible].close, "session_exit_unverified"
        if session_close is not None and bar.timestamp >= session_close - timedelta(minutes=5):
            return index, bar.close, "session_time_exit"
        last_eligible = index
        stop_hit = bar.low <= stop if direction == "BUY" else bar.high >= stop
        target_hit = bar.high >= target if direction == "BUY" else bar.low <= target
        if stop_hit:
            return index, stop, "both_touched_stop_assumed" if target_hit else "stop"
        if target_hit:
            return index, target, "target"
    return last_eligible, bars[last_eligible].close, "time_exit" if end < len(bars) else "end_of_data"


def run_research_backtest(bars: list[Candle], symbol: str, timeframe: str, *, strategy_id: str = "hold", settings: dict | None = None, higher_bars: list[Candle] | None = None, options_chain: list[OptionQuote] | None = None, option_settings: OptionSettings | None = None, spread: float = 0, slippage: float = 0, commission: float = 0, starting_equity: float = 10000, session_closes: dict[str, datetime] | None = None, events: list[datetime] | None = None, observed_spreads: dict[str, float] | None = None, maximum_underlying_spread: float | None = None) -> dict[str, object]:
    """One strategy and one simulated position at a time; every decision uses past closes."""
    report: dict[str, object] = {"strategy_id": strategy_id, "strategy_version": REGISTRY[strategy_id].version if strategy_id in REGISTRY else None, "symbol": symbol, "timeframe": timeframe, "settings": settings or {}, "mode": "SIMULATED", "broker_action": "NONE", "trades": [], "decisions": [], "summary": {}}
    decisions: list[dict] = report["decisions"]  # type: ignore[assignment]
    trades: list[dict] = report["trades"]  # type: ignore[assignment]
    if strategy_id == "hold":
        decisions.append({"decision": "HOLD", "reason": "HOLD is the default strategy; select one setup to run"})
        return report
    if strategy_id not in REGISTRY:
        decisions.append({"decision": "HOLD", "reason": f"Unknown strategy: {strategy_id}"})
        return report
    definition = REGISTRY[strategy_id]
    if options_chain is None:
        decisions.append({"decision": "HOLD", "reason": "Missing timestamped options bid/ask quotes; listed-options simulation requires an options-chain CSV"})
        return report
    if strategy_id == "end_of_day_breakout_v1" and not session_closes:
        decisions.append({"decision": "HOLD", "reason": "Missing session schedule with offset-aware session closes"})
        return report
    if strategy_id == "news_breakout_v1" and not events:
        decisions.append({"decision": "HOLD", "reason": "Missing timestamped high-impact event data"})
        return report
    if strategy_id == "news_breakout_v1" and (observed_spreads is None or maximum_underlying_spread is None):
        decisions.append({"decision": "HOLD", "reason": "Missing timestamped observed underlying spreads or configured spread cap"})
        return report
    if strategy_id == "news_breakout_v1" and (not isfinite(maximum_underlying_spread) or maximum_underlying_spread < 0 or any(not isfinite(value) or value < 0 for value in observed_spreads.values())):
        decisions.append({"decision": "HOLD", "reason": "Invalid observed spread or spread cap"})
        return report
    try:
        validated_settings = settings_for(strategy_id, settings)
        if option_settings:
            option_settings.validate()
    except ValueError as error:
        decisions.append({"decision": "HOLD", "reason": str(error)})
        return report
    report["settings"] = validated_settings
    if timeframe not in definition.timeframes:
        decisions.append({"decision": "HOLD", "reason": f"{definition.name} requires {' or '.join(definition.timeframes)}; received {timeframe}"})
        return report
    minimum = required_bars(strategy_id, validated_settings)
    if len(bars) < minimum + 1:
        decisions.append({"decision": "HOLD", "reason": f"{definition.name} requires at least {minimum + 1} closed {timeframe} candles including a subsequent fill candle"})
        return report
    if (reason := validate_bars(bars)):
        decisions.append({"decision": "HOLD", "reason": reason})
        return report
    if (reason := _timeframe_reason(bars, timeframe)):
        decisions.append({"decision": "HOLD", "reason": reason})
        return report
    if strategy_id == "ict_baseline_v1":
        if not higher_bars:
            decisions.append({"decision": "HOLD", "reason": "ICT baseline requires closed H1 candles"})
            return report
        if (reason := _timeframe_reason(higher_bars, "H1")):
            decisions.append({"decision": "HOLD", "reason": reason})
            return report
    if option_settings is None:
        decisions.append({"decision": "HOLD", "reason": "Options-chain import requires options settings"})
        return report
    if any(value < 0 for value in (spread, slippage, commission)) or starting_equity <= 0:
        decisions.append({"decision": "HOLD", "reason": "Costs and starting equity must be valid nonnegative values"})
        return report
    equity = starting_equity
    day_start_equity = equity
    peak_equity = equity
    current_day = None
    index = minimum - 1
    while index < len(bars) - 1:
        if bars[index].timestamp.date() != current_day:
            current_day = bars[index].timestamp.date()
            day_start_equity = equity
        closed = bars[:index + 1]
        higher = [bar for bar in (higher_bars or []) if bar.timestamp <= bars[index].timestamp] if strategy_id == "ict_baseline_v1" else None
        evaluated = evaluate_strategy(strategy_id, symbol, closed, timeframe, settings=validated_settings, higher_bars=higher, session_close=(session_closes or {}).get(bars[index].timestamp.date().isoformat()), events=events, spread=(observed_spreads or {}).get(bars[index].timestamp.isoformat()), spread_cap=maximum_underlying_spread)
        signal = evaluated.signal
        if signal is None:
            if index == len(bars) - 2 or "waiting" in evaluated.reason.lower() or "expired" in evaluated.reason.lower() or "invalidated" in evaluated.reason.lower():
                decisions.append({"time": bars[index].timestamp.isoformat(), "decision": "HOLD", "reason": evaluated.reason})
            index += 1
            continue
        entry_index = index + 1
        entry_bar = bars[entry_index]
        if strategy_id == "end_of_day_breakout_v1":
            close = (session_closes or {}).get(bars[index].timestamp.date().isoformat())
            remaining = (close - entry_bar.timestamp).total_seconds() / 60 if close else -1
            if not 15 <= remaining <= 60:
                trades.append({"strategy_id": strategy_id, "signal_time": bars[index].timestamp.isoformat(), "status": "skipped", "reason": "Simulated fill is outside the 15–60 minute session-close entry window"})
                index += 1
                continue
        entry = entry_bar.open + spread / 2 + slippage if signal.direction == "BUY" else entry_bar.open - spread / 2 - slippage
        stop = signal.stop
        risk = entry - stop if signal.direction == "BUY" else stop - entry
        reward = 1.5 if strategy_id == "scalping_preset_v1" else validated_settings.get("reward_risk", 2)
        target = signal.target if strategy_id in {"fibonacci_pullback_v1", "range_trading_v1", "mean_reversion_v1"} else entry + reward * risk if signal.direction == "BUY" else entry - reward * risk
        record = {"strategy_id": strategy_id, "strategy_version": definition.version, "settings": validated_settings, "underlying_symbol": symbol, "underlying_signal": signal.direction, "signal_time": bars[index].timestamp.isoformat(), "signal_evidence": signal.rationale, "entry_time": None, "underlying_entry": entry, "stop": stop, "target": target, "quantity": 1, "costs": {"underlying_spread": spread, "underlying_slippage_per_side": slippage, "underlying_commission": commission}, "decision_reason": evaluated.reason}
        wrong_target = target <= entry if signal.direction == "BUY" else target >= entry
        if risk <= 0 or wrong_target:
            record.update(status="skipped", reason="Simulated fill puts stop or target on the wrong side of entry")
            trades.append(record)
            index += 1
            continue
        selected = None
        if options_chain is not None:
            assert option_settings is not None
            selected, reason = select_contract(options_chain, bars[index].timestamp, symbol, signal.direction, bars[index].close, option_settings)
            if selected is None:
                record.update(status="skipped", reason=reason)
                trades.append(record)
                index += 1
                continue
            if entry_bar.timestamp >= expiry_cutoff(selected, option_settings):
                record.update(status="skipped", contract_id=selected.contract_id, reason="Next underlying fill is at or past the expiry exit cutoff")
                trades.append(record)
                index += 1
                continue
            entry_quote = next_contract_quote(options_chain, selected, bars[index].timestamp, option_settings)
            if entry_quote is None or entry_quote.timestamp > entry_bar.timestamp:
                record.update(status="skipped", contract_id=selected.contract_id, reason="Next ask quote is missing, stale, or past expiry cutoff")
                trades.append(record)
                index += 1
                continue
            premium = entry_quote.ask + option_settings.slippage_per_side
            fees = option_settings.fee_per_contract_side * option_settings.quantity * 2
            entries_today = sum(trade.get("status") in {"closed", "unpriced"} and str(trade.get("entry_time", "")).startswith(entry_bar.timestamp.date().isoformat()) for trade in trades)
            account = AccountRisk("SIMULATED", "USD", Decimal(str(equity)), Decimal(str(day_start_equity)), Decimal(str(peak_equity)), Decimal("0"), Decimal("0"), 0, entries_today, Decimal("0"))
            decision = evaluate_simulated_premium_risk(Decimal(str(premium * selected.multiplier)), Decimal(str(fees)), option_settings.quantity, account, RiskLimits(entries_enabled=False), Decimal(str(option_settings.maximum_premium_risk)))
            if not decision.allowed:
                record.update(status="skipped", contract_id=selected.contract_id, reason="; ".join(decision.reasons))
                trades.append(record)
                index += 1
                continue
            record.update(contract_id=selected.contract_id, call_put=selected.kind, strike=selected.strike, expiry=selected.expiry.isoformat(), contract_multiplier=selected.multiplier, quantity=option_settings.quantity, entry_time=entry_quote.timestamp.isoformat(), entry_premium=premium, entry_quote_time=entry_quote.timestamp.isoformat(), costs={"fee_per_contract_side": option_settings.fee_per_contract_side, "slippage_per_side": option_settings.slippage_per_side, "total_fees": fees, "bid_ask_spread_at_entry": entry_quote.ask - entry_quote.bid})
        cutoff = expiry_cutoff(selected, option_settings) if selected is not None and option_settings is not None else None
        max_hold = 5 if strategy_id == "scalping_preset_v1" else 30 if strategy_id == "news_breakout_v1" else None
        exit_index, underlying_exit, reason = _underlying_exit(bars, entry_index, signal.direction, stop, target, cutoff, max_hold, (session_closes or {}).get(bars[index].timestamp.date().isoformat()) if strategy_id == "end_of_day_breakout_v1" else None)
        record.update(underlying_exit=underlying_exit, exit_time=bars[exit_index].timestamp.isoformat(), reason=reason)
        if reason == "session_exit_unverified":
            record.update(status="unpriced", net_pnl=None, reason="No usable price exists between the timed exit cutoff and session close")
            trades.append(record)
            index = max(index + 1, exit_index + 1)
            continue
        if selected is not None and option_settings is not None:
            exit_quote = next_contract_quote(options_chain or [], selected, bars[exit_index].timestamp, option_settings)
            if exit_quote is None:
                record.update(status="unpriced", exit_premium=None, net_pnl=None, reason=f"{reason}; next bid quote missing or stale")
            else:
                exit_premium = max(0, exit_quote.bid - option_settings.slippage_per_side)
                net = round((exit_premium - record["entry_premium"]) * selected.multiplier * option_settings.quantity - record["costs"]["total_fees"], 2)
                record.update(status="closed", exit_premium=exit_premium, exit_quote_time=exit_quote.timestamp.isoformat(), net_pnl=net)
                equity += net
                peak_equity = max(peak_equity, equity)
        else:
            exit_fill = underlying_exit - spread / 2 - slippage if signal.direction == "BUY" else underlying_exit + spread / 2 + slippage
            gross = (exit_fill - entry) if signal.direction == "BUY" else (entry - exit_fill)
            net = gross - commission
            record.update(status="closed", exit_price=exit_fill, gross_pnl=gross, net_pnl=net)
            equity += net
            peak_equity = max(peak_equity, equity)
        trades.append(record)
        index = max(index + 1, exit_index + 1)
    for trade in trades:
        if trade["status"] == "skipped":
            decisions.append({"time": trade["signal_time"], "decision": "HOLD", "reason": trade["reason"]})
    closed_trades = [trade for trade in trades if trade["status"] == "closed"]
    eligible_sessions = len({bar.timestamp.date().isoformat() for bar in bars[minimum - 1:-1]})
    report["summary"] = {"signal_frequency": f"{len(trades)} signals across {eligible_sessions} eligible sessions", "signals": len(trades), "eligible_sessions": eligible_sessions, "simulated_options_trades": len([trade for trade in trades if trade["status"] in {"closed", "unpriced"}]), "closed": len(closed_trades), "skipped": len([trade for trade in trades if trade["status"] == "skipped"]), "unpriced": len([trade for trade in trades if trade["status"] == "unpriced"]), "win_rate": sum(trade["net_pnl"] > 0 for trade in closed_trades) / len(closed_trades) if closed_trades else None, "win_rate_sample_size": len(closed_trades), "net_pnl": sum(trade["net_pnl"] for trade in closed_trades), "ending_equity": equity}
    report["chart_interval"] = timeframe
    report["expected_holding_period"] = definition.holding_period
    report["option_days_to_expiry"] = {"minimum": option_settings.minimum_dte, "maximum": option_settings.maximum_dte} if option_settings else None
    if not trades and not decisions:
        decisions.append({"decision": "HOLD", "reason": "No confirmed setup in imported closed candles"})
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Research-only, closed-bar TradeRelayCity backtest")
    parser.add_argument("--candles", type=Path, help="closed underlying OHLC CSV for the selected timeframe")
    parser.add_argument("--m15", type=Path, help="legacy M15 input for the ICT baseline")
    parser.add_argument("--h1", type=Path, help="closed H1 context for the ICT baseline")
    parser.add_argument("--symbol", required=True)
    parser.add_argument("--strategy", default="hold", choices=["hold", *REGISTRY])
    parser.add_argument("--timeframe", default="M15", choices=["M1", "M5", "M15", "H1", "H4", "D1"])
    parser.add_argument("--session-schedule", type=Path, help="CSV with date and offset-aware close timestamp")
    parser.add_argument("--events", type=Path, help="CSV with offset-aware high-impact event timestamp")
    parser.add_argument("--observed-spreads", type=Path, help="CSV with candle timestamp and observed underlying spread")
    parser.add_argument("--maximum-underlying-spread", type=float, help="Required for News Breakout")
    parser.add_argument("--settings", default="{}", help="JSON object of strategy parameter overrides")
    parser.add_argument("--options-chain", type=Path, help="historical options-chain CSV")
    parser.add_argument("--minimum-dte", type=int, default=7)
    parser.add_argument("--maximum-dte", type=int, default=45)
    parser.add_argument("--strike-selection", choices=["ATM", "OTM", "ITM"], default="ATM")
    parser.add_argument("--maximum-option-spread", type=float, default=1)
    parser.add_argument("--maximum-premium-risk", type=float, default=50)
    parser.add_argument("--quantity", type=int, default=1)
    parser.add_argument("--fee-per-contract-side", type=float, default=0)
    parser.add_argument("--option-slippage-per-side", type=float, default=0)
    parser.add_argument("--maximum-quote-age-seconds", type=int, default=3600)
    parser.add_argument("--exit-cutoff-days", type=int, default=1)
    parser.add_argument("--starting-equity", type=float, default=10000)
    parser.add_argument("--spread", type=float, default=0, help="round-trip price units")
    parser.add_argument("--slippage", type=float, default=0, help="price units per side")
    parser.add_argument("--commission", type=float, default=0, help="round-trip price units")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    selected_path = args.candles or args.m15
    if args.strategy != "hold" and selected_path is None:
        parser.error("--candles (or --m15 for ICT) is required for a selected strategy")
    try:
        settings = json.loads(args.settings)
    except json.JSONDecodeError as error:
        parser.error(f"--settings must be a JSON object: {error}")
    if not isinstance(settings, dict):
        parser.error("--settings must be a JSON object")
    option_settings = OptionSettings(args.minimum_dte, args.maximum_dte, args.strike_selection, args.maximum_option_spread, args.maximum_premium_risk, args.quantity, args.fee_per_contract_side, args.option_slippage_per_side, args.maximum_quote_age_seconds, args.exit_cutoff_days) if args.options_chain else None
    schedule = {}
    if args.session_schedule:
        with args.session_schedule.open(newline="", encoding="utf-8-sig") as stream:
            schedule = {row["date"]: _timestamp(row["close"]) for row in csv.DictReader(stream)}
    events = None
    if args.events:
        with args.events.open(newline="", encoding="utf-8-sig") as stream:
            events = [_timestamp(row["timestamp"]) for row in csv.DictReader(stream)]
    observed_spreads = None
    if args.observed_spreads:
        with args.observed_spreads.open(newline="", encoding="utf-8-sig") as stream:
            observed_spreads = {_timestamp(row["timestamp"]).isoformat(): float(row["spread"]) for row in csv.DictReader(stream)}
    report = run_research_backtest(read_candles(selected_path) if selected_path else [], args.symbol, args.timeframe, strategy_id=args.strategy, settings=settings, higher_bars=read_candles(args.h1) if args.h1 else None, options_chain=read_options_chain(args.options_chain) if args.options_chain else None, option_settings=option_settings, spread=args.spread, slippage=args.slippage, commission=args.commission, starting_equity=args.starting_equity, session_closes=schedule, events=events, observed_spreads=observed_spreads, maximum_underlying_spread=args.maximum_underlying_spread)
    text = json.dumps(report, indent=2)
    if args.output:
        args.output.write_text(text + "\n", encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
