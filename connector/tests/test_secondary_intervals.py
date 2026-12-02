"""Every configured secondary chart interval reaches a priced simulated option."""
from __future__ import annotations

import unittest
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

from traderelaycity_connector.backtest import run_research_backtest
from traderelaycity_connector.options import OptionQuote, OptionSettings
from traderelaycity_connector.strategy import Candle


START = datetime(2026, 1, 1, tzinfo=timezone.utc)
MINUTES = {"M1": 1, "M5": 5, "M15": 15, "H1": 60, "H4": 240, "D1": 1440}


def candles(rows, interval):
    return [Candle(START + timedelta(minutes=MINUTES[interval] * index), *row) for index, row in enumerate(rows)]


def flat_breakout(count):
    rows = [(100, 100.4, 99.6, 100) for _ in range(count - 1)]
    rows.append((100.2, 101.2, 100.1, 101))
    return rows


def fixtures():
    crossover = [(100, 100.4, 99.6, 100) for _ in range(54)] + [(100, 101.2, 99.9, 101)]
    range_rows = [(100 - index * .1, 100.4 - index * .1, 99.6 - index * .1, 100 - index * .1) for index in range(34)]
    range_rows.append((96.4, 96.8, 96.3, 96.5))
    mean_rows = [(100, 100.4, 99.6, 100) for _ in range(23)] + [(100, 100.4, 94.8, 95), (95.5, 98.2, 95.4, 98)]
    retest = [(100, 100.35, 99.65, 100) for _ in range(104)]
    for pivot in (20, 40, 60):
        retest[pivot] = (100, 101, 99.65, 100)
    retest.extend([(100, 102, 99.9, 101.8), (101.3, 101.4, 100.8, 100.9), (100.85, 101.5, 100.8, 101.45)])
    return {
        "trend_following_v1": crossover,
        "momentum_v1": crossover,
        "breakout_v1": flat_breakout(25),
        "range_trading_v1": range_rows,
        "mean_reversion_v1": mean_rows,
        "breakout_retest_v1": retest,
    }


class SecondaryIntervalTests(unittest.TestCase):
    def test_configured_secondary_intervals_have_priced_option_path(self):
        intervals = {
            "trend_following_v1": ("H4", "D1"),
            "momentum_v1": ("M15", "H4"),
            "breakout_v1": ("H1",),
            "range_trading_v1": ("H1",),
            "mean_reversion_v1": ("H1",),
            "breakout_retest_v1": ("H4",),
        }
        for strategy_id, supported in intervals.items():
            for interval in supported:
                with self.subTest(strategy=strategy_id, interval=interval):
                    history = candles(fixtures()[strategy_id], interval)
                    signal = history[-1]
                    next_bar = Candle(signal.timestamp + timedelta(minutes=MINUTES[interval]), signal.close, signal.close + .1, signal.close - .1, signal.close)
                    option = OptionQuote(signal.timestamp - timedelta(minutes=1), "XYZ", "C1", "CALL", signal.close, date(2026, 4, 1), 1, 1.2, 100)
                    quotes = [option, replace(option, timestamp=signal.timestamp + timedelta(seconds=20), bid=1.1, ask=1.3), replace(option, timestamp=next_bar.timestamp + timedelta(seconds=20), bid=1.7, ask=1.9)]
                    result = run_research_backtest(history + [next_bar], "XYZ", interval, strategy_id=strategy_id, options_chain=quotes, option_settings=OptionSettings(minimum_dte=0, maximum_dte=120, maximum_premium_risk=500), starting_equity=100000)
                    self.assertTrue(result["trades"], result["decisions"])
                    self.assertEqual(result["trades"][0]["status"], "closed", result["trades"][0])
                    self.assertEqual(result["trades"][0]["call_put"], "CALL")


if __name__ == "__main__":
    unittest.main()
