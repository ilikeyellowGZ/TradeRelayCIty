"""Deterministic closed-bar research and historical option tests."""
from __future__ import annotations

import unittest
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

from traderelaycity_connector.backtest import run_research_backtest
from traderelaycity_connector.options import OptionQuote, OptionSettings, select_contract
from traderelaycity_connector.research_strategies import REGISTRY, evaluate_strategy
from traderelaycity_connector.strategy import Candle


START = datetime(2026, 1, 1, tzinfo=timezone.utc)


def candles(prices: list[tuple[float, float, float, float]], minutes: int) -> list[Candle]:
    return [Candle(START + timedelta(minutes=minutes * index), *values) for index, values in enumerate(prices)]


def mirror(bars: list[Candle], center: float = 200) -> list[Candle]:
    return [Candle(bar.timestamp, center - bar.open, center - bar.low, center - bar.high, center - bar.close) for bar in bars]


def pullback() -> list[Candle]:
    prices = [(100 + i * .05, 100.4 + i * .05, 99.6 + i * .05, 100 + i * .05) for i in range(60)]
    prior = prices[-1][3]
    # 50 EMA lags the rising series by about 1.1 points.
    ema = prior - 1.1
    prices.append((ema + .15, ema + .30, ema - .16, ema + .25))
    return candles(prices, 15)


def breakout() -> list[Candle]:
    prices = [(100, 100.35, 99.65, 100) for _ in range(104)]
    for pivot in (20, 40, 60):
        prices[pivot] = (100, 101, 99.65, 100)
    prices.append((100, 102, 99.9, 101.8))
    prices.append((101.3, 101.4, 100.8, 100.9))
    prices.append((100.85, 101.5, 100.8, 101.45))
    return candles(prices, 60)


def divergence() -> list[Candle]:
    prices = []
    for index in range(42):
        close = 100 + (index % 4 - 2) * .12 + index * .015
        prices.append((close - .04, close + .35, close - .35, close))
    prices[20] = (100.0, 100.4, 98.0, 100.15)
    prices[30] = (100.3, 100.7, 97.0, 100.5)
    prices[33] = (100.5, 101.2, 100.2, 101.0)
    return candles(prices, 1440)


class ResearchStrategyTests(unittest.TestCase):
    def test_registry_and_default_hold(self):
        self.assertTrue({"ict_baseline_v1", "ema50_pullback_v1", "breakout_retest_v1", "daily_rsi_divergence_v1"} <= REGISTRY.keys())
        self.assertEqual(run_research_backtest([], "XYZ", "M15")["decisions"][0]["decision"], "HOLD")

    def test_pullback_long_short_and_hold(self):
        for bars, expected in ((pullback(), "BUY"), (mirror(pullback()), "SELL")):
            self.assertEqual(evaluate_strategy("ema50_pullback_v1", "XYZ", bars, "M15").signal.direction, expected)
            self.assertIsNone(evaluate_strategy("ema50_pullback_v1", "XYZ", bars[:-1], "M15").signal)
        self.assertIn("requires", evaluate_strategy("ema50_pullback_v1", "XYZ", pullback(), "H4").reason)

    def test_breakout_retest_long_short_wait_and_expiry(self):
        for bars, expected in ((breakout(), "BUY"), (mirror(breakout()), "SELL")):
            waiting = evaluate_strategy("breakout_retest_v1", "XYZ", bars[:-2], "H1")
            self.assertIsNone(waiting.signal)
            self.assertIn("waiting", waiting.reason)
            self.assertEqual(evaluate_strategy("breakout_retest_v1", "XYZ", bars, "H1").signal.direction, expected)
            level = 101 if expected == "BUY" else 99
            expired = bars[:-1] + [replace(bars[-2], timestamp=bars[-2].timestamp + timedelta(hours=i), open=level, high=level + .1, low=level - .1, close=level) for i in range(1, 12)]
            outcome = evaluate_strategy("breakout_retest_v1", "XYZ", expired, "H1")
            self.assertIsNone(outcome.signal)
            self.assertIn("expired", outcome.reason.lower())
        h4 = [replace(bar, timestamp=START + timedelta(hours=4 * index)) for index, bar in enumerate(breakout())]
        self.assertEqual(evaluate_strategy("breakout_retest_v1", "XYZ", h4, "H4").signal.direction, "BUY")

    def test_divergence_long_short_confirmation_and_hold(self):
        for bars, expected in ((divergence(), "BUY"), (mirror(divergence()), "SELL")):
            self.assertIsNone(evaluate_strategy("daily_rsi_divergence_v1", "XYZ", bars[:32], "D1").signal)
            self.assertEqual(evaluate_strategy("daily_rsi_divergence_v1", "XYZ", bars[:34], "D1").signal.direction, expected)
            self.assertIsNone(evaluate_strategy("daily_rsi_divergence_v1", "XYZ", bars[:35], "D1").signal)


class OptionsTests(unittest.TestCase):
    def test_call_put_mapping_and_no_future_selection(self):
        at = START + timedelta(days=10)
        settings = OptionSettings(maximum_premium_risk=500)
        call = OptionQuote(at - timedelta(minutes=1), "XYZ", "CALL-1", "CALL", 100, date(2026, 2, 1), 1, 1.1, 100)
        put = replace(call, contract_id="PUT-1", kind="PUT")
        future = replace(call, contract_id="FUTURE", strike=100.01, timestamp=at + timedelta(seconds=1))
        self.assertEqual(select_contract([call, put, future], at, "XYZ", "BUY", 100, settings)[0].contract_id, "CALL-1")
        self.assertEqual(select_contract([call, put, future], at, "XYZ", "SELL", 100, settings)[0].contract_id, "PUT-1")
        self.assertIn("stale", select_contract([replace(call, timestamp=at - timedelta(hours=2))], at, "XYZ", "BUY", 100, settings)[1])
        cutoff = OptionQuote(at, "XYZ", "CUTOFF", "CALL", 100, date(2026, 1, 12), 1, 1.1, 100)
        self.assertIn("cutoff", select_contract([cutoff], at, "XYZ", "BUY", 100, replace(settings, minimum_dte=0, exit_cutoff_days=2))[1])

    def test_multiplier_and_unpriced_exit(self):
        bars = pullback() + [Candle(pullback()[-1].timestamp + timedelta(minutes=15), 102, 103, 100, 102)]
        signal_time = bars[-2].timestamp
        option = OptionQuote(signal_time, "XYZ", "C1", "CALL", 102, date(2026, 2, 1), 1, 1.2, 100)
        entry = replace(option, timestamp=signal_time + timedelta(minutes=1), bid=1.1, ask=1.3)
        exit_quote = replace(option, timestamp=bars[-1].timestamp + timedelta(minutes=1), bid=1.7, ask=1.9)
        settings = OptionSettings(maximum_premium_risk=500, fee_per_contract_side=1)
        report = run_research_backtest(bars, "XYZ", "M15", strategy_id="ema50_pullback_v1", options_chain=[option, entry, exit_quote], option_settings=settings, starting_equity=100000)
        self.assertAlmostEqual(report["trades"][0]["net_pnl"], 38)
        unpriced = run_research_backtest(bars, "XYZ", "M15", strategy_id="ema50_pullback_v1", options_chain=[option, entry], option_settings=settings, starting_equity=100000)
        self.assertEqual(unpriced["trades"][0]["status"], "unpriced")

    def test_three_strategies_reach_options_backtester_long_and_short(self):
        cases = (("ema50_pullback_v1", pullback(), "M15", 15),
                 ("breakout_retest_v1", breakout(), "H1", 60),
                 ("daily_rsi_divergence_v1", divergence()[:34], "D1", 1440))
        for strategy_id, original, timeframe, minutes in cases:
            for bars, direction, kind in ((original, "BUY", "CALL"), (mirror(original), "SELL", "PUT")):
                with self.subTest(strategy_id=strategy_id, direction=direction):
                    last = bars[-1]
                    next_bar = Candle(last.timestamp + timedelta(minutes=minutes), last.close, last.close + 1, last.close - 1, last.close)
                    base = OptionQuote(last.timestamp - timedelta(minutes=1), "XYZ", f"{kind}-1", kind, last.close, date(2026, 3, 1), 1, 1.2, 100)
                    quotes = [base, replace(base, timestamp=last.timestamp + timedelta(minutes=1), bid=1.1, ask=1.3), replace(base, timestamp=next_bar.timestamp + timedelta(minutes=1), bid=1.7, ask=1.9)]
                    result = run_research_backtest(bars + [next_bar], "XYZ", timeframe, strategy_id=strategy_id, options_chain=quotes, option_settings=OptionSettings(minimum_dte=0, maximum_dte=90, maximum_premium_risk=500, quantity=2), starting_equity=100000)
                    trade = result["trades"][0]
                    self.assertEqual(trade["underlying_signal"], direction)
                    self.assertEqual(trade["call_put"], kind)
                    self.assertEqual(trade["contract_id"], f"{kind}-1")
                    self.assertEqual(trade["status"], "closed")
                    self.assertAlmostEqual(trade["net_pnl"], 80)

    def test_incompatible_timeframe_and_insufficient_history_hold(self):
        base = OptionQuote(START, "XYZ", "C1", "CALL", 100, date(2026, 3, 1), 1, 1.2, 100)
        settings = OptionSettings(maximum_premium_risk=500)
        wrong = run_research_backtest(pullback(), "XYZ", "H1", strategy_id="ema50_pullback_v1", options_chain=[base], option_settings=settings)
        short = run_research_backtest(pullback()[:20], "XYZ", "M15", strategy_id="ema50_pullback_v1", options_chain=[base], option_settings=settings)
        self.assertIn("requires M15", wrong["decisions"][0]["reason"])
        self.assertIn("at least", short["decisions"][0]["reason"])

    def test_next_fill_past_expiry_cutoff_is_skipped(self):
        bars = divergence()[:35]
        signal_time = bars[33].timestamp
        quote = OptionQuote(signal_time - timedelta(minutes=1), "XYZ", "NEAR", "CALL", bars[33].close, date(2026, 2, 4), 1, 1.2, 100)
        report = run_research_backtest(bars, "XYZ", "D1", strategy_id="daily_rsi_divergence_v1", options_chain=[quote, replace(quote, timestamp=signal_time + timedelta(minutes=1))], option_settings=OptionSettings(minimum_dte=0, maximum_dte=45, exit_cutoff_days=1, maximum_premium_risk=500), starting_equity=100000)
        self.assertEqual(report["trades"][0]["status"], "skipped")
        self.assertIn("expiry exit cutoff", report["trades"][0]["reason"])


if __name__ == "__main__":
    unittest.main()
