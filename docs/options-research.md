# Simulated listed-options research

> This initial four-strategy handover is superseded by [the full selector and CSV research guide](listed-options-research.md).

TradeRelayCity's **Bots & Strategies** page replays one selected strategy in the browser against imported closed underlying candles and historical options quotes. The default is `HOLD`. The research runner has no broker API call. The separate Windows connector can attempt guarded EURUSD DEMO orders only after session arming; its account snapshot sync remains read only and LIVE orders remain disabled.

The four runnable choices are the existing ICT sweep/FVG baseline (`ict_baseline_v1`, v0.1.0), 50 EMA Pullback (`ema50_pullback_v1`, v1.0.0), Breakout and Retest (`breakout_retest_v1`, v1.0.0), and Daily RSI Divergence (`daily_rsi_divergence_v1`, v1.0.0). The three newer setups implement the mechanical rules supplied for this project, inspired by [Andrew Rul's strategy article](https://medium.com/@rul.a/the-best-trading-strategies-i-always-use-in-my-practice-02d66d758e9d). They make no profitability claim.

## Input files

Underlying CSV columns: `timestamp,open,high,low,close`. `timestamp` is the **close time** of a fully closed candle, in ISO 8601 with a UTC offset. Rows must be chronological and match the selected interval: M15 for the EMA pullback, H1 or H4 for retest, D1 for divergence. The ICT baseline also needs a separate H1 CSV with at least 100 closed candles. Keep the exact underlying symbol in the form and options CSV.

Options-chain CSV columns: `quote_timestamp,underlying_symbol,contract_id,call_put,strike,expiry,bid,ask,contract_multiplier`. Quote timestamps also need a UTC offset. `call_put` is `CALL` or `PUT`; `expiry` is `YYYY-MM-DD`. Each contract needs a stable ID and its own positive multiplier. Supply quotes at or before each decision time, the next ask quote after entry decision, and the next bid quote after an underlying exit. A missing exit bid is reported as **unpriced**.

The strategy requires enough closed history for indicators and confirmed pivots, plus one later candle for a possible fill. Minimums with default parameters are 56 M15 candles for EMA pullback, 106 H1/H4 candles for retest, and 35 D1 candles for divergence. Extra history is useful for finding setups. The retest level needs three distinct confirmed swing touches within the previous 100 candles. A pivot becomes eligible only after its two right-hand confirmation candles close.

## Replay rules

- Bullish underlying signals select a long call; bearish signals select a long put. One strategy and one position are processed at a time. Contract selection uses only chain quotes available at the closed-candle decision time.
- The simulated underlying entry uses the next candle's open. The stop and target are checked against underlying candles; if a candle touches both, the stop wins. A fill that puts the stop or target on the wrong side is skipped.
- The contract is entered at the next valid ask and the **same contract** is exited at the next valid bid. Premium slippage and per-contract fees are configurable. Net P&L is `(exit premium − entry premium) × contract multiplier × quantity − total fees`.
- Selection filters use configurable days to expiry, ATM/OTM/ITM strike, maximum spread, maximum premium risk, quote age, and an exit cutoff before expiry. Premium paid plus fees must fit both the configured cap and the simulated account risk limits. Missing, stale, or incompatible data produces a readable HOLD or skip reason.
- The page shows signal evidence, settings, contract, strike, expiry, premiums, stop, target, costs, net P&L, and exit or skip reason. Download JSON to retain the local result.

The Python CSV runner provides the same research path for offline use. From the repository root:

```powershell
$env:PYTHONPATH='connector'
connector/.venv/Scripts/python.exe -m traderelaycity_connector.backtest `
  --strategy ema50_pullback_v1 --timeframe M15 --symbol XYZ `
  --candles .\data\xyz-m15.csv --options-chain .\data\xyz-chain.csv `
  --maximum-premium-risk 250 --starting-equity 100000 `
  --output .\data\xyz-report.json
```

Use `--strategy breakout_retest_v1 --timeframe H1` (or H4) or `--strategy daily_rsi_divergence_v1 --timeframe D1` for the other setups. Pass `--settings` as a JSON object of strategy parameters, and `--h1` for the ICT baseline. Run `--help` for all option selection and cost flags. Do not pass a broker credential or MT5 endpoint; this runner accepts CSV files only.
