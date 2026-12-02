import { expect, it } from 'vitest'
import { rankStrategies, strategyCatalog, timeframeFit } from './strategyCatalog'

it('keeps twelve research choices and deterministic complexity metadata', () => {
  expect(strategyCatalog).toHaveLength(12)
  expect(new Set(strategyCatalog.map((strategy) => strategy.backtestId)).size).toBe(12)
  expect(strategyCatalog.find((strategy) => strategy.id === 'fibonacci-pullback')?.complexity).toBe(4)
  expect(strategyCatalog.find((strategy) => strategy.id === 'scalping-preset')?.complexity).toBe(5)
})

it('ranks primary, supported, unavailable, then lower complexity and name', () => {
  const h4 = rankStrategies(strategyCatalog, 'H4', 'fit')
  expect(h4.map((item) => timeframeFit(item, 'H4'))).toEqual([
    ...Array(4).fill('Supported'),
    ...Array(8).fill('Unavailable'),
  ])
  expect(h4.filter((item) => timeframeFit(item, 'H4') === 'Supported').map((item) => item.name)).toEqual([
    'Trend following', 'Momentum', 'Breakout and Retest', 'Fibonacci Pullback',
  ])
  const complexity = rankStrategies(strategyCatalog, 'M5', 'complexity')
  expect(complexity[0].name).toBe('Trend following')
  expect(complexity.at(-1)?.complexity).toBe(5)
})
