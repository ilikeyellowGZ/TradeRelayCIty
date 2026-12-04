# Launch and use TradeRelayCity with an MT5 DEMO account

This guide covers the Windows website and connector flow for a broker **DEMO** account. The website's sample dashboard says **SIMULATED**; those fixture balances and positions are separate from your MT5 account. A paired MT5 snapshot is read only. A guarded EURUSD demo order can be attempted only from a separately armed connector with a selected strategy and passing broker checks. As of 3 December 2026, no broker demo fill and protective stop have been verified end to end.

[Watch the captioned walkthrough](TradeRelayCity-demo-live-walkthrough.webm) · [Read the separate LIVE guide](live-walkthrough.md)

## 1. Open the website and create your workspace

1. Open [TradeRelayCity](https://traderelaycity.service-heyywebb.workers.dev) on the Windows PC that runs MT5. Select **Create your account**. If you already have an account, choose **Sign in**.
2. Enter your name, username, and a password of at least 12 characters. Save the eight recovery codes in a private place before continuing; they appear only once.
3. Sign in. The first dashboard can show a **SIMULATED · DEMO** fixture. Use the **MT5 not paired** status or **More > Accounts** to reach the actual broker connection page.

![Website home showing Create your account and Download app for Windows](images/01-home.png)

![Account creation form](images/02-signup.png)

## 2. Connect MetaTrader 5 locally

1. Open **MetaTrader 5** on the same Windows PC and sign in to your broker's **DEMO** account. Confirm the terminal shows a broker connection and check the broker, server, login, and DEMO label.
2. Open **Tools > Options > MCP**. Enable the internal server, leave its address on `127.0.0.1`, and copy the **terminal** endpoint and Bearer key. Use the address MT5 shows; `http://127.0.0.1:22346/mcp` is only a common example.
3. On the website home, select **Download app for Windows** and open `TradeRelayCity-Connector-Windows.exe`. It is a portable app, so there is no installer. The current public file is unsigned and Windows may block it. The published file has not yet been refreshed with the latest source changes; check that the DEMO controls shown in step 5 exist before relying on them.
4. In the connector, verify the **TradeRelayCity website URL**, paste the **MT5 MCP endpoint** and Bearer key, then select **Save local settings** and **Test connection (read only)**. Paste the key alone, without `Bearer `. The key stays in Windows Credential Manager. Never enter your MT5 broker password into TradeRelayCity.

![Illustrated path to MT5 MCP settings](mt5-menu-map.svg)

![Connector window showing website, MT5 and pairing fields](images/09-connector.png)

## 3. Pair the connector and check the snapshot

1. In the website, open **Accounts** and select **Create pairing code**. The one-time code expires after 10 minutes.
2. Paste it into **One-time pairing code from the website** in the connector and select **Pair this device**.
3. Select **Sync MT5 snapshot (read only)**. Back on **Accounts**, select **Refresh** and check that the broker, server, login, account type, balance, equity, positions, and observation time match MT5. A stale timestamp does not represent current account values.
4. Select **Resume automatic sync** if you want snapshots updated while MT5 and the connector remain open. Closing either app or losing the connection stops updates.

![Accounts page before pairing, with the Create pairing code button](images/05-accounts.png)

## 4. Select a DEMO strategy

1. Open **Trading** on the website and select the paired **DEMO** account. You can also use **Open Trading page on website** in the connector.
2. In the account's **Create a strategy** area, review the EURUSD M15/H1 sweep and fair value gap settings. Enter a name and the four rule values, then select **Save strategy draft**. **Draft with AI** is optional and requires a configured server-side AI provider; review its suggestion before saving.
3. In **Saved strategies**, select **Select draft**. A draft is inactive until selected. The separate strategy library and options lab are research tools; choosing a library item does not arm the connector.

![Trading page before an MT5 account is paired](images/06-trading.png)

## 5. Run a safe check, then decide whether to arm

1. In MT5, open **Tools > Options > AI Assistant** and allow **Trading** for the intended DEMO test. MT5 can still require confirmation or reject a tool call.
2. In the connector, leave **Arm EURUSD DEMO orders for this session** unchecked and select **Run one demo bot cycle**. This checks the account and selected strategy without sending an order. `HOLD` means no eligible setup or another gate blocked entry; `READY` means checks passed but the connector remained unarmed. A configured server-side AI provider is required before an eligible candidate can be approved.
3. Only if you intend to test a **broker DEMO order**, check **Arm EURUSD DEMO orders for this session** and select **Run one demo bot cycle**. The optional 15-minute watch checkbox repeats checks while the connector remains open. Both boxes reset when it closes.
4. If an order is reported, inspect MT5 **Trade** and **History** immediately for the exact position, stop loss, target, and deal. `UNKNOWN` requires immediate manual inspection and reconciliation. A successful AI opinion or order check is not proof of a fill. The bot allows at most one entry per UTC day, one open position, and 0.5% equity risk per trade.

**Latest connector source on this PC:** from the repository root, run `& .\connector\.venv\Scripts\python.exe .\connector\connector_launcher.py` after the connector environment has been set up. For a distributable updated executable, follow [Windows connector development](../windows-connector.md#build). Use the website download for pairing and read-only snapshot work only if its DEMO controls are absent.

**Local website preview:** from the repository root in PowerShell, run `./scripts/setup.ps1`, `./scripts/bootstrap-owner-password.ps1`, and `npm run dev`, then open `http://127.0.0.1:5173`. The preview dashboard uses synthetic fixtures; it is not your broker account. See [demo bot details](../demo-bot.md) and [MT5 setup](../mt5-mcp-setup.md).
