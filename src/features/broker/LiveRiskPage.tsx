import { useEffect, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import './broker.css'

type LiveAccount = { id: string; name: string | null; broker: string; server: string; login: string; environment: 'LIVE'; currency: string; equity: number | null; observedAt: string | null }
type LiveControls = { enabled: boolean; paused: boolean; maxRiskBps: number; maxDailyLossBps: number; maxDrawdownBps: number; maxRiskAmountCents: number | null }
type LiveState = { account: LiveAccount; controls: LiveControls; readiness: { ready: boolean; entryEnabled: boolean; reasons: string[] } }
type LimitKey = 'maxRiskBps' | 'maxDailyLossBps' | 'maxDrawdownBps'
const limitFields: { key: LimitKey; label: string; hint: string; ceiling: number }[] = [
  { key: 'maxRiskBps', label: 'Maximum risk per trade (basis points)', hint: 'Set the most one trade may lose. 100 basis points = 1% of account value.', ceiling: 50 },
  { key: 'maxDailyLossBps', label: 'Maximum daily loss (basis points)', hint: 'Set the most the account may lose in one day. 100 basis points = 1%.', ceiling: 200 },
  { key: 'maxDrawdownBps', label: 'Maximum drawdown (basis points)', hint: 'Set the largest drop allowed from the account’s peak value. 100 basis points = 1%.', ceiling: 1000 },
]

async function readJson<T>(response: Response): Promise<T> {
  const data = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`)
  return data
}

export function LiveRiskPage({ selectedAccountId }: { selectedAccountId?: string } = {}) {
  const [accounts, setAccounts] = useState<LiveAccount[]>([])
  const [accountId, setAccountId] = useState('')
  const [state, setState] = useState<LiveState | null>(null)
  const [limits, setLimits] = useState<Record<LimitKey, string>>({ maxRiskBps: '50', maxDailyLossBps: '200', maxDrawdownBps: '1000' })
  const [riskAmount, setRiskAmount] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let cancelled = false
    async function loadAccounts() {
      try {
        const data = await readJson<{ accounts: LiveAccount[] }>(await fetch('/api/broker/accounts', { cache: 'no-store' }))
        if (!cancelled) {
          const live = data.accounts.filter((account) => account.environment === 'LIVE')
          setAccounts(live)
          setAccountId((current) => selectedAccountId ? live.some((account) => account.id === selectedAccountId) ? selectedAccountId : '' : live.some((account) => account.id === current) ? current : live[0]?.id ?? '')
          setError(selectedAccountId && !live.some((account) => account.id === selectedAccountId) ? 'Selected LIVE account is no longer paired. Refresh Trading.' : '')
        }
      } catch (cause) { if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not load broker accounts.') }
      finally { if (!cancelled) setLoading(false) }
    }
    void loadAccounts()
    return () => { cancelled = true }
  }, [selectedAccountId])

  useEffect(() => {
    if (!accountId) { setState(null); return }
    let cancelled = false
    let initialized = false
    async function loadState() {
      try {
        const data = await readJson<LiveState>(await fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/live-controls`, { cache: 'no-store' }))
        if (!cancelled) {
          setState(data)
          if (!initialized) {
            setLimits({ maxRiskBps: String(data.controls.maxRiskBps), maxDailyLossBps: String(data.controls.maxDailyLossBps), maxDrawdownBps: String(data.controls.maxDrawdownBps) })
            setRiskAmount(data.controls.maxRiskAmountCents == null ? '' : (data.controls.maxRiskAmountCents / 100).toFixed(2))
            initialized = true
          }
          setError('')
        }
      } catch (cause) { if (!cancelled) { setState(null); setError(cause instanceof Error ? cause.message : 'Could not load LIVE controls.') } }
    }
    setState(null)
    setConfirmation('')
    setNotice('')
    void loadState()
    const timer = window.setInterval(() => void loadState(), 15_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [accountId])

  async function saveRiskAmount() {
    if (!state || busy) return
    if (!/^(?:0\.(?:0[1-9]|[1-9]\d?)|[1-9]\d{0,5}(?:\.\d{1,2})?)$/.test(riskAmount)) { setError('Enter a positive amount with at most two decimals.'); return }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const data = await readJson<LiveState>(await fetch(`/api/broker/accounts/${encodeURIComponent(state.account.id)}/live-risk-amount`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount: riskAmount }),
      }))
      setState(data)
      setRiskAmount(((data.controls.maxRiskAmountCents ?? 0) / 100).toFixed(2))
      setNotice('Maximum loss amount saved for this LIVE account.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save maximum loss amount.') }
    finally { setBusy(false) }
  }

  async function mutate(action: 'save' | 'enable' | 'pause' | 'resume' | 'disable') {
    if (!state || busy) return
    let body: Record<string, string | number> | undefined
    if (action === 'save') {
      const parsed = Object.fromEntries(limitFields.map(({ key }) => [key, Number(limits[key])])) as Record<LimitKey, number>
      if (limitFields.some(({ key, ceiling }) => !/^\d+$/.test(limits[key]) || !Number.isSafeInteger(parsed[key]) || parsed[key] < 1 || parsed[key] > ceiling)) {
        setError('Enter whole-number basis points within each listed maximum.')
        return
      }
      body = parsed
    } else if (action === 'enable') {
      if (confirmation !== state.account.login) { setError('Type the exact LIVE login to confirm this account.'); return }
      body = { broker: state.account.broker, server: state.account.server, login: state.account.login }
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const base = `/api/broker/accounts/${encodeURIComponent(state.account.id)}/live-controls`
      const data = await readJson<LiveState>(await fetch(action === 'save' ? base : `${base}/${action}`, {
        method: action === 'save' ? 'PUT' : 'POST',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      }))
      setState(data)
      setLimits({ maxRiskBps: String(data.controls.maxRiskBps), maxDailyLossBps: String(data.controls.maxDailyLossBps), maxDrawdownBps: String(data.controls.maxDrawdownBps) })
      setNotice(action === 'save' ? 'Limits saved. This did not enable trading.' : action === 'pause' ? 'LIVE permission paused.' : action === 'disable' ? 'LIVE permission disabled.' : action === 'resume' ? 'LIVE permission resumed.' : 'LIVE permission enabled for this account. Broker orders remain unavailable in this connector release.')
      if (action === 'enable') setConfirmation('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update LIVE controls.') }
    finally { setBusy(false) }
  }

  return <section className="broker-page live-risk-page" aria-labelledby="live-risk-title">
    <div className="page-intro page-intro--simple broker-intro"><div><div className="overline"><span className="overline-line" />ACCOUNT CONTROLS</div><h1 id="live-risk-title">Risk settings<span className="title-period">.</span></h1><p className="page-subtitle">Set limits and control LIVE permission for each paired MT5 account.</p></div></div>
    <div className="broker-state-note" role="note"><ShieldCheck size={19} /><span>LIVE broker orders remain unavailable in this connector release. Readiness and permission here do not submit an order.</span></div>
    {error && <p className="broker-error" role="alert">{error}</p>}
    {notice && <p className="live-risk-notice" role="status">{notice}</p>}
    {loading ? <div className="panel broker-panel" role="status">Loading LIVE accounts…</div> : accounts.length === 0 ? <div className="panel broker-panel broker-empty"><h2>No paired LIVE account</h2><p>Pair your Windows connector and sync a LIVE MT5 account snapshot to configure its risk settings.</p></div> : <>
      {!selectedAccountId && <label className="live-risk-account-select">LIVE account<small className="field-hint">[Choose which real-money account these limits apply to.]</small><select aria-label="LIVE account" aria-description="Choose which real-money account these limits apply to." value={accountId} onChange={(event) => setAccountId(event.target.value)} disabled={busy}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name ? `${account.name} · ` : ''}{account.broker} · {account.server} · {account.login}</option>)}</select></label>}
      {state ? <article className="panel broker-account live-risk-card">
        <div className="broker-account-top"><div><span className="eyebrow">LIVE ACCOUNT · {state.readiness.entryEnabled ? 'PERMISSION ENABLED' : state.controls.enabled ? 'PERMISSION PAUSED OR BLOCKED' : 'PERMISSION DISABLED'}</span><h2>{state.account.name || state.account.broker}</h2><p>{state.account.broker} · {state.account.server} · Login {state.account.login}</p></div><span className={`live-risk-status${state.readiness.entryEnabled ? ' live-risk-status--ready' : ''}`}>{state.controls.paused ? 'LIVE permission paused' : state.readiness.entryEnabled ? 'Permission enabled' : 'Entry blocked'}</span></div>
        <p className="broker-observed">{state.account.observedAt ? `Snapshot observed ${new Date(state.account.observedAt).toLocaleString()}` : 'No account snapshot received.'}</p>
        <form className="live-risk-section" onSubmit={(event) => { event.preventDefault(); void saveRiskAmount() }}><h3>Maximum loss per trade</h3><p>Enter the most this account may risk at the stop. When LIVE entry is released, calculated lots will be capped by this amount and the percentage limit below.</p><label className="live-risk-amount">Maximum loss amount ({state.account.currency})<small className="field-hint">[Enter the most money one trade may lose, with up to two decimal places.]</small><input aria-label={`Maximum loss amount (${state.account.currency})`} aria-description="Enter the most money one trade may lose, with up to two decimal places." type="number" min="0.01" max="999999.99" step="0.01" required value={riskAmount} onChange={(event) => setRiskAmount(event.target.value)} disabled={busy} /><small>Account equity: {state.account.equity == null ? 'Unavailable' : `${state.account.equity.toFixed(2)} ${state.account.currency}`}. Saving requires a fresh account snapshot.</small></label><button className="pill-button pill-button--secondary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save maximum loss'}</button></form>
        <div className="live-risk-section"><h3>Readiness</h3>{state.readiness.reasons.length ? <ul>{state.readiness.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : <p>Account checks passed. Permission still depends on the current connector release and broker state.</p>}</div>
        <form className="live-risk-section" onSubmit={(event) => { event.preventDefault(); void mutate('save') }}><h3>Risk limits</h3><p>One basis point is 0.01% of account equity. These limits can only be tightened.</p><div className="live-risk-fields">{limitFields.map(({ key, label, hint, ceiling }) => <label key={key}>{label}<small className="field-hint">[{hint}]</small><input aria-label={label} aria-description={hint} type="number" min="1" max={ceiling} step="1" required value={limits[key]} onChange={(event) => setLimits((current) => ({ ...current, [key]: event.target.value }))} disabled={busy} /><small>Maximum {ceiling} bps · {(ceiling / 100).toFixed(2)}%</small></label>)}</div><button className="pill-button pill-button--secondary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save limits'}</button></form>
        <div className="live-risk-section"><h3>LIVE permission</h3><p>Changes apply only to {state.account.broker} · {state.account.server} · {state.account.login}.</p>{!state.controls.enabled ? <><label className="live-risk-confirm">Type login {state.account.login} to confirm<small className="field-hint">[Enter this exact account login to allow LIVE trading when the account is ready.]</small><input aria-label={`Type login ${state.account.login} to confirm`} aria-description="Enter this exact account login to allow LIVE trading when the account is ready." value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" disabled={busy || !state.readiness.ready} /></label><button className="pill-button pill-button--primary" type="button" onClick={() => void mutate('enable')} disabled={busy || !state.readiness.ready || confirmation !== state.account.login}>Enable LIVE permission</button></> : <div className="live-risk-actions">{state.controls.paused ? <button className="pill-button pill-button--primary" type="button" onClick={() => void mutate('resume')} disabled={busy || !state.readiness.ready}>Resume LIVE permission</button> : <button className="pill-button pill-button--secondary" type="button" onClick={() => void mutate('pause')} disabled={busy}>Pause LIVE permission</button>}<button className="pill-button pill-button--secondary" type="button" onClick={() => void mutate('disable')} disabled={busy}>Disable LIVE permission</button></div>}</div>
      </article> : accountId ? <div className="panel broker-panel" role="status"><RefreshCw size={18} aria-hidden="true" /> Loading account controls…</div> : null}
    </>}
  </section>
}
