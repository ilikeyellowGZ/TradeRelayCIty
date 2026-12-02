// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { OptionsResearchPage } from './OptionsResearchPage'
import { strategyCatalog } from './strategyCatalog'
import { strategyDefinitions } from './optionsResearch'

afterEach(cleanup)

function file(name: string, content: string) { const value = new File([content], name, { type: 'text/csv' }); Object.defineProperty(value, 'text', { value: async () => content }); return value }
function candleCsv() { const start = Date.UTC(2026, 0, 1); const rows = Array.from({ length: 60 }, (_, index) => { const base = 100 + index * .05; return `${new Date(start + index * 900000).toISOString()},${base},${base + .4},${base - .4},${base}` }); const reference = 100 + 59 * .05 - 1.1; rows.push(`${new Date(start + 60 * 900000).toISOString()},${reference + .15},${reference + .3},${reference - .16},${reference + .25}`); const close = reference + .25; rows.push(`${new Date(start + 61 * 900000).toISOString()},${close},${close + 1},${close - 1},${close}`); return { csv: `timestamp,open,high,low,close\n${rows.join('\n')}`, signalTime: start + 60 * 900000, exitTime: start + 61 * 900000, strike: close } }

it('keeps HOLD selected while exposing all 12 strategies and the ICT baseline', () => {
  render(<OptionsResearchPage />)
  const strategy = screen.getByLabelText('Strategy') as HTMLSelectElement
  expect(strategy.value).toBe('hold')
  expect(strategy.options).toHaveLength(14)
  expect([...strategy.options].map((option) => option.value)).toEqual([
    'hold', ...strategyCatalog.map((item) => item.backtestId), 'ict_baseline_v1',
  ])
  for (const item of strategyCatalog) {
    fireEvent.change(strategy, { target: { value: item.backtestId } })
    expect(strategy.value).toBe(item.backtestId)
    expect((screen.getByLabelText('Chart interval') as HTMLSelectElement).value).toBe(strategyDefinitions[item.backtestId as keyof typeof strategyDefinitions].timeframes[0])
    expect((screen.getByRole('button', { name: 'Run simulated backtest' }) as HTMLButtonElement).disabled).toBe(false)
  }
  fireEvent.change(strategy, { target: { value: 'hold' } })
  expect((screen.getByRole('button', { name: 'Run simulated backtest' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(strategy, { target: { value: 'breakout_retest_v1' } })
  const timeframe = screen.getByLabelText('Chart interval') as HTMLSelectElement
  expect([...timeframe.options].map((option) => option.value)).toEqual(['H1', 'H4'])
}, 15000)

it('sends imported CSV data through the real browser options simulator and shows trade history', async () => {
  render(<OptionsResearchPage />)
  fireEvent.change(screen.getByLabelText('Strategy'), { target: { value: 'ema50_pullback_v1' } })
  fireEvent.change(screen.getByLabelText('Underlying symbol'), { target: { value: 'XYZ' } })
  fireEvent.change(screen.getByLabelText('Maximum premium risk ($)'), { target: { value: '500' } })
  fireEvent.change(screen.getByLabelText('Simulated starting equity ($)'), { target: { value: '100000' } })
  fireEvent.change(screen.getByLabelText('Maximum days to expiry'), { target: { value: '90' } })
  const input = candleCsv()
  const chain = [
    [input.signalTime - 60000, 1, 1.2], [input.signalTime + 60000, 1.1, 1.3], [input.exitTime + 60000, 1.7, 1.9],
  ].map(([time, bid, ask]) => `${new Date(time).toISOString()},XYZ,C1,CALL,${input.strike},2026-03-01,${bid},${ask},100`).join('\n')
  fireEvent.change(screen.getByLabelText('Closed underlying candles CSV'), { target: { files: [file('candles.csv', input.csv)] } })
  fireEvent.change(screen.getByLabelText('Historical options chain CSV'), { target: { files: [file('chain.csv', `quote_timestamp,underlying_symbol,contract_id,call_put,strike,expiry,bid,ask,contract_multiplier\n${chain}`)] } })
  fireEvent.submit(screen.getByRole('button', { name: 'Run simulated backtest' }).closest('form')!)
  expect(await screen.findByRole('heading', { name: 'Trade history' })).toBeTruthy()
  expect(screen.getByText('C1')).toBeTruthy()
  expect(screen.getByText('$40.00')).toBeTruthy()
})
