# Guarded MT5 DEMO order restoration

Date: 2026-12-03
Status: approved design; implementation pending

## Goal and scope

Restore the local EURUSD DEMO bot so a verified demo account can run an unarmed check or, after explicit session arming, submit one guarded order through MT5. LIVE account order entry remains disabled. Simulated CSV research and the broker snapshot workflow remain separate from order execution.

## Connector behavior

The connector starts unarmed on every launch. Its DEMO arm, 15-minute watch, and one-cycle controls become available only after a successful read-only MT5 check or paired snapshot sync identifies a DEMO account. A LIVE account, failed check or sync, sign-out, or account switch clears arming and disables these controls. The status text reflects the current mode and arming state instead of using a fixed "off until armed" label.

An unarmed cycle reads the exact paired demo account, active EURUSD strategy, closed M15/H1 bars, quote, contract data, and AI opinion. It returns HOLD with the specific unmet condition or READY without calling the send-order tool. An armed cycle can submit only through the existing `DemoExecutor` state machine. The connector still requires broker permission, an exact DEMO account match, a fresh setup and quote, positive loss and margin calculations, an accepted order check, a risk-sized volume, a protective stop, no conflicting positions or orders, and the one-entry-per-UTC-day limit. An ambiguous outcome remains UNKNOWN and blocks another entry until reconciled. Nothing auto-arms or silently weakens these checks.

## Execution boundary

Remove the unconditional HOLD in `run_demo_cycle` and the blanket rejection of `trade_send_market_order` in the DEMO broker adapter. The adapter may discover and call that tool only from the guarded `DemoExecutor.submit` route after the checks above. The read-only connection test and snapshot sync retain their explicit tool allowlists and never submit orders. The CLI's `--arm-demo` flag uses the same guarded cycle. LIVE order execution remains rejected by the DEMO account preflight and risk engine.

## Website and release

The Trading page describes a selected EURUSD DEMO strategy as eligible for the separately armed local connector, without implying that selection places an order. Account and research views distinguish demo execution from read-only snapshots and simulated options research. Update the connector instructions and release readme to match the restored behavior.

Build the Windows executable from the updated source and replace the local website download asset; verify that the two binaries match. Deployment is a separate release step. No automated test or build sends a real broker order.

## Verification

- Connector UI tests cover initial disabled state, DEMO enablement, arming reset after LIVE, failed checks, sync failure, and sign-out.
- Mocked cycle tests cover unarmed READY with zero sends, armed submission through the executor, HOLD on missing strategy or signal, duplicate prevention, and UNKNOWN reconciliation.
- Execution tests confirm only the armed, guarded DEMO flow calls the send tool; read-only diagnostics cannot invoke it.
- Run the Python connector suite, affected website tests, website build, Windows packaging checks, and inspect the packaged download's hash and UI copy.
- A real broker demo fill and protective stop require a separate explicit validation session in MT5 and are not claimed by mocked tests.
