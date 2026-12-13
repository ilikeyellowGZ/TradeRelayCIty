import { useEffect, useRef, useState } from 'react'
import { Check, ShieldCheck, X } from 'lucide-react'
import { strategyCatalog } from './strategyCatalog'

type Account = { id: string; name: string | null; broker: string; server: string; login: string; environment: 'DEMO' | 'LIVE' }
type Selection = { strategyId: string; selectedAt: number }
type Props = {
  accounts: readonly Account[]
  accountId: string
  onAccountChange: (id: string) => void
  pendingStrategyId: string | null
  onDismiss: () => void
}

async function readJson<T>(response: Response): Promise<T> {
  const value = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(value.error || `Request failed (${response.status}).`)
  return value
}

export function ResearchSelectionFlow({ accounts, accountId, onAccountChange, pendingStrategyId, onDismiss }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [loadedAccountId, setLoadedAccountId] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const account = accounts.find((item) => item.id === accountId)
  const pendingStrategy = strategyCatalog.find((item) => item.backtestId === pendingStrategyId)
  const currentSelection = loadedAccountId === accountId ? selection : null
  const selectedStrategy = strategyCatalog.find((item) => item.backtestId === currentSelection?.strategyId)
  const path = `/api/broker/accounts/${encodeURIComponent(accountId)}/research-selection`

  useEffect(() => {
    if (!accountId) { setSelection(null); setLoadedAccountId(''); return }
    let active = true
    setLoading(true)
    setError('')
    void fetch(`/api/broker/accounts/${encodeURIComponent(accountId)}/research-selection`, { cache: 'no-store' })
      .then((response) => readJson<{ selection: Selection | null }>(response))
      .then((result) => { if (active) { setSelection(result.selection); setLoadedAccountId(accountId) } })
      .catch((cause) => { if (active) { setSelection(null); setLoadedAccountId(accountId); setError(cause instanceof Error ? cause.message : 'Selection unavailable.') } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [accountId])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (pendingStrategyId && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    } else if (!pendingStrategyId && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
    }
  }, [pendingStrategyId])

  async function confirm() {
    if (!account || !pendingStrategy || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await readJson<{ selection: Selection }>(await fetch(path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ strategyId: pendingStrategy.backtestId }),
      }))
      setSelection(result.selection)
      setLoadedAccountId(accountId)
      onDismiss()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not confirm selection.') }
    finally { setBusy(false) }
  }

  async function closeSelection() {
    if (!account || busy) return
    setBusy(true)
    setError('')
    try {
      await readJson<{ selection: null }>(await fetch(path, { method: 'DELETE' }))
      setSelection(null)
      setLoadedAccountId(accountId)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not close strategy.') }
    finally { setBusy(false) }
  }

  return <>
    {account && <section className="panel strategy-review-card" aria-label="Selected research strategy">
      <div className="broker-panel-heading"><div><span className="eyebrow">RESEARCH ONLY</span><h2 id="strategy-review-card-title">Strategy for review</h2></div><ShieldCheck size={22} aria-hidden="true" /></div>
      {loading || loadedAccountId !== accountId ? <p>Loading selected strategy…</p> : currentSelection ? <>
        <div className="strategy-review-card-main"><div><strong>{selectedStrategy?.name ?? currentSelection.strategyId}</strong><span className="strategy-active"><Check size={15} aria-hidden="true" />Selected for review · orders disabled</span></div><button type="button" className="pill-button pill-button--secondary" disabled={busy} onClick={() => void closeSelection()}>Close strategy</button></div>
        <p><strong>Account:</strong> {account.name ? `${account.name} · ` : ''}{account.broker} · {account.server} · Login {account.login} · DEMO</p>
        <p><strong>Selected:</strong> {new Date(currentSelection.selectedAt).toLocaleString()}</p>
        <p className="strategy-review-scope">Closing removes this website selection. It does not close an MT5 position.</p>
      </> : <p>No research strategy selected. Choose one from the library to review it here. This does not change the EURUSD DEMO bot.</p>}
      {error && !pendingStrategyId && <p className="broker-error" role="alert">{error}</p>}
    </section>}

    <dialog ref={dialogRef} className="strategy-review-dialog" aria-labelledby="strategy-review-title" onCancel={(event) => { event.preventDefault(); if (!busy) onDismiss() }}>
      {pendingStrategy && <>
        <div className="strategy-review-dialog-top"><span className="eyebrow">REVIEW BEFORE CONFIRMING</span><button type="button" className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onDismiss}><X size={19} /></button></div>
        <h2 id="strategy-review-title">{pendingStrategy.name}</h2>
        <p className="strategy-review-lead">Read the rules and choose the DEMO account to associate with this website review selection.</p>
        <label className="strategy-account">DEMO account<small className="field-hint">[Choose the practice account for this website review selection.]</small><select aria-label="DEMO account" aria-description="Choose the practice account for this website review selection." value={accountId} onChange={(event) => onAccountChange(event.target.value)} disabled={busy}>{accounts.map((item) => <option key={item.id} value={item.id}>{item.name ? `${item.name} · ` : ''}{item.broker} · {item.server} · Login {item.login}</option>)}</select></label>
        <p className="strategy-review-account">{account ? `${account.name ? `${account.name} · ` : ''}${account.broker} · ${account.server} · Login ${account.login} · DEMO` : 'Choose a paired DEMO account.'}</p>
        <dl className="strategy-review-rules">
          <div><dt>Chart interval</dt><dd>{pendingStrategy.timeframe}</dd></div>
          <div><dt>Signal</dt><dd>{pendingStrategy.signal}</dd></div>
          <div><dt>Stop</dt><dd>{pendingStrategy.stop}</dd></div>
          <div><dt>Exit</dt><dd>{pendingStrategy.exit}</dd></div>
          <div><dt>Required data</dt><dd>{pendingStrategy.requirements}</dd></div>
        </dl>
        <p className="strategy-review-scope"><ShieldCheck size={18} aria-hidden="true" /> Confirmation stores a website review selection only. It sends no MT5 order and does not start a bot.</p>
        {error && <p className="broker-error" role="alert">{error}</p>}
        <div className="strategy-review-dialog-actions"><button type="button" className="pill-button pill-button--secondary" disabled={busy} onClick={onDismiss}>Cancel</button><button type="button" className="pill-button pill-button--primary" disabled={busy || !account} onClick={() => void confirm()}>{busy ? 'Confirming…' : 'Confirm selection'}</button></div>
      </>}
    </dialog>
  </>
}
