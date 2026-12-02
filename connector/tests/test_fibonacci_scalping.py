"""No-look-ahead and quote-gate checks for the two selectable setups."""
from __future__ import annotations

import unittest
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

from traderelaycity_connector.backtest import run_research_backtest
from traderelaycity_connector.options import OptionQuote, OptionSettings
from traderelaycity_connector.research_strategies import evaluate_strategy
from traderelaycity_connector.strategy import Candle


START = datetime(2026, 1, 1, tzinfo=timezone.utc)


def fib_bars(minutes=60):
    values = [(100, 100.5, 99.5, 100) for _ in range(30)]
    for index, price in ((5, 97), (12, 98), (20, 99)):
        values[index] = (100, 100.5, price, 100)
    for index, price in ((8, 103), (16, 105), (24, 107)):
        values[index] = (100, price, 99.5, 100)
    values[27] = (104.5, 105, 104, 104.5)
    values[28] = (104.5, 105, 104, 104.5)
    values[29] = (102.8, 104.5, 102.5, 103.5)
    return [Candle(START + timedelta(minutes=index * minutes), *row) for index, row in enumerate(values)]


def scalp_bars(minutes=5):
    values = [(100, 100.4, 99.6, 100) for _ in range(24)]
    values.append((100.2, 101.2, 100.1, 101.0))
    values.extend([(101.0, 101.1, 100.9, 101.0) for _ in range(7)])
    return [Candle(START + timedelta(minutes=index * minutes), *row) for index, row in enumerate(values)]


class FibonacciScalpingTests(unittest.TestCase):
    def test_new_secondary_intervals_reach_simulated_option_trades(self):
        for strategy_id, interval, input_bars, minutes in (
            ("fibonacci_pullback_v1", "H4", fib_bars(240), 240),
            ("scalping_preset_v1", "M1", scalp_bars(1)[:25], 1),
        ):
            with self.subTest(strategy=strategy_id):
                signal = input_bars[-1]
                future = [Candle(signal.timestamp + timedelta(minutes=minutes * index), signal.close, signal.close + .1, signal.close - .1, signal.close) for index in range(1, 7)]
                base = OptionQuote(signal.timestamp, "XYZ", "C1", "CALL", signal.close, date(2026, 2, 1), 1, 1.2, 100)
                exit_at = future[4].timestamp if strategy_id == "scalping_preset_v1" else future[-1].timestamp
                quotes = [base, replace(base, timestamp=signal.timestamp + timedelta(seconds=20), bid=1.1, ask=1.3), replace(base, timestamp=exit_at + timedelta(seconds=20), bid=1.7, ask=1.9)]
                report = run_research_backtest(input_bars + future, "XYZ", interval, strategy_id=strategy_id, options_chain=quotes, option_settings=OptionSettings(maximum_premium_risk=500, maximum_quote_age_seconds=600), starting_equity=100000)
                self.assertEqual(report["trades"][0]["status"], "closed")
                self.assertEqual(report["trades"][0]["call_put"], "CALL")

    def test_ema_pullback_rejects_h1_interval(self):
        rows = [(100 + index * .05, 100.4 + index * .05, 99.6 + index * .05, 100 + index * .05) for index in range(60)]
        reference = rows[-1][3] - 1.1
        rows.append((reference + .15, reference + .30, reference - .16, reference + .25))
        bars = [Candle(START + timedelta(hours=index), *row) for index, row in enumerate(rows)]
        following = Candle(bars[-1].timestamp + timedelta(hours=1), bars[-1].close, bars[-1].close + 1, bars[-1].close - 1, bars[-1].close)
        option = OptionQuote(bars[-1].timestamp - timedelta(minutes=1), "XYZ", "C1", "CALL", bars[-1].close, date(2026, 2, 1), 1, 1.2, 100)
        quotes = [option, replace(option, timestamp=bars[-1].timestamp + timedelta(minutes=1), bid=1.1, ask=1.3), replace(option, timestamp=following.timestamp + timedelta(minutes=1), bid=1.7, ask=1.9)]
        report = run_research_backtest(bars + [following], "XYZ", "H1", strategy_id="ema50_pullback_v1", options_chain=quotes, option_settings=OptionSettings(maximum_premium_risk=500), starting_equity=100000)
        self.assertEqual(report["trades"], [])
        self.assertIn("requires M15", report["decisions"][0]["reason"])

    def test_fibonacci_confirmation_no_lookahead_and_one_signal_per_impulse(self):
        for interval, minutes in (("H1", 60), ("H4", 240)):
            bars = fib_bars(minutes)
            self.assertIsNone(evaluate_strategy("fibonacci_pullback_v1", "XYZ", bars[:-1], interval).signal)
            late_pivot = list(bars)
            late_pivot[24] = replace(late_pivot[24], high=100.5)
            late_pivot[27] = replace(late_pivot[27], high=107)
            self.assertIsNone(evaluate_strategy("fibonacci_pullback_v1", "XYZ", late_pivot, interval).signal)
            result = evaluate_strategy("fibonacci_pullback_v1", "XYZ", bars, interval)
            self.assertEqual(result.signal.direction, "BUY")
            self.assertAlmostEqual(result.signal.target, 107)
            self.assertLess(result.signal.stop, 99)
            mirrored = [Candle(bar.timestamp, 200 - bar.open, 200 - bar.low, 200 - bar.high, 200 - bar.close) for bar in bars]
            self.assertEqual(evaluate_strategy("fibonacci_pullback_v1", "XYZ", mirrored, interval).signal.direction, "SELL")
            repeated = bars + [replace(bars[-1], timestamp=bars[-1].timestamp + timedelta(minutes=minutes))]
            self.assertIsNone(evaluate_strategy("fibonacci_pullback_v1", "XYZ", repeated, interval).signal)

    def test_fibonacci_cancels_origin_break_and_rejects_passed_target(self):
        bars = fib_bars()
        broken = bars[:27] + [replace(bars[27], low=98)] + bars[28:]
        self.assertIn("invalidated", evaluate_strategy("fibonacci_pullback_v1", "XYZ", broken, "H1").reason)
        passed = bars[:-1] + [replace(bars[-1], high=108, close=107.5)]
        self.assertIn("target", evaluate_strategy("fibonacci_pullback_v1", "XYZ", passed, "H1").reason)
        waiting = bars[:29] + [Candle(bars[28].timestamp + timedelta(hours=index), 104.5, 105, 104, 104.5) for index in range(1, 13)]
        self.assertIn("expired", evaluate_strategy("fibonacci_pullback_v1", "XYZ", waiting, "H1").reason)

    def test_scalping_is_breakout_preset_on_m5_and_m1(self):
        for interval, minutes in (("M5", 5), ("M1", 1)):
            bars = scalp_bars(minutes)
            signal = evaluate_strategy("scalping_preset_v1", "XYZ", bars[:25], interval).signal
            self.assertEqual(signal.direction, "BUY")
            self.assertAlmostEqual((signal.target - signal.entry_context) / (signal.entry_context - signal.stop), 1.5)
            self.assertIsNone(evaluate_strategy("scalping_preset_v1", "XYZ", bars[:24], interval).signal)
        self.assertIn("requires", evaluate_strategy("scalping_preset_v1", "XYZ", scalp_bars(), "H1").reason)

    def test_stale_options_quotes_hold_and_five_candle_exit(self):
        bars = scalp_bars()
        at = bars[24].timestamp
        quote = OptionQuote(at - timedelta(minutes=30), "XYZ", "C1", "CALL", 101, date(2026, 2, 1), 1, 1.1, 100)
        settings = OptionSettings(maximum_premium_risk=500, maximum_quote_age_seconds=60)
        stale = run_research_backtest(bars, "XYZ", "M5", strategy_id="scalping_preset_v1", options_chain=[quote], option_settings=settings, starting_equity=100000)
        self.assertEqual(stale["trades"][0]["status"], "skipped")
        self.assertIn("stale", stale["trades"][0]["reason"])
        fresh = [replace(quote, timestamp=at), replace(quote, timestamp=at + timedelta(seconds=30), bid=1.1, ask=1.2), replace(quote, timestamp=bars[29].timestamp + timedelta(seconds=30), bid=1.5, ask=1.6)]
        # A next ask that arrives after the configured maximum age cannot fill.
        late = [fresh[0], replace(fresh[1], timestamp=at + timedelta(minutes=2)), fresh[2]]
        short = run_research_backtest(bars, "XYZ", "M5", strategy_id="scalping_preset_v1", options_chain=late, option_settings=settings, starting_equity=100000)
        self.assertIn("stale", short["trades"][0]["reason"])
        longer = replace(settings, maximum_quote_age_seconds=360)
        result = run_research_backtest(bars, "XYZ", "M5", strategy_id="scalping_preset_v1", options_chain=fresh, option_settings=longer, starting_equity=100000)
        self.assertEqual(result["trades"][0]["reason"], "time_exit")
        self.assertEqual(result["summary"]["signal_frequency"], f"1 signals across {result['summary']['eligible_sessions']} eligible sessions")
        self.assertEqual(result["summary"]["win_rate_sample_size"], 1)


if __name__ == "__main__":
    unittest.main()
