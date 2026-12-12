from __future__ import annotations

import unittest
from decimal import Decimal
from types import SimpleNamespace

from traderelaycity_connector.stop_verification import read_broker_entry_count, verify_position_stop


class FakeMT5:
    ACCOUNT_TRADE_MODE_DEMO = 0
    ACCOUNT_TRADE_MODE_REAL = 2
    POSITION_TYPE_BUY = 0
    POSITION_TYPE_SELL = 1
    DEAL_TYPE_BUY = 0
    DEAL_TYPE_SELL = 1
    DEAL_ENTRY_IN = 0
    DEAL_ENTRY_OUT = 1
    DEAL_ENTRY_INOUT = 2
    DEAL_ENTRY_OUT_BY = 3

    def __init__(self):
        self.account = SimpleNamespace(login=123, server="FxPro-Demo", company="FxPro", currency="USD", trade_mode=0)
        self.position = SimpleNamespace(identifier=42, symbol="EURUSD", type=0, sl=1.095)
        self.deals = {}
        self.shutdown_calls = 0

    def initialize(self, *, timeout):
        return timeout == 5000

    def account_info(self):
        return self.account

    def positions_get(self):
        return (self.position,)

    def history_deals_get(self, *, ticket):
        return self.deals.get(ticket)

    def shutdown(self):
        self.shutdown_calls += 1


class StopVerificationTests(unittest.TestCase):
    def setUp(self):
        self.mt5 = FakeMT5()
        self.account = {"broker": "FxPro", "server": "FxPro-Demo", "login": "123", "currency": "USD", "environment": "DEMO"}

    def verify(self):
        return verify_position_stop(self.account, {"42"}, "EURUSD", "BUY", Decimal("1.095"), self.mt5)

    def test_exact_broker_position_stop_is_verified(self):
        self.assertTrue(self.verify())
        self.assertEqual(self.mt5.shutdown_calls, 1)

    def test_wrong_account_or_position_never_verifies(self):
        self.account["login"] = "999"
        self.assertFalse(self.verify())
        self.account["login"] = "123"
        self.mt5.position.identifier = 99
        self.assertFalse(self.verify())

    def test_missing_or_wrong_stop_never_verifies(self):
        self.mt5.position.sl = 0
        self.assertFalse(self.verify())
        self.mt5.position.sl = 1.096
        self.assertFalse(self.verify())

    def test_live_mode_cannot_use_demo_bridge(self):
        self.account["environment"] = "LIVE"
        self.assertFalse(self.verify())
        self.mt5.account.trade_mode = self.mt5.ACCOUNT_TRADE_MODE_REAL
        self.assertTrue(self.verify())

    def test_entry_count_counts_partial_fills_once_and_ignores_closes(self):
        self.mt5.deals = {
            42: [SimpleNamespace(order=42, type=0, entry=0), SimpleNamespace(order=42, type=0, entry=0)],
            43: [SimpleNamespace(order=43, type=1, entry=1)],
            44: [SimpleNamespace(order=44, type=1, entry=2)],
        }
        self.assertEqual(read_broker_entry_count(self.account, {42, 43, 44}, self.mt5), 2)
        self.assertIsNone(read_broker_entry_count(self.account, {45}, self.mt5))
        self.mt5.account.login = 321
        self.assertIsNone(read_broker_entry_count(self.account, {42}, self.mt5))


if __name__ == "__main__":
    unittest.main()
