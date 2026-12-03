# Simulated listed-options strategy research

The dashboard's **Bots & Strategies** route keeps HOLD selected by default. The strategy library ranks twelve research choices by chart-interval fit or complexity. The options lab replays imported files locally in the browser; the Python CSV runner supports the same named choices plus the separate ICT baseline. Neither path sends an options order or writes to MT5. MT5 sync is read only. A separately armed connector can attempt guarded EURUSD DEMO orders; LIVE orders remain disabled.

For a paired DEMO account, **Review on account** opens a confirmation with the strategy's signal, stop, exit, required data, and exact account identity. **Confirm selection** stores one website review choice for that account and displays it in an account card after refresh. **Close strategy** removes that choice. This is separate from **Select for backtest** and from saved EURUSD DEMO drafts; it does not start a bot or close a broker position.

## Input files

Underlying candles are closed bars with `timestamp,open,high,low,close`. Timestamps must include a UTC offset and should match the selected chart interval. The historical options chain needs `quote_timestamp,underlying_symbol,contract_id,call_put,strike,expiry,bid,ask,contract_multiplier`; `call_put` is `CALL` or `PUT`, and expiry is `YYYY-MM-DD`. Provide quotes known at each signal close, a later ask near the next tradable entry, and a later bid near each exit. Matching contract IDs, strikes, rights, expiries and multipliers are required at both fills.

Every strategy requires those candles and timestamped options bid/ask quotes. The contract selector maps bullish signals to long calls and bearish signals to long puts, then checks quote age, configured spread cap, days-to-expiry range, expiry exit cutoff, premium plus both sides' fees, account risk, and quantity. A missing, stale, or over-limit quote yields HOLD or a skipped signal with a reason. An entry with no valid exit bid stays **unpriced**; it is excluded from win rate.

| Strategy | Primary | Additional verified intervals | Other required data | Expected holding |
|---|---|---|---|---|
| Trend Following | H1 | H4, D1 | EMA(20), EMA(50), ATR(14) | Until stop or reverse crossover |
| Momentum | H1 | M15, H4 | 10-bar rate of change, EMA(50), ATR(14) | Until stop or momentum reversal |
| Breakout | M15 | H1 | Prior 20 candles, ATR(14) | Until stop, target, or range re-entry |
| Range Trading | M15 | H1 | Prior 30 candles, RSI(14), ATR(14) | Until stop or opposite range edge |
| Mean Reversion | M15 | H1 | SMA(20), rolling deviation, ATR(14) | Until stop or signal-time SMA |
| 50 EMA Pullback | M15 | None | EMA(50), ATR(14), rejection candle | Until stop or 1.8R target |
| End-of-Day Breakout | M15 | None | Offset-aware symbol session-close schedule | Until five minutes before session close |
| Breakout and Retest | H1 | H4 | Confirmed two-sided swings and ATR(14) | Until stop or target |
| Daily RSI Divergence | D1 | None | Confirmed swings, RSI(14), ATR(14) | Until stop or target |
| Fibonacci Pullback | H1 | H4 | Confirmed two-sided swings and ATR(14) | Ten closed candles to enter; then stop or prior extreme |
| Scalping Preset | M5 | M1 | Prior 10 candles, ATR(14), fresh option quotes | Five closed candles maximum |
| News Breakout | M1 | None | Offset-aware high-impact event times, complete pre-event candles, timestamped observed underlying spreads and cap | Thirty minutes maximum |

Fibonacci uses a frozen confirmed impulse. Its long setup needs two rising confirmed lows and highs, then a candle touching the 38.2%–61.8% retracement zone and closing bullish above 50%. Shorts mirror this. Both sides cancel on an origin break or after ten closed candles. The underlying stop sits 0.25 ATR beyond the origin; the target is the prior impulse extreme. A target already passed at entry is rejected. Each impulse can signal once.

Scalping is the Breakout rule with a ten-candle range, 0.25 ATR breakout buffer, the existing 0.5 ATR stop inset, a 1.5R target, and a five-closed-candle time exit. It requires historical quotes that pass the configured maximum quote age, spread cap, fees, expiry and premium risk checks.

## Python CSV runner

From the project root in PowerShell:

```powershell
$env:PYTHONPATH = 'connector'
connector/.venv/Scripts/python.exe -m traderelaycity_connector.backtest --strategy fibonacci_pullback_v1 --timeframe H1 --symbol XYZ --candles data/h1.csv --options-chain data/options.csv --minimum-dte 7 --maximum-dte 45 --maximum-quote-age-seconds 3600 --maximum-option-spread 1 --maximum-premium-risk 500 --fee-per-contract-side 1 --exit-cutoff-days 1 --output report.json
```

Use `scalping_preset_v1` with `--timeframe M5` or `M1` for Scalping. `--strategy hold` reports the baseline without an entry. A News Breakout run also needs `--events` (CSV `timestamp`), `--observed-spreads` (CSV `timestamp,spread`) and `--maximum-underlying-spread`. End-of-Day Breakout also needs `--session-schedule` (CSV `date,close`, with an offset-aware close timestamp). The browser lab currently reports an explicit HOLD for either event or session data because it does not import those extra files; use the Python runner for them.

The report keeps chart interval, expected holding period and option days to expiry separate. **Signal frequency** reports the count across eligible calendar sessions. It also counts signals that became simulated options entries, including entries whose exit could not be priced. Win rate uses only closed, priced trades after option spread and fees and includes its sample size. Fit sorting never reads win rate.
