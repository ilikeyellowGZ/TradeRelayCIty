# Windows connector development

The source package is in `connector/`. It provides a Tk setup window, protected local configuration, Windows Credential Manager storage, a SQLite command journal, per-user pairing, read-only MT5 snapshot upload, and a separately armed EURUSD DEMO bot. LIVE order submission is disabled. The guarded demo path is documented in [MT5 demo bot test](demo-bot.md).

The website now has account-specific LIVE Risk Settings. Each paired LIVE account starts disabled and paused, with limits no higher than 0.5% per trade, 2% daily loss, and 10% drawdown. The page shows the exact broker/server/login, snapshot freshness, and missing readiness checks. Saving limits does not enable trading. Enable requires a verified DEMO fill with protective stop and matching broker history, LIVE tool checks, operator review, a recent snapshot, and the owner's explicit account confirmation. The Windows connector still has no LIVE order path in this release. The next implementation slice adds a server command ledger, connector policy check immediately before send, broker history and risk baselines, guarded execution, and unknown-outcome reconciliation.

## Build

Use Windows PowerShell, Node.js, and Python 3.14 x64 (the current build was produced with Python 3.14.5). Install the repository's npm dependencies first:

```powershell
npm ci
Set-Location connector
./build-windows.ps1 -WebsiteUrl https://traderelaycity.service-heyywebb.workers.dev
```

The executable is emitted under `connector/release-dist/` and copied to `public/downloads/TradeRelayCity-Connector-Windows.exe`. Pass the exact deployed HTTPS origin to `-WebsiteUrl`; the build embeds it as the connector's first-run default. PyInstaller bundles Python; it does not install or configure MT5.

The connector's **Open Trading page on website** button opens that configured origin at `/app/trading` in the default browser. If the website asks for sign-in, it returns to Trading afterward. The button only opens the strategy workspace; it does not place an MT5 order.

The **Open website and MT5** button also launches the local MetaTrader 5 application. Select your `terminal64.exe` or `terminal.exe` file the first time; the connector remembers its path on this PC. Opening both apps does not pair the connector or place an order.

## Website download

The public landing page has a **Download app for Windows** button. It downloads `TradeRelayCity-Connector-Windows.exe` directly without a website login or ZIP extraction. The executable and its window use the web app's candlestick logo. It is a portable connector, not an installer. Snapshot sync stays read only; only a separately armed DEMO bot cycle can attempt a broker order.

To refresh the website download after connector changes, rebuild and then build the website from the project root:

```powershell
Set-Location connector
./build-windows.ps1 -WebsiteUrl https://traderelaycity.service-heyywebb.workers.dev
Set-Location ..
npm run build
```

The packaging script checks the executable copy and enforces Cloudflare's 25 MiB static-asset limit. Keep the connector's MT5 API key in the connector window on your PC, never in `.dev.vars` or the download. The release executable is currently unsigned, so Windows Smart App Control may block it until a trusted code signature is added.

## Read-only MT5 MCP diagnostics

1. Install and sign in to MetaTrader 5 on the same Windows PC as the connector. Use a broker demo account for this preview.
2. In MT5, open **Tools > Options > MCP**, enable **internal server**, keep the address on `127.0.0.1`, and copy the terminal endpoint and API key. The example endpoint is `http://127.0.0.1:22346/mcp`, but the terminal settings are authoritative. See [MetaTrader's MCP configuration guide](https://www.metatrader5.com/en/terminal/help/mcp_and_ai/configuration).
3. Download `TradeRelayCity-Connector-Windows.exe` from the website and open it. For development on this PC, run `./.venv/Scripts/python.exe ./connector_launcher.py` from `connector/`.
4. In the connector window, enter the website URL, the exact MT5 MCP endpoint and the copied Bearer key. Select **Save local settings**, then **Test connection (read only)**. The key is stored in Windows Credential Manager. Review the returned account information in MT5; the connector still labels account binding unconfirmed.

The test initializes the official MCP Python SDK, calls MT5's required `get_workspace_info` pre-flight, discovers tools, and reads `get_trading_account_info` only when its discovered schema requires no arguments. It then takes a read-only account and position snapshot and labels the detected broker, server, login, currency, and **DEMO** or **LIVE** mode. Snapshot sync reads `get_trading_open_positions` and requires the website's account mode and observation time to match the connector's snapshot. A LIVE account remains read-only in this build. These checks never invoke a `trade_*` operation. Reported tools are filtered to an explicit read-only allowlist.

DEMO bot controls become available only after a successful connection check or paired snapshot sync identifies a DEMO account. A LIVE account, changed account identity, failed check, failed sync, or sign-out clears any session arm. The arm and 15-minute watch boxes reset when the app closes. Leave the arm box clear for a no-order setup check.

If the test reports **HTTP 401**, MT5 rejected the saved key. In **Tools > Options > MCP**, copy the current key for the **terminal** endpoint and paste only the token into the connector's Bearer key field (omit `Bearer `). Save and retry. The connector does not read `MT5_API_KEY` from `.dev.vars`. If the MCP tab or internal server is missing, update MT5 and confirm the internal server is enabled before retrying. After downloading an updated app, close the old connector before launching the new executable.

## 2026-11-18 read-only pairing update

The source connector now pairs with the owner through `/api/connector/pair` and stores its device token in Windows Credential Manager. The owner creates a one-time code from **Accounts** in the signed-in website. Apply migrations `0009_connector_pairing.sql`, `0010_broker_account_metrics.sql`, and `0011_connector_status.sql` before using these routes. After pairing, **Sync MT5 snapshot (read only)** reads the terminal's account and open-position tools and uploads a bounded snapshot with balance, equity, used/free margin, MT5-reported floating profit, and positions to `/api/connector/snapshot`. **Resume automatic sync** retries every 15 seconds while the connector is open; **Pause automatic sync** stops future reads. The setting persists across connector restarts. The connector reports `MCP_OFFLINE`, `MCP_ERROR`, or `PAUSED` using its device token; a validated upload marks it `SYNCED`. The website shows the latest state and recent connection transitions.

The connector runs MT5's required `get_workspace_info` pre-flight before its other tool calls. A disconnected terminal, missing broker identity, unknown account type, or changed broker/server/login blocks upload. The website shows the last observation time and labels stale values. The public executable was rebuilt after this update and its integrity and built-site hash were checked. Its executable has not yet been launched interactively.

**Sign out and disconnect** in the Windows connector stops automatic sync and demo monitoring, revokes that device's pairing on the website, and removes the saved device and MT5 credentials. A running sync or demo cycle must finish first. If the website is unreachable, automatic activity stays off and the connector keeps the device credential so sign-out can be retried; the device can also be revoked from **Accounts** on the website. The website's **Sign out** button ends the browser session separately. Neither action closes open MT5 positions.

On **Accounts**, a revoked device also has a **Delete** option. Confirming permanently removes its paired account snapshots, saved strategies, settings, and connection events. Any LIVE validation that cites its DEMO account is cleared. The owner activity timeline retains a record of the deletion.

Pairing and snapshot upload are source-implemented and locally tested; the public-account revision still needs a hosted two-user check. Open-position field mapping has only synthetic test coverage because the local terminal currently reports no open positions. The guarded DEMO order path and its UI controls are restored in source, but no broker demo fill has been verified. Closing the connector stops local work but does not close MT5 positions.

## Guarded demo bot status

The separately armed DEMO bot and its historical validation status are recorded in [MT5 demo bot test](demo-bot.md) and [demo bot validation](validation-2026-11-19-demo-bot.md). The guarded runtime path was restored on 2026-12-03. The website's options lab remains simulation-only, and LIVE order entry remains disabled.
