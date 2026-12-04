# Launch and use TradeRelayCity with an MT5 LIVE account

This guide covers **read-only LIVE account monitoring and risk settings**. As of 3 December 2026, the Windows connector cannot submit LIVE broker orders. **Enable LIVE permission** on the website records a policy state only; it does not start trading. Use MT5 itself for any real-money orders or position management.

[Watch the captioned walkthrough](TradeRelayCity-demo-live-walkthrough.webm) · [Read the separate DEMO guide](demo-walkthrough.md)

## 1. Open the website and connector

1. Open [TradeRelayCity](https://traderelaycity.service-heyywebb.workers.dev). Create an account and save the one-time recovery codes, or sign in to your existing account.
2. On the website home, select **Download app for Windows** and open the portable connector on the same PC as MetaTrader 5. Windows may block this unsigned preview.
3. Open MT5 and sign in to the intended **LIVE** broker account. Check its broker, server, login, currency, and LIVE label before pairing. If this connector was already paired to a DEMO account, use **Sign out and disconnect** first, then pair it again for LIVE.

![Website home showing sign-in and Windows download](images/01-home.png)

## 2. Read the account through MT5 MCP

1. In MT5, open **Tools > Options > MCP**, enable the internal server, keep the address on `127.0.0.1`, and copy the **terminal** endpoint and Bearer key.
2. In the connector, confirm the website URL, enter the endpoint and key, then select **Save local settings** and **Test connection (read only)**. Use the key without the `Bearer ` prefix. The connector should identify the account as **LIVE**. The DEMO arm controls must remain unavailable.
3. Never enter your broker password in the connector or website. The MCP key is stored in Windows Credential Manager.

![Illustrated path to MT5 MCP settings](mt5-menu-map.svg)

![Connector window showing the read-only test and sync buttons](images/09-connector.png)

## 3. Pair and monitor the LIVE snapshot

1. On the website, open **More > Accounts** (or use the broker connection indicator) and select **Create pairing code**. Paste the code into the connector within 10 minutes and select **Pair this device**.
2. Select **Sync MT5 snapshot (read only)**. Select **Refresh** on Accounts and compare broker, server, login, LIVE mode, balance, equity, positions, and observation time with MT5.
3. Use **Resume automatic sync** to keep reading snapshots while the PC, MT5, and connector are running. A stale or disconnected status means the website is showing an older observation. If you switch MT5 accounts, revoke or sign out the old device and pair again.

![Accounts page before pairing](images/05-accounts.png)

## 4. Review risk settings without placing an order

1. Open **More > Risk Settings**, or select your LIVE account on **Trading** to see its account-specific risk page.
2. Choose the exact LIVE account and confirm its broker, server, login, currency, equity, and snapshot timestamp. Review every **Readiness** reason before changing anything.
3. If you want to record limits for that account, enter a **Maximum loss amount** in its currency and select **Save maximum loss**. This requires a fresh equity snapshot and cannot exceed the current percentage ceiling. The **Risk limits** fields use basis points: `50` = 0.5% per trade, `200` = 2% daily loss, and `1000` = 10% drawdown. Select **Save limits** after reviewing them.
4. **Enable LIVE permission**, **Pause**, **Resume**, and **Disable** affect the website policy only. Enabling requires readiness checks and typing the exact LIVE login. The current connector has no LIVE order submission path, even when permission says enabled.

![More menu showing Risk Settings](images/07-more-menu.png)

![Risk Settings before a LIVE account is paired; broker orders are unavailable](images/08-live-risk-empty.png)

## 5. Check MT5 and disconnect safely

1. Treat MT5 **Trade** and **History** as the source for current orders and positions. The website is a timestamped snapshot and cannot close an MT5 position.
2. To stop new website snapshots, select **Pause automatic sync**. To disconnect the device, select **Sign out and disconnect** in the connector or revoke it from **Accounts**. Browser **Sign out** ends the website session separately. None of these actions closes an open broker position.

For the current implementation boundary and the work required before any LIVE automation, see [LIVE trading status](../live-trading-status.md). For local development, use the [DEMO guide's local website preview](demo-walkthrough.md#5-run-a-safe-check-then-decide-whether-to-arm); a local simulated dashboard is not a LIVE broker feed.
