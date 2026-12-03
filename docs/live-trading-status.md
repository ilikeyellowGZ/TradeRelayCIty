# LIVE trading implementation status

Updated: 2026-12-03

The Trading page lets an owner select a paired DEMO or LIVE account. For LIVE accounts, Risk Settings stores a maximum loss amount in the account currency as integer cents. Saving requires a fresh equity snapshot and rejects an amount above the account's current percentage risk ceiling. The connector risk engine requires this amount for LIVE candidates and can size a candidate using the lower of the amount and percentage limits. The website exposes the effective policy only to the device paired to that exact LIVE account. The UI labels its enable and pause controls as LIVE *permission* because the current connector cannot submit LIVE orders.

The source connector now includes a read-only MetaTrader5 Python bridge to verify a filled position's protective stop against the exact account identity and position ID. It does not place an order through that bridge. A local read-only check matched the connected DEMO terminal's broker, server, login, currency, and mode, but no new position was open to validate the stop. The Windows package probe was 25,590,267 bytes, below the current 25 MiB asset ceiling; the release build and public download have not been replaced.

**LIVE order submission remains disabled.** `LIVE_ENTRY_EXECUTION_ENABLED` is false, and the current local order executor accepts DEMO accounts only. A saved risk amount or an enabled website policy does not place an order.

Before LIVE execution can be enabled:

1. Re-pair the Windows connector with the website. The currently saved device token receives HTTP 401. Sync a fresh DEMO snapshot.
2. Select a EURUSD DEMO strategy on Trading. The latest unarmed bot cycle reported no active strategy before the pairing failed.
3. Complete and reconcile a new guarded DEMO fill. Confirm the exact broker position, protective stop, and history through the separate position read. Test rejection, partial fill, timeout, restart, and ambiguous outcomes.
4. Add the LIVE server command ledger, account risk baselines, LIVE strategy and AI routes, exact device and account policy checks immediately before submission, independent connector arming, and broker-confirmed website history. Validate these paths with failure tests and a connected LIVE account without submitting an order.
5. Build and sign the recipient connector, verify the hosted binary and clean Windows setup, then run a separately authorized controlled LIVE validation before enabling automatic LIVE entry in a release.

These steps follow the approved [public-user LIVE trading design](superpowers/specs/2026-11-19-public-users-live-trading-design.md).
