TradeRelayCity Connector for Windows - MT5 snapshots and guarded DEMO bot

1. Open TradeRelayCity-Connector-Windows.exe and sign in to a connected MT5
   DEMO account on the same Windows PC.
2. In MT5, open Tools > Options > MCP. Enable the internal server, then copy
   the local address and API key to the connector. Keep the address on 127.0.0.1.
3. Save settings and select Test connection (read only).
4. Sign in to the TradeRelayCity website as the owner. Open Accounts, create
   a one-time pairing code, paste it into the connector, and pair this device.
5. Sync an MT5 snapshot. The first valid snapshot binds this device to the
   displayed broker account. Automatic snapshot sync retries every 15 seconds.
   Open Trading page on website launches the strategy workspace in your browser;
   sign in there if prompted. This button does not submit an MT5 order.
   Open website and MT5 also starts your selected MT5 terminal. Choose its
   terminal64.exe or terminal.exe file once; the connector remembers its path.
6. On Bots & Strategies, select a draft under Saved strategies. The library
   is for research only. Check the MT5 balance, equity and free margin.
   Set the daily limit and optional DEMO amount, then save DEMO limits.
   Run one demo bot cycle with the arm box clear to inspect HOLD/READY status.
   To permit an actual EURUSD DEMO order, set MT5's AI Assistant > Trading
   permission to allow trades, arm demo orders in the connector for this
   session, and run a cycle. Optional 15-minute watch repeats while armed.
   You may close your browser. Keep MT5 running and minimize the connector
   or choose Yes when closing it during watch. Exiting stops checks and
   resets arming. The connector shows the last check and its result.
7. Select Sign out and disconnect to stop automatic activity, revoke this
   device's website pairing, and remove its saved device and MT5 keys. Wait
   for a running sync or demo cycle to finish before signing out.

The bot requires a closed-bar strategy setup, server AI approval, current
broker quote, verified positive loss and margin calculations, order check,
risk-sized volume, and a protective stop. Set Maximum DEMO entries per UTC
day on the website's Trading page for the paired account. New DEMO accounts
start at two. The range is one to five. Manual entries count, and the bot allows
only one open position at a time.
Sizing and margin use the lowest of MT5 balance, equity, free margin and
the optional DEMO amount. A zero balance blocks new orders.
Snapshot sync and connection checks never send an order. LIVE account orders
are disabled; only a separately armed EURUSD DEMO cycle can submit.
No condition guarantees an order will be placed. Check MT5 Trade and History
for broker-confirmed results and stop protection. If the connector reports
UNKNOWN, inspect MT5 before trying again. Closing the connector does not
close any MT5 position.

Live-account entries remain disabled. The MCP key and paired device token
are stored in Windows Credential Manager, not in website settings.
