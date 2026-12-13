import tempfile
import unittest
import asyncio
import sys
import threading
import uuid
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from traderelaycity_connector.journal import Journal
from traderelaycity_connector.mcp_adapter import FORBIDDEN_TOOLS, READ_ONLY_TOOLS, inspect_mt5, validate_local_endpoint
from traderelaycity_connector.secure_store import delete_secret, read_secret, store_secret
from traderelaycity_connector.risk import AccountRisk, Candidate, ContractSpec, RiskLimits, evaluate_candidate
from traderelaycity_connector.strategy import Candle, confirmed_swings, validate_bars
from traderelaycity_connector.backtest import _simulate
from traderelaycity_connector.strategy import CandidateSignal
from traderelaycity_connector.simulation_client import SimulationClient, validate_simulation_base_url
from traderelaycity_connector.main import ConnectorApp, account_connection_message, mt5_executable, open_website_and_mt5, trading_page_url
from decimal import Decimal as D
from datetime import datetime, timedelta, timezone

class ConnectorBoundaryTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "Windows connector UI only")
    def test_demo_controls_fit_short_screens_with_scrolling(self):
        app = ConnectorApp()
        try:
            app.withdraw()
            app.update_idletasks()
            self.assertLessEqual(app.minsize()[1], 600)
            self.assertTrue(app.viewport.cget("scrollregion"))
        finally:
            app.destroy()

    @unittest.skipUnless(sys.platform == "win32", "Windows connector UI only")
    def test_close_during_watch_can_keep_checking_or_stop(self):
        app = ConnectorApp()
        try:
            app._set_connected_environment("DEMO", "Broker|Demo|123")
            app.demo_arm.set(True)
            app.demo_watch.set(True)
            app.sync_enabled = False
            with patch("tkinter.messagebox.askyesnocancel", side_effect=[True, False]), patch.object(app, "iconify") as minimize, patch.object(app, "destroy") as exit_app, patch.object(app, "run_demo_bot") as cycle:
                app._on_close()
                minimize.assert_called_once()
                exit_app.assert_not_called()
                app._scheduled_sync()
                cycle.assert_called_once()
                app._on_close()
                exit_app.assert_called_once()
                self.assertFalse(app.demo_arm.get())
                self.assertFalse(app.demo_watch.get())
        finally:
            app.destroy()

    @unittest.skipUnless(sys.platform == "win32", "Windows connector UI only")
    def test_sync_does_not_erase_last_bot_result(self):
        app = ConnectorApp()
        try:
            app._set_connected_environment("DEMO", "Broker|Demo|123")
            app.demo_results.put((True, "HOLD: no signal"))
            app._drain_sync_results()
            app.sync_results.put((True, "2026-12-03T11:00:15Z", "DEMO", "Broker|Demo|123", "Jane"))
            app._drain_sync_results()
            self.assertIn("HOLD: no signal", app.last_demo_result.get())
        finally:
            app.destroy()

    @unittest.skipUnless(sys.platform == "win32", "Windows connector UI only")
    def test_demo_controls_require_verified_demo_mode(self):
        app = ConnectorApp()
        try:
            self.assertEqual(str(app.demo_arm_control.cget("state")), "disabled")
            app._set_connected_environment("DEMO", "Broker|Demo|123")
            self.assertEqual(str(app.demo_arm_control.cget("state")), "normal")
            self.assertEqual(str(app.demo_watch_control.cget("state")), "normal")
            self.assertEqual(str(app.demo_run_button.cget("state")), "normal")
            self.assertIn("not armed", app.demo_state.get())
            app.demo_arm.set(True)
            app.demo_watch.set(True)
            self.assertIn("ARMED", app.demo_state.get())
            app._set_connected_environment("DEMO", "Broker|Demo|123")
            self.assertTrue(app.demo_arm.get())
            self.assertTrue(app.demo_watch.get())
            app._set_connected_environment("DEMO", "Broker|Demo|456")
            self.assertFalse(app.demo_arm.get())
            self.assertFalse(app.demo_watch.get())
            app.demo_arm.set(True)
            app.demo_watch.set(True)
            app._set_connected_environment("LIVE", "Broker|Live|123")
            self.assertEqual(str(app.demo_arm_control.cget("state")), "disabled")
            self.assertEqual(str(app.demo_watch_control.cget("state")), "disabled")
            self.assertEqual(str(app.demo_run_button.cget("state")), "disabled")
            self.assertFalse(app.demo_arm.get())
            self.assertFalse(app.demo_watch.get())
            self.assertIn("LIVE entries disabled", app.demo_state.get())
            app._set_connected_environment(None)
            self.assertFalse(app.demo_arm.get())
            self.assertFalse(app.demo_watch.get())
        finally:
            app.destroy()

    @unittest.skipUnless(sys.platform == "win32", "Windows connector UI only")
    def test_sync_result_preserves_same_demo_arm_and_clears_it_on_failure(self):
        app = ConnectorApp()
        try:
            app.sync_results.put((True, "2026-12-03T11:00:00Z", "DEMO", "Broker|Demo|123", "Jane Trader"))
            app._drain_sync_results()
            self.assertIn("Jane Trader", app.status.get())
            app.demo_arm.set(True)
            app.demo_watch.set(True)
            app.sync_results.put((True, "2026-12-03T11:00:15Z", "DEMO", "Broker|Demo|123", "Jane Trader"))
            app._drain_sync_results()
            self.assertTrue(app.demo_arm.get())
            self.assertTrue(app.demo_watch.get())
            app.sync_results.put((False, "MCP offline", "", "", ""))
            app._drain_sync_results()
            self.assertFalse(app.demo_arm.get())
            self.assertFalse(app.demo_watch.get())
            self.assertEqual(str(app.demo_run_button.cget("state")), "disabled")
        finally:
            app.destroy()

    def test_account_mode_message_distinguishes_demo_from_live(self):
        account = {"environment": "DEMO", "name": "Jane Trader", "broker": "Broker", "server": "Demo", "login": "123", "currency": "USD"}
        self.assertIn("DEMO account", account_connection_message(account)[0])
        self.assertIn("Jane Trader", account_connection_message(account)[1])
        self.assertIn("separate session arming", account_connection_message(account)[1])
        account["environment"] = "LIVE"
        self.assertIn("LIVE account", account_connection_message(account)[0])
        self.assertIn("disabled", account_connection_message(account)[1])

    def test_trading_page_link_uses_the_configured_website_origin(self):
        self.assertEqual(trading_page_url("https://example.com/"), "https://example.com/app/trading")
        with self.assertRaises(ValueError):
            trading_page_url("https://example.com/unsafe")

    def test_open_both_apps_launches_selected_mt5_and_website(self):
        with tempfile.TemporaryDirectory() as directory:
            terminal = Path(directory) / "terminal64.exe"
            terminal.touch()
            opened = []
            open_website_and_mt5("https://example.com", str(terminal), lambda path: opened.append(("mt5", path)), lambda url: opened.append(("website", url)) or True)
            self.assertEqual(opened, [("mt5", str(terminal)), ("website", "https://example.com/app/trading")])
            with self.assertRaises(ValueError):
                mt5_executable(str(Path(directory) / "other.exe"))

    def test_invalid_website_never_launches_mt5(self):
        with tempfile.TemporaryDirectory() as directory:
            terminal = Path(directory) / "terminal.exe"
            terminal.touch()
            opened = []
            with self.assertRaises(ValueError):
                open_website_and_mt5("http://example.com", str(terminal), lambda path: opened.append(path), lambda url: True)
            self.assertEqual(opened, [])

    @unittest.skipUnless(sys.platform == "win32", "Windows Credential Manager only")
    def test_credential_manager_round_trip(self):
        target = f"TradeRelayCity-test/{uuid.uuid4()}"
        store_secret(target, "test-only-secret")
        try:
            self.assertEqual(read_secret(target), "test-only-secret")
        finally:
            delete_secret(target)

    def test_rejected_mcp_key_has_actionable_error(self):
        class RejectingHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(401)
                self.end_headers()

            def do_POST(self):
                # Closing with unread request data can reset the socket on Windows before the 401 arrives.
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                self.send_response(401)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), RejectingHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with self.assertRaisesRegex(ValueError, "MT5 rejected the MCP key"):
                asyncio.run(inspect_mt5(f"http://127.0.0.1:{server.server_port}/mcp", "test-only-token"))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_simulation_client_is_loopback_only_and_persona_scoped(self):
        self.assertEqual(validate_simulation_base_url("http://127.0.0.1:5173/"), "http://127.0.0.1:5173")
        for url in ("https://127.0.0.1:5173", "http://example.com", "http://127.0.0.1:5173/prefix"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                validate_simulation_base_url(url)
        with self.assertRaises(ValueError):
            SimulationClient("http://127.0.0.1:5173", "owner")

    def test_only_loopback_mcp_endpoint_is_accepted(self):
        validate_local_endpoint("http://127.0.0.1:22346/mcp")
        for endpoint in ("https://127.0.0.1/mcp", "http://example.com/mcp", "http://127.0.0.1/admin"):
            with self.subTest(endpoint=endpoint), self.assertRaises(ValueError):
                validate_local_endpoint(endpoint)

    def test_execution_and_shell_tools_are_not_in_read_allowlist(self):
        self.assertTrue(FORBIDDEN_TOOLS.isdisjoint(READ_ONLY_TOOLS))
        self.assertIn("trade_send_market_order", FORBIDDEN_TOOLS)
        self.assertIn("shell", FORBIDDEN_TOOLS)

    def test_local_intent_is_idempotent_and_recoverable(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory) / "connector.sqlite")
            journal.persist_intent("cmd-1", "key-1", "demo:123", "OPEN", '{"side":"BUY"}')
            journal.persist_intent("cmd-1", "key-1", "demo:123", "OPEN", '{"side":"BUY"}')
            self.assertEqual(len(journal.unresolved()), 1)
            journal.set_status("cmd-1", "unknown")
            self.assertEqual(journal.unresolved()[0]["status"], "unknown")
            journal.close()

class RiskEngineTests(unittest.TestCase):
    def setUp(self):
        self.account = AccountRisk("DEMO", "USD", D("10000"), D("10000"), D("11000"), D("100"), D("0"), 1, 1, D("1"))
        self.contract = ContractSpec("EURUSD", "USD", D("0.0001"), D("10"), D("0.01"), D("100"), D("0.01"), D("0.0002"), D("0.0001"), D("1000"))
        self.candidate = Candidate("EURUSD", "BUY", D("1.1000"), D("1.0950"), D("1.00"), D("0.0001"), D("0.0001"), D("5000"), True, True, True, True, True)
        self.limits = RiskLimits(entries_enabled=True)

    def test_sizes_down_to_volume_step_under_trade_and_total_risk_caps(self):
        result = evaluate_candidate(self.candidate, self.account, self.contract, self.limits)
        self.assertTrue(result.allowed, result.reasons)
        self.assertEqual(result.volume, D("0.09"))
        self.assertLessEqual(result.risk_amount, D("50"))

    def test_account_currency_loss_ceiling_sizes_volume_down(self):
        limited = RiskLimits(entries_enabled=True, maximum_risk_amount=D("20"))
        result = evaluate_candidate(self.candidate, self.account, self.contract, limited)
        self.assertTrue(result.allowed, result.reasons)
        self.assertEqual(result.volume, D("0.03"))
        self.assertLessEqual(result.risk_amount, D("20"))
        self.assertFalse(evaluate_candidate(self.candidate, self.account, self.contract, RiskLimits(entries_enabled=True, maximum_risk_amount=D("0"))).allowed)

    def test_live_policy_converts_money_and_percentage_to_strict_limits(self):
        from traderelaycity_connector.risk import live_limits_from_policy
        policy = {"controls": {"enabled": True, "paused": False, "maxRiskBps": 25,
                               "maxDailyLossBps": 100, "maxDrawdownBps": 500, "maxRiskAmountCents": 1500},
                  "readiness": {"entryEnabled": True}}
        limits = live_limits_from_policy(policy)
        self.assertEqual(limits.maximum_risk_amount, D("15"))
        self.assertEqual(limits.maximum_risk_per_trade_fraction, D("0.0025"))
        live_account = AccountRisk("LIVE", "USD", D("10000"), D("10000"), D("10000"), D("0"), D("0"), 0, 0, D("1"))
        with patch("traderelaycity_connector.risk.LIVE_ENTRY_EXECUTION_ENABLED", True):
            sized = evaluate_candidate(self.candidate, live_account, self.contract, limits)
        self.assertTrue(sized.allowed, sized.reasons)
        self.assertLessEqual(sized.risk_amount, D("15"))
        for change in ({"controls": {**policy["controls"], "paused": True}},
                       {"controls": {**policy["controls"], "maxRiskBps": 51}},
                       {"controls": {**policy["controls"], "maxRiskAmountCents": 0}},
                       {"readiness": {"entryEnabled": False}}):
            with self.assertRaises(ValueError):
                live_limits_from_policy({**policy, **change})

    def test_missing_account_currency_conversion_and_stale_data_block(self):
        wrong_currency = ContractSpec("EURUSD", "EUR", D("0.0001"), D("10"), D("0.01"), D("100"), D("0.01"), D("0"), D("0"), D("1000"))
        result = evaluate_candidate(self.candidate, self.account, wrong_currency, self.limits)
        self.assertFalse(result.allowed)
        self.assertIn("contract tick value is not in the account currency", result.reasons)
        stale_account = AccountRisk("DEMO", "USD", D("10000"), D("10000"), D("11000"), D("0"), D("0"), 1, 1, D("99"))
        self.assertFalse(evaluate_candidate(self.candidate, stale_account, self.contract, self.limits).allowed)

    def test_live_disabled_and_daily_loss_caps_block_without_sizing(self):
        live_account = AccountRisk("LIVE", "USD", D("10000"), D("10000"), D("11000"), D("0"), D("0"), 0, 0, D("1"))
        live = evaluate_candidate(self.candidate, live_account, self.contract, self.limits)
        self.assertFalse(live.allowed)
        self.assertIn("live entry execution is disabled in this build", live.reasons)
        self.assertIn("LIVE maximum risk amount is missing", live.reasons)
        with patch("traderelaycity_connector.risk.LIVE_ENTRY_EXECUTION_ENABLED", True):
            still_blocked = evaluate_candidate(self.candidate, live_account, self.contract, self.limits)
        self.assertFalse(still_blocked.allowed)
        self.assertIn("LIVE maximum risk amount is missing", still_blocked.reasons)
        loss_account = AccountRisk("DEMO", "USD", D("9700"), D("10000"), D("11000"), D("0"), D("0"), 0, 0, D("1"))
        loss = evaluate_candidate(self.candidate, loss_account, self.contract, self.limits)
        self.assertFalse(loss.allowed)
        self.assertIn("daily equity loss limit reached", loss.reasons)

class ClosedBarStrategyTests(unittest.TestCase):
    def test_swing_only_appears_after_required_right_hand_bars_close(self):
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        bars = [Candle(start + timedelta(minutes=15 * i), 1, high, low, 1) for i, (high, low) in enumerate([(2, 1), (3, 1), (5, 0.9), (3, 1), (2, 1)])]
        self.assertNotIn((2, 5), confirmed_swings(bars[:4])[0])
        self.assertIn((2, 5), confirmed_swings(bars)[0])

    def test_duplicate_bar_times_are_rejected(self):
        now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        bars = [Candle(now, 1, 2, .5, 1), Candle(now, 1, 2, .5, 1)]
        self.assertIn("duplicate", validate_bars(bars))

    def test_backtest_assumes_stop_first_when_one_bar_touches_both(self):
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        signal = CandidateSignal("BUY", "EURUSD", 1.1, 1.0, 1.3, start, 8, "fixture")
        bars = [Candle(start + timedelta(minutes=15), 1.1, 1.31, .99, 1.2)]
        trade = _simulate(signal, bars, 0, 0, 0)
        self.assertEqual(trade.status, "both_touched_stop_assumed")
        self.assertEqual(trade.result_r, -1)

if __name__ == "__main__":
    unittest.main()
