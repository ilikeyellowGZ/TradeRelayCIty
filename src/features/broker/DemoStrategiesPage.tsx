import { useEffect, useState, type FormEvent } from 'react'
import { Bot, Check, ShieldCheck, Sparkles } from 'lucide-react'
import { rankStrategies, strategyCatalog, timeframeFit, type ChartInterval } from './strategyCatalog'
import { ResearchSelectionFlow } from './ResearchSelectionFlow'
import { LiveRiskPage } from './LiveRiskPage'
import './broker.css'

type Config = { type: 'sweep_fvg_v1'; symbol: 'EURUSD'; sweepLookback: number; displacementAtr: number; minGapAtr: number; rewardRisk: number }
type Account = { id: string; name: string | null; broker: string; server: string; login: string; environment: 'DEMO' | 'LIVE'; observedAt: string | null; stale: boolean; demoDailyEntryLimit: number | null }
type Strategy = { id: string; name: string; config: Config; active: boolean; updatedAt: number }
const initial: Config = { type: 'sweep_fvg_v1', symbol: 'EURUSD', sweepLookback: 8, displacementAtr: 1.2, minGapAtr: 0.1, rewardRisk: 2 }
type ResearchReport = { strategy_id: string; timeframe: string; mode: 'SIMULATED'; summary: { signals: number; eligible_sessions: number; simulated_options_trades: number; win_rate: number | null; win_rate_sample_size: number } }

async function json<T>(response: Response): Promise<T> {
  const value = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(value.error || `Request failed (${response.status}).`)
  return value
}

function DemoEntryLimit({ accountId, savedLimit, onSave }: { accountId: string; savedLimit: number; onSave: (limit: number) => void }) {
  const [draftLimit, setDraftLimit] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const limit = draftLimit ?? savedLimit

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || limit === savedLimit) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await json<{ dailyEntryLimit: number }>(await fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/demo-entry-limit`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dailyEntryLimit: limit }),
      }))
      onSave(result.dailyEntryLimit)
      setDraftLimit(null)
      setNotice(`Daily DEMO entry limit saved at ${result.dailyEntryLimit} per UTC day.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the DEMO entry limit.')
    } finally {
      setSaving(false)
    }
  }

  return <form className="panel strategy-editor" onSubmit={save} aria-labelledby="demo-entry-limit-title">
    <div className="broker-panel-heading"><h2 id="demo-entry-limit-title">DEMO entry limit</h2><ShieldCheck size={22} aria-hidden="true" /></div>
    <div className="strategy-account">
      <label htmlFor="demo-entry-limit">Maximum DEMO entries per UTC day</label>
      <small id="demo-entry-limit-hint" className="field-hint">[Changes how many new entries the armed Windows connector allows on this DEMO account before midnight UTC. Manual entries count toward this limit.]</small>
      <select id="demo-entry-limit" aria-describedby="demo-entry-limit-hint" value={limit} disabled={saving} onChange={(event) => { setDraftLimit(Number(event.target.value)); setNotice(''); setError('') }}>
        {[1, 2, 3, 4, 5].map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </div>
    <p className="strategy-help">The updated Windows connector reads this setting each cycle. Arm it separately. It allows one open position at a time and checks each setup before an entry.</p>
    <button className="pill-button pill-button--primary" type="submit" disabled={saving || limit === savedLimit}>{saving ? 'Saving…' : 'Save DEMO entry limit'}</button>
    {notice && <p className="strategy-notice" role="status"><Check size={18} aria-hidden="true" />{notice}</p>}
    {error && <p className="broker-error" role="alert">{error}</p>}
  </form>
}

export function DemoStrategiesPage({ selectedResearchStrategy, onResearchStrategyChange }: { selectedResearchStrategy?: string; onResearchStrategyChange?: (id: string) => void } = {}) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountId, setAccountId] = useState('')
  const [tradingAccountId, setTradingAccountId] = useState('')
  const [strategies, setStrategies] = useState<Strategy[]>([])
  const [name, setName] = useState('EURUSD sweep and FVG')
  const [config, setConfig] = useState<Config>(initial)
  const [description, setDescription] = useState('')
  const [draftExplanation, setDraftExplanation] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [chartInterval, setChartInterval] = useState<ChartInterval>('H1')
  const [catalogSort, setCatalogSort] = useState<'fit' | 'complexity'>('fit')
  const [compatibleOnly, setCompatibleOnly] = useState(false)
  const [researchStrategy, setResearchStrategy] = useState('hold')
  const [pendingResearchStrategyId, setPendingResearchStrategyId] = useState<string | null>(null)
  const [researchReport, setResearchReport] = useState<ResearchReport | null>(null)
  const [reportError, setReportError] = useState('')
  useEffect(() => { if (selectedResearchStrategy !== undefined) setResearchStrategy(selectedResearchStrategy) }, [selectedResearchStrategy])

  async function refresh(id: string) {
    const result = await json<{ strategies: Strategy[] }>(await fetch(`/api/broker/accounts/${encodeURIComponent(id)}/strategies`, { cache: 'no-store' }))
    setStrategies(result.strategies)
  }
  useEffect(() => {
    let alive = true
    void fetch('/api/broker/accounts', { cache: 'no-store' }).then((response) => json<{ accounts: Account[] }>(response)).then((result) => {
      if (!alive) return
      const demos = result.accounts.filter((account) => account.environment === 'DEMO')
      setAccounts(result.accounts)
      setAccountId(demos[0]?.id ?? '')
      setTradingAccountId(demos[0]?.id ?? result.accounts[0]?.id ?? '')
    }).catch((cause) => { if (alive) setError(cause instanceof Error ? cause.message : 'Accounts unavailable.') }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [])
  useEffect(() => {
    if (!accountId) { setStrategies([]); return }
    let alive = true
    void fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/strategies`, { cache: 'no-store' }).then((response) => json<{ strategies: Strategy[] }>(response)).then((result) => { if (alive) setStrategies(result.strategies) }).catch((cause) => { if (alive) setError(cause instanceof Error ? cause.message : 'Strategies unavailable.') })
    return () => { alive = false }
  }, [accountId])

  async function act(action: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('')
    try { await action(); await refresh(accountId) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Strategy request failed.') }
    finally { setBusy(false) }
  }
  const update = (key: keyof Config, value: string) => setConfig((previous) => ({ ...previous, [key]: Number(value) }))
  const demoAccounts = accounts.filter((account) => account.environment === 'DEMO')
  const liveAccounts = accounts.filter((account) => account.environment === 'LIVE')
  const tradingAccount = accounts.find((account) => account.id === tradingAccountId)
  const liveSelected = tradingAccount?.environment === 'LIVE'
  const rankedCatalog = rankStrategies(strategyCatalog, chartInterval, catalogSort).filter((strategy) => !compatibleOnly || timeframeFit(strategy, chartInterval) !== 'Unavailable')
  const chosen = strategyCatalog.find((strategy) => strategy.backtestId === researchStrategy)
  const matchedReport = researchReport?.strategy_id === researchStrategy && researchReport.timeframe === chartInterval ? researchReport : null
  const selectResearch = (id: string) => {
    setResearchStrategy(id)
    const selected = strategyCatalog.find((item) => item.backtestId === id)
    if (selected) setChartInterval(selected.timeframe)
    onResearchStrategyChange?.(id)
  }
  async function importResearchReport(file: File | undefined) {
    setReportError('')
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as ResearchReport & { strategyId?: string; summary: ResearchReport['summary'] & { eligibleSessions?: number; simulatedOptionsTrades?: number; winRate?: number | null; winRateSampleSize?: number } }
      const value: ResearchReport = parsed.strategyId ? { strategy_id: parsed.strategyId, timeframe: parsed.timeframe, mode: parsed.mode, summary: { signals: parsed.summary.signals, eligible_sessions: parsed.summary.eligibleSessions ?? -1, simulated_options_trades: parsed.summary.simulatedOptionsTrades ?? -1, win_rate: parsed.summary.winRate ?? null, win_rate_sample_size: parsed.summary.winRateSampleSize ?? -1 } } : parsed
      const counts = value.summary
      if (value.mode !== 'SIMULATED' || !strategyCatalog.some((item) => item.backtestId === value.strategy_id) || !['M1', 'M5', 'M15', 'H1', 'H4', 'D1'].includes(value.timeframe) || !counts || ![counts.signals, counts.eligible_sessions, counts.simulated_options_trades, counts.win_rate_sample_size].every((count) => Number.isInteger(count) && count >= 0) || (counts.win_rate !== null && (typeof counts.win_rate !== 'number' || counts.win_rate < 0 || counts.win_rate > 1))) throw new Error('Choose a simulated listed-options backtest report with signal and trade counts.')
      setResearchReport(value)
    } catch (cause) { setResearchReport(null); setReportError(cause instanceof Error ? cause.message : 'Could not read the report.') }
  }
  const fields: { key: 'sweepLookback' | 'displacementAtr' | 'minGapAtr' | 'rewardRisk'; label: string; help: string; min: number; max: number; step: number }[] = [
    { key: 'sweepLookback', label: 'Sweep window', help: 'How many recent 15-minute candles to check for a price sweep.', min: 4, max: 16, step: 1 },
    { key: 'displacementAtr', label: 'Displacement strength', help: 'How strong the move after a sweep must be. Higher means fewer signals.', min: 0.8, max: 2, step: 0.1 },
    { key: 'minGapAtr', label: 'Fair value gap size', help: 'The smallest price gap to accept. Higher means fewer signals.', min: 0.05, max: 0.3, step: 0.01 },
    { key: 'rewardRisk', label: 'Reward to risk', help: 'How far the target is from entry compared with the stop. 2 means twice as far.', min: 1.5, max: 3, step: 0.1 },
  ]

  return <section className="broker-page strategy-page" aria-labelledby="strategy-title">
    <div className="page-intro page-intro--simple broker-intro"><div><div className="overline"><span className="overline-line" />STRATEGY REVIEW</div><h1 id="strategy-title">Bots &amp; Strategies<span className="title-period">.</span></h1><p className="page-subtitle">{liveSelected ? 'Review the selected LIVE account and its readiness and loss limit. Broker orders are still unavailable.' : 'Review a strategy for a paired DEMO account, test historical options data, or save a EURUSD draft.'}</p></div></div>
    <div className="broker-state-note" role="note"><ShieldCheck size={19} /><span>MT5 snapshot sync is read only. Selecting a draft does not place an order. Arm the Windows connector for guarded EURUSD DEMO entries. Listed-options trades remain simulated. Live entries remain disabled.</span></div>
    {accounts.length > 0 && <label className="strategy-account">Trading account<small className="field-hint">[Choose the account whose strategies and risk settings you want to view.]</small><select aria-label="Trading account" aria-description="Choose the account whose strategies and risk settings you want to view." value={tradingAccountId} onChange={(event) => { const selected = accounts.find((item) => item.id === event.target.value); setTradingAccountId(event.target.value); setPendingResearchStrategyId(null); if (selected?.environment === 'DEMO') setAccountId(selected.id) }}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.environment} · {account.name ? `${account.name} · ` : ''}{account.broker} · {account.server} · {account.login}</option>)}</select></label>}
    {tradingAccount?.environment !== 'LIVE' && <ResearchSelectionFlow accounts={demoAccounts} accountId={accountId} onAccountChange={(id) => { setAccountId(id); setTradingAccountId(id) }} pendingStrategyId={pendingResearchStrategyId} onDismiss={() => setPendingResearchStrategyId(null)} />}
    <section className="panel strategy-catalog" aria-labelledby="strategy-library-title">
      <div className="broker-panel-heading"><div><span className="eyebrow">RULE DEFINITIONS</span><h2 id="strategy-library-title">Strategy library</h2></div><span className="broker-count">{strategyCatalog.length}</span></div>
      <p>Choose a research setup to review for a DEMO account or test it with historical options CSV files. Stored EURUSD DEMO drafts remain separate; neither action places an order.{liveSelected ? ' Select a DEMO account above to review a setup on that account.' : ''}</p>
      {!loading && demoAccounts.length === 0 && <p>Pair and sync a DEMO account in Accounts to enable Review on account.</p>}
      <div className="strategy-research-controls">
        <label>Chart interval<small className="field-hint">[Choose the candle length you want to compare with these strategies.]</small><select aria-label="Chart interval" aria-description="Choose the candle length you want to compare with these strategies." value={chartInterval} onChange={(event) => setChartInterval(event.target.value as ChartInterval)}>{(['M1', 'M5', 'M15', 'H1', 'H4', 'D1'] as const).map((interval) => <option key={interval}>{interval}</option>)}</select></label>
        <label>Sort strategies<small className="field-hint">[Choose whether to list the best match or simplest rules first.]</small><select aria-label="Sort strategies" aria-description="Choose whether to list the best match or simplest rules first." value={catalogSort} onChange={(event) => setCatalogSort(event.target.value as 'fit' | 'complexity')}><option value="fit">Best timeframe fit</option><option value="complexity">Least complex</option></select></label>
        <label className="strategy-research-check"><input aria-label="Show compatible intervals only" aria-description="Hide strategies that do not support the chosen candle length." type="checkbox" checked={compatibleOnly} onChange={(event) => setCompatibleOnly(event.target.checked)} /><span>Show compatible intervals only<small className="field-hint">[Hide strategies that do not support the chosen candle length.]</small></span></label>
      </div>
      <div className="strategy-hold"><div><strong>HOLD</strong><span>Default baseline · no directional signal</span></div><button type="button" aria-pressed={researchStrategy === 'hold'} onClick={() => selectResearch('hold')}>Select HOLD</button></div>
      <p className="strategy-catalog-conventions">Chart interval, expected holding period, and option days to expiry are separate. Every options entry needs fresh bid/ask quotes, a spread cap, fees, expiry cutoff, and a contract risk check.</p>
      <div className="strategy-catalog-list">{rankedCatalog.map((strategy) => { const fit = timeframeFit(strategy, chartInterval); const missing = fit === 'Unavailable' ? `Requires ${[strategy.timeframe, ...strategy.supported].join(' or ')} candles; selected ${chartInterval}.` : strategy.id === 'news-breakout' ? 'Historical event timestamps and options quotes required.' : strategy.id === 'end-of-day-breakout' ? 'Session schedule and options quotes required.' : 'Historical options bid/ask quotes required for simulation.'; return <div className="strategy-catalog-item" key={strategy.id}><details>
        <summary><span className="strategy-catalog-name">{strategy.name}</span><span className="strategy-catalog-timeframe">{strategy.timeframe} · complexity {strategy.complexity}/5</span><span className={fit === 'Unavailable' ? 'strategy-draft' : 'strategy-active'}>{fit}</span></summary>
        <p className="strategy-availability">{missing}</p>
        <dl>
          <div><dt>Chart intervals</dt><dd>Primary {strategy.timeframe}; supported {strategy.supported.length ? strategy.supported.join(', ') : 'none'}</dd></div>
          <div><dt>Expected holding</dt><dd>{strategy.holdingPeriod}</dd></div>
          <div><dt>Option expiry</dt><dd>Configured in the backtester, separate from chart interval and holding period.</dd></div>
          <div><dt>Signal</dt><dd>{strategy.signal}</dd></div>
          <div><dt>Stop</dt><dd>{strategy.stop}</dd></div>
          <div><dt>Exit</dt><dd>{strategy.exit}</dd></div>
          <div><dt>Required data</dt><dd>{strategy.requirements}</dd></div>
          <div><dt>Stored defaults</dt><dd>{strategy.defaults}</dd></div>
        </dl>
        <button type="button" className="strategy-research-select" aria-pressed={researchStrategy === strategy.backtestId} onClick={() => selectResearch(strategy.backtestId)}>Select for backtest</button>
      </details><button type="button" className="strategy-account-review-button" disabled={demoAccounts.length === 0 || liveSelected} onClick={() => setPendingResearchStrategyId(strategy.backtestId)}>Review on account</button></div> })}</div>
      <div className="strategy-research-summary" role="status"><strong>Selected for backtest: {chosen?.name ?? 'HOLD'}</strong><span>Chart interval: {chartInterval} · Expected holding: {chosen?.holdingPeriod ?? 'None'} · Option days to expiry: set in backtester</span><span>Backtester ID: {researchStrategy}</span><a href="#options-research-title">Open options lab</a></div>
      <label className="strategy-report-import">Import simulated backtest report (JSON)<small className="field-hint">[Choose a saved JSON report to show its simulated results here.]</small><input aria-label="Import simulated backtest report (JSON)" aria-description="Choose a saved JSON report to show its simulated results here." type="file" accept=".json,application/json" onChange={(event) => void importResearchReport(event.target.files?.[0])} /></label>
      {reportError && <p role="alert">{reportError}</p>}
      {matchedReport ? <div className="strategy-research-summary"><strong>Signal frequency: {matchedReport.summary.signals} signals across {matchedReport.summary.eligible_sessions} eligible sessions</strong><span>{matchedReport.summary.simulated_options_trades} signals became simulated options trades.</span>{matchedReport.summary.win_rate !== null && <span>Win rate after costs: {(matchedReport.summary.win_rate * 100).toFixed(1)}% across {matchedReport.summary.win_rate_sample_size} closed, priced trades.</span>}</div> : <p>Signal frequency appears after importing a matching simulated backtest report. No historical result is assumed.</p>}
    </section>
    {error && <p className="broker-error" role="alert">{error}</p>}
    {notice && <p className="strategy-notice" role="status"><Check size={18} />{notice}</p>}
    {liveAccounts.length > 0 && <article className="panel broker-panel" aria-label="Live account readiness"><div className="broker-panel-heading"><div><span className="eyebrow">LIVE ACCOUNT STATUS</span><h2>Live accounts are read only</h2></div><ShieldCheck size={22} aria-hidden="true" /></div><p>These accounts can sync snapshots. Automatic live orders are unavailable until the demo order flow and each live account's broker settings pass validation.</p><ul className="broker-device-list">{liveAccounts.map((account) => <li key={account.id}><div><strong>{account.name || `${account.broker} · ${account.server}`}</strong><span>{account.broker} · {account.server} · LIVE · Login {account.login}</span><small>{account.observedAt ? `${account.stale ? 'Stale snapshot' : 'Last snapshot'} · ${new Date(account.observedAt).toLocaleString()}` : 'Waiting for a snapshot'}</small></div></li>)}</ul></article>}
    {liveSelected && tradingAccount ? <LiveRiskPage selectedAccountId={tradingAccount.id} /> : loading ? <p>Loading paired accounts…</p> : demoAccounts.length === 0 ? <article className="panel broker-panel"><h2>Pair a DEMO account first</h2><p>Open Accounts, pair the Windows connector, and sync an MT5 DEMO snapshot. Your strategy will then be bound to that account.</p></article> : <>
      {tradingAccount?.environment === 'DEMO' && <DemoEntryLimit key={tradingAccount.id} accountId={tradingAccount.id} savedLimit={tradingAccount.demoDailyEntryLimit ?? 1} onSave={(value) => setAccounts((previous) => previous.map((account) => account.id === tradingAccount.id ? { ...account, demoDailyEntryLimit: value } : account))} />}
      <div className="strategy-grid">
        <div className="panel strategy-ai"><div className="broker-panel-heading"><div><span className="eyebrow">AI ASSISTED DRAFT</span><h2>Describe your setup</h2></div><Sparkles size={22} aria-hidden="true" /></div><p>Describe how selective you want the EURUSD sweep and FVG setup to be. AI can suggest settings for this template; it cannot add new indicators or trade directly.</p><label htmlFor="strategy-description">Your strategy idea<small className="field-hint">[Describe the changes you want in at least 20 characters. AI will suggest settings to review.]</small></label><textarea id="strategy-description" aria-label="Your strategy idea" aria-description="Describe the changes you want in at least 20 characters. AI will suggest settings to review." value={description} onChange={(event) => setDescription(event.target.value)} minLength={20} maxLength={1000} rows={4} placeholder="For EURUSD demo, use a stronger displacement candle and a wider fair value gap, with a 2:1 target." /><button type="button" className="pill-button pill-button--secondary" disabled={busy || description.trim().length < 20} onClick={() => void act(async () => { const draft = await json<{ name: string; config: Config; explanation: string; provider: string }>(await fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/strategies/draft`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description }) })); setName(draft.name); setConfig(draft.config); setDraftExplanation(draft.explanation); setNotice('AI draft loaded into the editor. Review it, save it, then select it for the DEMO bot.') })}>{busy ? 'Drafting…' : 'Draft with AI'}</button>{draftExplanation && <p className="strategy-ai-explanation">{draftExplanation}</p>}</div>
        <form className="panel strategy-editor" onSubmit={(event) => { event.preventDefault(); void act(async () => {
          await json(await fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/strategies`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, config }) }))
          setNotice('Strategy saved as a draft. Select it below for the DEMO bot; arm the connector separately before an order can be sent.')
        }) }}>
          <div className="broker-panel-heading"><div><span className="eyebrow">CLOSED BAR RULES</span><h2>Create a strategy</h2></div><Bot size={22} aria-hidden="true" /></div>
          <p className="strategy-help">EURUSD · M15 entry · H1 trend. These sweep, displacement, and fair value gap settings are used only by the separately armed local DEMO bot.</p>
          <label>Strategy name<small className="field-hint">[Give this saved setup a name you will recognize.]</small><input aria-label="Strategy name" aria-description="Give this saved setup a name you will recognize." value={name} onChange={(event) => setName(event.target.value)} minLength={3} maxLength={60} required /></label>
          <div className="strategy-fields">{fields.map((field) => <label key={field.key}>{field.label}<small className="field-hint">[{field.help}]</small><input aria-label={field.label} aria-description={field.help} type="number" value={config[field.key]} min={field.min} max={field.max} step={field.step} onChange={(event) => update(field.key, event.target.value)} required /></label>)}</div>
          <button className="pill-button pill-button--primary" disabled={busy} type="submit">{busy ? 'Saving…' : 'Save strategy draft'}</button>
        </form>
        <div className="panel strategy-list"><div className="broker-panel-heading"><div><span className="eyebrow">ACCOUNT SETUPS</span><h2>Saved strategies</h2></div><span className="broker-count">{strategies.length}</span></div>
          {strategies.length === 0 ? <p>No strategies yet. Save one, then select it for the DEMO bot.</p> : <ul>{strategies.map((strategy) => <li key={strategy.id}><div><strong>{strategy.name}</strong><small>EURUSD · sweep {strategy.config.sweepLookback} bars · {strategy.config.rewardRisk}:1 target</small><span className={strategy.active ? 'strategy-active' : 'strategy-draft'}>{strategy.active ? 'Selected DEMO draft · connector arm required' : 'Draft'}</span></div><div className="strategy-actions"><button type="button" disabled={busy} onClick={() => { setName(strategy.name + ' copy'); setConfig(strategy.config) }}>Use settings</button>{strategy.active ? <button type="button" disabled={busy} onClick={() => void act(async () => { await json(await fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/strategies/deactivate`, { method: 'POST' })); setNotice('Strategy deactivated. The connector has no selected DEMO setup to trade.') })}>Deselect</button> : <button type="button" disabled={busy} onClick={() => void act(async () => { await json(await fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/strategies/${encodeURIComponent(strategy.id)}/activate`, { method: 'POST' })); setNotice(`${strategy.name} is selected for this DEMO account. Arm the connector separately before an order can be sent.`) })}>Select draft</button>}</div></li>)}</ul>}
        </div>
      </div>
      <div className="broker-state-note"><Sparkles size={19} /><span>AI can suggest bounded EURUSD draft settings for your review. The local DEMO bot still requires a selected setup, an armed connector, and broker checks before any entry.</span></div>
    </>}
  </section>
}
