import { useEffect, useState, type FormEvent } from 'react'
import { Download, FlaskConical, ShieldCheck } from 'lucide-react'
import { defaultOptionRules, parseCandles, parseQuotes, runOptionsResearch, strategyDefinitions, type OptionRules, type Parameters, type ResearchReport, type ResearchStrategyId, type Timeframe } from './optionsResearch'
import { strategyCatalog } from './strategyCatalog'
import './options-research.css'

const choices: ResearchStrategyId[] = ['hold', ...strategyCatalog.map((strategy) => strategy.backtestId as ResearchStrategyId), 'ict_baseline_v1']
const ruleFields: { key: keyof OptionRules; label: string; hint: string; min: number; step: number }[] = [
  { key: 'minimumDte', label: 'Minimum days to expiry', hint: 'Shortest time an option may have left before it expires.', min: 0, step: 1 },
  { key: 'maximumDte', label: 'Maximum days to expiry', hint: 'Longest time an option may have left before it expires.', min: 1, step: 1 },
  { key: 'maximumSpread', label: 'Maximum bid–ask spread', hint: 'Largest allowed gap between the buy and sell prices.', min: 0, step: .01 },
  { key: 'maximumPremiumRisk', label: 'Maximum premium risk ($)', hint: 'Most the simulation may spend on an option trade, in dollars.', min: .01, step: .01 },
  { key: 'quantity', label: 'Contract quantity', hint: 'Number of option contracts to simulate per trade.', min: 1, step: 1 },
  { key: 'feePerContractSide', label: 'Fee per contract per side ($)', hint: 'Dollar fee charged for each contract when buying and again when selling.', min: 0, step: .01 },
  { key: 'slippagePerSide', label: 'Premium slippage per side', hint: 'Extra price cost to assume when buying and when selling.', min: 0, step: .01 },
  { key: 'maximumQuoteAgeSeconds', label: 'Maximum quote age (seconds)', hint: 'Oldest option price the simulation may use.', min: 1, step: 1 },
  { key: 'exitCutoffDays', label: 'Exit days before expiry', hint: 'Close a simulated trade this many days before expiry.', min: 0, step: 1 },
  { key: 'startingEquity', label: 'Simulated starting equity ($)', hint: 'Dollar amount the practice account starts with.', min: .01, step: .01 },
]

const parameterHints: Record<string, string> = {
  proximity_atr: 'How close price must come to the average line before a pullback counts.',
  stop_buffer_atr: 'Extra space to add beyond the stop price. Higher means a wider stop.',
  reward_risk: 'How far the target is compared with the stop. 2 means twice as far.',
  slope_bars: 'How many candles to use when checking the average line’s direction.',
  wick_body_ratio: 'How much longer a candle’s thin tail must be than its main body.',
  lookback: 'How many earlier candles to check for a price level.',
  touches: 'How many separate times price must touch that level.',
  tolerance_atr: 'How close a touch must be to the price level.',
  breakout_atr: 'How far price must move beyond the level to count as a breakout.',
  minimum_body_fraction: 'How much of the candle must be its main body rather than its thin tails.',
  retest_bars: 'How many candles the strategy waits for price to revisit the level.',
  rsi_period: 'How many candles to use for the RSI strength reading.',
  minimum_pivot_gap: 'Fewest candles allowed between two price turning points.',
  maximum_pivot_gap: 'Most candles allowed between two price turning points.',
  minimum_rsi_difference: 'Smallest change in RSI needed to count as a difference.',
  confirmation_bars: 'How many candles the strategy waits for a confirming move.',
}

export function OptionsResearchPage({ selectedStrategy, onStrategyChange }: { selectedStrategy?: ResearchStrategyId; onStrategyChange?: (id: ResearchStrategyId) => void } = {}) {
  const [strategyId, setStrategyId] = useState<ResearchStrategyId>('hold')
  const [timeframe, setTimeframe] = useState<Timeframe>('M15')
  const [symbol, setSymbol] = useState('')
  const [parameters, setParameters] = useState<Parameters>({})
  const [rules, setRules] = useState<OptionRules>(defaultOptionRules)
  const [candlesFile, setCandlesFile] = useState<File | null>(null)
  const [higherFile, setHigherFile] = useState<File | null>(null)
  const [chainFile, setChainFile] = useState<File | null>(null)
  const [report, setReport] = useState<ResearchReport | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const definition = strategyId === 'hold' ? null : strategyDefinitions[strategyId]
  const selectedMetadata = strategyCatalog.find((item) => item.backtestId === strategyId)
  const selectStrategy = (next: ResearchStrategyId) => { setStrategyId(next); onStrategyChange?.(next); setReport(null); setError(''); if (next !== 'hold') { setTimeframe(strategyDefinitions[next].timeframes[0]); setParameters({}) } }
  useEffect(() => { if (selectedStrategy === undefined) return; setStrategyId(selectedStrategy); setReport(null); setError(''); if (selectedStrategy !== 'hold') { setTimeframe(strategyDefinitions[selectedStrategy].timeframes[0]); setParameters({}) } }, [selectedStrategy])
  const updateRule = (key: keyof OptionRules, value: string) => setRules((previous) => ({ ...previous, [key]: Number(value) }))
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setReport(null); setBusy(true)
    try {
      if (!candlesFile || !chainFile) throw new Error('Import underlying candles and an options-chain CSV first.')
      if (strategyId === 'ict_baseline_v1' && !higherFile) throw new Error('The ICT baseline also needs closed H1 candles.')
      const [candles, quotes, higherCandles] = await Promise.all([candlesFile.text().then(parseCandles), chainFile.text().then(parseQuotes), higherFile?.text().then(parseCandles)])
      setReport(runOptionsResearch({ strategyId, timeframe, symbol: symbol.trim(), candles, quotes, higherCandles, parameters, rules }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not run the backtest.') }
    finally { setBusy(false) }
  }
  function download() { if (!report) return; const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `${report.strategyId}-${report.symbol}-research.json`; link.click(); URL.revokeObjectURL(link.href) }
  return <section className="broker-page options-research" aria-labelledby="options-research-title">
    <div className="page-intro page-intro--simple broker-intro"><div><div className="overline"><span className="overline-line" />SIMULATED RESEARCH</div><h1 id="options-research-title">Options strategy lab<span className="title-period">.</span></h1><p className="page-subtitle">Replay one underlying setup against historical options quotes. Every trade stays in this browser session.</p></div></div>
    <div className="broker-state-note" role="note"><ShieldCheck size={19} /><span>HOLD is the default. CSV files are processed locally in this page. MT5 remains a read-only snapshot source for this lab; no order is sent to a broker.</span></div>
    <form className="panel options-form" onSubmit={(event) => void run(event)}>
      <div className="broker-panel-heading"><div><span className="eyebrow">ONE SETUP PER RUN</span><h2>Strategy and data</h2></div><FlaskConical size={22} aria-hidden="true" /></div>
      <div className="options-fields">
        <label>Strategy<small className="field-hint">[Choose the rules to test. HOLD runs no trades.]</small><select aria-label="Strategy" aria-description="Choose the rules to test. HOLD runs no trades." value={strategyId} onChange={(event) => selectStrategy(event.target.value as ResearchStrategyId)}>{choices.map((id) => <option key={id} value={id}>{id === 'hold' ? 'HOLD' : `${strategyDefinitions[id].name} · v${strategyDefinitions[id].version}`}</option>)}</select></label>
        <label>Chart interval<small className="field-hint">[Choose how long each price candle lasts.]</small><select aria-label="Chart interval" aria-description="Choose how long each price candle lasts." value={timeframe} onChange={(event) => setTimeframe(event.target.value as Timeframe)} disabled={!definition}>{definition?.timeframes.map((value) => <option key={value} value={value}>{value}</option>) ?? <option value="M15">Select a strategy</option>}</select></label>
        <label>Underlying symbol<small className="field-hint">[Enter the exact market symbol used in both uploaded files.]</small><input aria-label="Underlying symbol" aria-description="Enter the exact market symbol used in both uploaded files." value={symbol} onChange={(event) => setSymbol(event.target.value)} maxLength={32} placeholder="Exact symbol in both files" required={strategyId !== 'hold'} /></label>
        <label>Closed underlying candles CSV<small className="field-hint">[Upload a CSV file of past completed price candles for the market.]</small><input aria-label="Closed underlying candles CSV" aria-description="Upload a CSV file of past completed price candles for the market." type="file" accept=".csv,text/csv" onChange={(event) => setCandlesFile(event.target.files?.[0] ?? null)} required={strategyId !== 'hold'} /></label>
        {strategyId === 'ict_baseline_v1' && <label>Closed H1 context CSV<small className="field-hint">[Upload a CSV file of completed 1-hour candles for the same market.]</small><input aria-label="Closed H1 context CSV" aria-description="Upload a CSV file of completed 1-hour candles for the same market." type="file" accept=".csv,text/csv" onChange={(event) => setHigherFile(event.target.files?.[0] ?? null)} required /></label>}
        <label>Historical options chain CSV<small className="field-hint">[Upload a CSV file of past option prices for the same market.]</small><input aria-label="Historical options chain CSV" aria-description="Upload a CSV file of past option prices for the same market." type="file" accept=".csv,text/csv" onChange={(event) => setChainFile(event.target.files?.[0] ?? null)} required={strategyId !== 'hold'} /></label>
      </div>
      {definition && <p className="options-help">Expected holding period: {selectedMetadata?.holdingPeriod ?? 'Until the setup exits'}. Option days to expiry are configured below and do not set the chart interval.</p>}
      <p className="options-help">Candles: <code>timestamp,open,high,low,close</code> with offset-aware close timestamps. Chain: <code>quote_timestamp,underlying_symbol,contract_id,call_put,strike,expiry,bid,ask,contract_multiplier</code>. Expiry uses YYYY-MM-DD. Quotes must cover the decision, next ask, and exit bid.</p>
      {definition && <><h3>Strategy parameters</h3><div className="options-fields">{Object.entries(definition.parameters).map(([key, field]) => <label key={key}>{field.label}<small className="field-hint">[{parameterHints[key]}]</small><input aria-label={field.label} aria-description={parameterHints[key]} type="number" value={parameters[key] ?? field.value} min={field.min} max={field.max} step={field.step} onChange={(event) => setParameters((previous) => ({ ...previous, [key]: Number(event.target.value) }))} required /></label>)}</div></>}
      <h3>Contract selection and risk</h3><div className="options-fields">
        <label>Strike selection<small className="field-hint">[Choose how the option’s set price relates to the market price.]</small><select aria-label="Strike selection" aria-description="Choose how the option’s set price relates to the market price." value={rules.strike} onChange={(event) => setRules((previous) => ({ ...previous, strike: event.target.value as OptionRules['strike'] }))}><option>ATM</option><option>OTM</option><option>ITM</option></select></label>
        {ruleFields.map((field) => <label key={field.key}>{field.label}<small className="field-hint">[{field.hint}]</small><input aria-label={field.label} aria-description={field.hint} type="number" value={rules[field.key]} min={field.min} step={field.step} onChange={(event) => updateRule(field.key, event.target.value)} required /></label>)}
      </div>
      <p className="options-help">Single-leg long calls for bullish signals and long puts for bearish signals. The underlying stop and target close the same contract. Premium paid plus fees must fit the configured cap and the account risk limit.</p>
      <button className="pill-button pill-button--primary" type="submit" disabled={busy || strategyId === 'hold'}>{busy ? 'Replaying…' : 'Run simulated backtest'}</button>
    </form>
    {error && <p className="broker-error" role="alert">{error}</p>}
    {report && <section className="panel options-results" aria-labelledby="options-results-title"><div className="broker-panel-heading"><div><span className="eyebrow">LOCAL RESULTS</span><h2 id="options-results-title">Trade history</h2></div><button className="pill-button pill-button--secondary" type="button" onClick={download}><Download size={16} />Download JSON</button></div>
      <p>{report.strategyId} · Chart interval {report.timeframe} · Option days to expiry {report.optionDaysToExpiry.minimum}–{report.optionDaysToExpiry.maximum} · {report.summary.signalFrequency} · {report.summary.simulatedOptionsTrades} simulated options trades · {report.summary.skipped} skipped · {report.summary.unpriced} unpriced · net ${report.summary.netPnl.toFixed(2)}</p>
      {report.summary.winRate !== null && <p>Win rate after costs: {(report.summary.winRate * 100).toFixed(1)}% across {report.summary.winRateSampleSize} closed, priced trades.</p>}
      {report.decisions.length > 0 && <details><summary>HOLD and setup status ({report.decisions.length})</summary><ul>{report.decisions.map((item, index) => <li key={`${item.time}:${index}`}>{item.time === new Date(0).toISOString() ? '' : `${item.time} · `}{item.reason}</li>)}</ul></details>}
      <div className="options-table-wrap"><table><thead><tr><th>Signal / strategy</th><th>Contract</th><th>Entry</th><th>Exit</th><th>Underlying stop / target</th><th>Net P&amp;L</th><th>Reason</th></tr></thead><tbody>{report.trades.map((trade, index) => <tr key={`${trade.entryTime}:${index}`}><td>{trade.signal} · {strategyDefinitions[trade.strategy as Exclude<ResearchStrategyId, 'hold'>].name}<small>{trade.evidence}</small></td><td>{trade.contract ?? '—'}<small>{trade.kind ?? ''} {trade.strike ?? ''} {trade.expiry ?? ''} · {trade.quantity} × {trade.multiplier ?? '—'}</small></td><td>{trade.entryPremium === null ? '—' : `$${trade.entryPremium.toFixed(2)}`}<small>{trade.entryTime ?? ''}</small></td><td>{trade.exitPremium === null ? trade.status : `$${trade.exitPremium.toFixed(2)}`}<small>{trade.exitTime ?? ''}</small></td><td>{trade.stop.toFixed(5)} / {trade.target?.toFixed(5) ?? '—'}<small>Underlying {trade.underlyingEntry?.toFixed(5) ?? '—'}</small></td><td>{trade.netPnl === null ? 'Unpriced' : `$${trade.netPnl.toFixed(2)}`}<small>Fees ${trade.fees.toFixed(2)}</small></td><td>{trade.reason}</td></tr>)}</tbody></table></div>
      {report.trades.length === 0 && <p>No simulated trades. Review the HOLD reasons and imported history.</p>}
    </section>}
  </section>
}
