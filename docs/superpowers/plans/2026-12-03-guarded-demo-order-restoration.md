# Guarded MT5 DEMO Order Restoration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore session-armed EURUSD DEMO execution through the existing guarded MT5 connector and publish a matching local Windows download.

**Architecture:** Keep the local `run_demo_cycle` and `DemoExecutor` route as the only order path. Enable its UI controls only for a checked DEMO account, while read-only MCP diagnostics remain separate. Update the website and release copy to describe the actual behavior.

**Tech Stack:** Python 3.14, Tkinter, unittest, MT5 MCP Python SDK, React, TypeScript, Vitest, PyInstaller, PowerShell.

**Spec:** `docs/superpowers/specs/2026-12-03-guarded-demo-order-restoration-design.md`

## Global Constraints

- Only `EURUSD` on an exact paired `DEMO` account may submit an order; LIVE execution stays disabled.
- Every launch starts unarmed; a selected website strategy never arms the connector.
- Keep all existing AI, closed-bar, broker permission, risk, stop, duplicate, and reconciliation gates.
- No automated test or build may place a real broker order.
- Do not include the user's unrelated working-tree files in commits.

## File map

| File | Responsibility |
| --- | --- |
| `connector/traderelaycity_connector/demo_bot.py` | DEMO-only MCP tool discovery and guarded cycle |
| `connector/tests/test_demo_bot.py` | Mocked cycle, send, duplicate, and blocked outcomes |
| `connector/traderelaycity_connector/main.py` | Session arming, UI state, cycle scheduling |
| `connector/tests/test_connector.py` | Windows UI state transitions |
| `src/features/broker/DemoStrategiesPage.tsx` | Strategy and demo execution copy |
| `src/features/broker/DemoStrategiesPage.test.tsx` | Website mode copy checks |
| `docs/demo-bot.md`, `docs/windows-connector.md`, `connector/RELEASE_README.txt`, `README.md` | Setup and execution truth |
| `public/downloads/TradeRelayCity-Connector-Windows.exe` | Packaged local release asset |

---

### Task 1: Restore the guarded DEMO execution route

**Files:** Modify `connector/traderelaycity_connector/demo_bot.py:23-28,145-150,311-315`; test `connector/tests/test_demo_bot.py:62-69,142-220`.

**Interfaces:** `run_demo_cycle(cloud, token, endpoint, key, journal, arm_demo) -> ExecutionOutcome`; `McpDemoBroker._call(name, args) -> dict`; `DemoExecutor.submit(command, broker) -> ExecutionOutcome`.

- [ ] **Step 1: Change the existing full-cycle test to expect an unarmed READY, one armed fill, and no duplicate send.** Replace its three status assertions with:

```python
self.assertEqual(asyncio.run(run_demo_cycle(*args, False)).status, "ready")
self.assertEqual(broker.sent, [])
self.assertEqual(asyncio.run(run_demo_cycle(*args, True)).status, "filled")
self.assertEqual(len(broker.sent), 1)
self.assertEqual(asyncio.run(run_demo_cycle(*args, True)).status, "hold")
self.assertEqual(len(broker.sent), 1)
```

- [ ] **Step 2: Run the focused test and confirm it fails on the unconditional HOLD.** Run: `$env:PYTHONPATH='connector'; & connector/.venv/Scripts/python.exe -m unittest connector.tests.test_demo_bot.DemoBotTests.test_one_full_demo_cycle_sends_once_only_when_armed -v`. Expected: `hold != ready`.
- [ ] **Step 3: Restore the guarded route.** Keep send-order out of `REQUIRED_TOOLS` so an unarmed cycle can inspect a setup without the submission tool. Replace the blanket `_call` rejection with a check on a private `_send_authorized` flag, initially false. Delete the unconditional HOLD at the start of `run_demo_cycle`. Immediately before `DemoExecutor.submit`, require `"trade_send_market_order" in broker.tools`, set `_send_authorized = True`, submit, and reset it in `finally`. Add `self.tools = {"trade_send_market_order": {}}` to the full-cycle fake broker. The existing adapter test must still show direct send calls fail when the flag is false.

```python
if name == "trade_send_market_order" and not self._send_authorized:
    raise DemoBotBlocked("Broker order submission requires an armed DEMO cycle")

if "trade_send_market_order" not in broker.tools:
    raise DemoBotBlocked("MT5 demo order tool is unavailable")
broker._send_authorized = True
try:
    return await DemoExecutor(journal, RiskLimits(entries_enabled=True, maximum_positions=1, maximum_entries_per_day=1)).submit(command, broker)
finally:
    broker._send_authorized = False
```
- [ ] **Step 4: Run the focused tests.** Run: `$env:PYTHONPATH='connector'; & connector/.venv/Scripts/python.exe -m unittest connector.tests.test_demo_bot -v`. Expected: all tests pass, with a single fake-broker send in the armed cycle.
- [ ] **Step 5: Commit only the bot and test files.** Run: `git add -- connector/traderelaycity_connector/demo_bot.py connector/tests/test_demo_bot.py` then `git commit -m "feat: restore guarded demo order cycle"`.

### Task 2: Make the connector's arming state truthful

**Files:** Modify `connector/traderelaycity_connector/main.py:88-160,278-285`; test `connector/tests/test_connector.py:22-40`.

**Interfaces:** `ConnectorApp._set_connected_environment(environment: str | None, binding: str | None = None) -> None`; `demo_arm: tk.BooleanVar`; `demo_watch: tk.BooleanVar`; `demo_state: tk.StringVar`.

- [ ] **Step 1: Change the existing Windows UI test to expect DEMO controls to enable and arming to survive same-account DEMO refresh.** Call `_set_connected_environment("DEMO", "Broker|Demo|123")`, assert arm, watch, and run state are `normal`; set both variables true; call it again with the same binding and assert both remain true. Call it with `"Broker|Demo|456"` and assert both reset. Re-arm, then call `_set_connected_environment("LIVE", "Broker|Live|123")`; assert all three controls are `disabled`, both variables are false, and the status says LIVE entries disabled. Call `_set_connected_environment(None)` and assert it also clears arming.
- [ ] **Step 2: Run the focused UI test and confirm it fails at the DEMO state assertion.** Run: `$env:PYTHONPATH='connector'; & connector/.venv/Scripts/python.exe -m unittest connector.tests.test_connector.ConnectorBoundaryTests.test_demo_controls_require_verified_demo_mode -v`. Expected: `disabled != normal`.
- [ ] **Step 3: Implement status and state transitions.** Add `self.demo_state = tk.StringVar(value="MT5 DEMO bot: account check required · LIVE entries disabled")` and `self.connected_binding: str | None = None` in `__init__`, bind the top DEMO status label to `textvariable=self.demo_state`, and add `self.demo_arm.trace_add("write", lambda *_: self._refresh_demo_state())`. Restore the arm checkbox text `Arm EURUSD DEMO orders for this session (one per UTC day)`. Use the following state logic, with `_refresh_demo_state()` setting `DEMO armed`, `DEMO not armed`, `LIVE entries disabled`, or `account check required` according to `connected_environment` and `demo_arm.get()`:

```python
verified = environment in ("DEMO", "LIVE") and bool(binding)
if not verified or environment != "DEMO" or (self.connected_binding and self.connected_binding != binding):
    self.demo_arm.set(False)
    self.demo_watch.set(False)
self.connected_environment = environment if verified else None
self.connected_binding = binding if verified else None
state = "normal" if self.connected_environment == "DEMO" else "disabled"
for control in (self.demo_arm_control, self.demo_watch_control, self.demo_run_button):
    control.configure(state=state)
self._refresh_demo_state()
```

Pass `broker|server|login` from the test connection snapshot into its result queue. During sync, wrap `read_broker_snapshot` in an async closure that records the same binding before passing the snapshot through `sync_read_only`; include that binding in the sync result queue. Update both queue tuple types and unpacking. This keeps the existing MCP error/status reporting. Preserve the initial disabled state until a check or sync succeeds.
- [ ] **Step 4: Run the focused test and connector suite.** Run: `$env:PYTHONPATH='connector'; & connector/.venv/Scripts/python.exe -m unittest discover -s connector/tests -q`. Expected: zero failures. Verify a failed test/sync and sign-out call `_set_connected_environment(None)` and therefore clear arming.
- [ ] **Step 5: Commit only the UI and test files.** Run: `git add -- connector/traderelaycity_connector/main.py connector/tests/test_connector.py` then `git commit -m "feat: expose demo arming after account check"`.

### Task 3: Align website and instructions with DEMO execution

**Files:** Modify `src/features/broker/DemoStrategiesPage.tsx:94-152`, `src/features/broker/DemoStrategiesPage.test.tsx`, `docs/demo-bot.md`, `docs/windows-connector.md`, `connector/RELEASE_README.txt`, `README.md`.

**Interfaces:** Website strategy selection continues to use the existing `active_demo_strategy` endpoint; no browser route sends a broker order.

- [ ] **Step 1: Add a website copy test.** In `DemoStrategiesPage.test.tsx`, render a paired DEMO account using the existing fetch mock and assert the page explains that selection does not place an order, the Windows connector must be armed, and LIVE orders remain disabled. Keep the existing research-library assertion that backtests are simulations. Reuse the account fixture and fetch mock from the existing account-review test, then assert:

```tsx
expect(await screen.findByRole('heading', { name: 'Saved strategies' })).toBeTruthy()
expect(screen.getByText(/selecting a draft does not place an order/i)).toBeTruthy()
expect(screen.getByText(/arm the windows connector/i)).toBeTruthy()
expect(screen.getByText(/live entries remain disabled/i)).toBeTruthy()
```
- [ ] **Step 2: Run the focused website test and confirm the old broker-disabled copy fails.** Run: `npm test -- --run src/features/broker/DemoStrategiesPage.test.tsx`. Expected: new DEMO copy assertion fails.
- [ ] **Step 3: Change the DEMO copy.** Replace the blanket broker-order-disabled notes and notices in `DemoStrategiesPage.tsx` with precise text. Use the sentences `Selecting a draft does not place an order.` and `Arm the Windows connector for guarded EURUSD DEMO entries.` in the main note; retain `Listed-options trades remain simulated.` and add `Live entries remain disabled.` Keep the LIVE account read-only explanation. For save/select/deactivate notices, report the action and say that the connector must be armed for an order. Do not change the research selection or activation API.
- [ ] **Step 4: Update instructions.** Remove the current-status paragraph claiming all broker execution is disabled from `docs/demo-bot.md`; describe the restored DEMO flow and the unverified real fill. Update `docs/windows-connector.md`, `connector/RELEASE_README.txt`, and `README.md` so they agree on DEMO-only session arming, read-only snapshots, and LIVE order disablement.
- [ ] **Step 5: Verify and commit.** Run `npm test -- --run src/features/broker/DemoStrategiesPage.test.tsx` and `npm run build`; expected: both exit zero. Commit only the listed website and documentation files with `git commit -m "docs: explain guarded demo execution"`.

### Task 4: Package and verify the local Windows download

**Files:** Modify `public/downloads/TradeRelayCity-Connector-Windows.exe` via `connector/build-windows.ps1`; no source file changes expected.

**Interfaces:** `connector/package_release.py` copies `release-dist/TradeRelayCity-Connector.exe` to the public asset after checking MZ header, 25 MiB limit, and SHA-256.

- [ ] **Step 1: Re-run the complete connector suite.** Run: `$env:PYTHONPATH='connector'; & connector/.venv/Scripts/python.exe -m unittest discover -s connector/tests -q`. Expected: zero failures and no real MCP order call.
- [ ] **Step 2: Build the Windows executable.** Run: `& connector/build-windows.ps1 -WebsiteUrl https://traderelaycity.service-heyywebb.workers.dev`. Expected: `Build completed at release-dist\TradeRelayCity-Connector.exe`.
- [ ] **Step 3: Verify the package.** Run: `Get-FileHash connector/release-dist/TradeRelayCity-Connector.exe,public/downloads/TradeRelayCity-Connector-Windows.exe -Algorithm SHA256`; expected: identical hashes. Run: `Get-Item public/downloads/TradeRelayCity-Connector-Windows.exe | Select-Object Length`; expected: at most 26,214,400 bytes.
- [ ] **Step 4: Run the final website build and inspect the exact changed files.** Run `npm run build`, `git diff --check`, and `git status --short`; expected: build succeeds, no whitespace errors, and unrelated working-tree files remain untouched.
- [ ] **Step 5: Commit only the packaged download.** Run: `git add -- public/downloads/TradeRelayCity-Connector-Windows.exe` then `git commit -m "build: refresh guarded demo connector download"`. Do not deploy without separate release approval.
