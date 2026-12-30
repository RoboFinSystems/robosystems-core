import { describe, expect, it } from 'vitest'
import { formatCell, rowsToCsv } from '../ConsoleContent'

describe('formatCell', () => {
  it.each([
    [1520.35 - 820.1 - 700.25, '0'],
    [0.1 + 0.2 - 0.3, '0'],
    [0.0725, '0.0725'],
    [0.0004, '0.0004'],
    [-0.0004, '-0.0004'],
    [0.71123456, '0.7112'],
    [4.325, '4.325'],
    [1.0725, '1.0725'],
  ])('keeps the digits of a small value: %s', (value, shown) => {
    expect(formatCell(value, 'rate')).toBe(shown)
  })

  it('shows amounts with separators and at most two decimals', () => {
    expect(formatCell(1234567.891, 'amount')).toBe('1,234,567.89')
    expect(formatCell(1234567, 'amount')).toBe('1,234,567')
  })

  it.each([
    'year',
    'r.fiscal_year_focus',
    'f.fiscal_year',
    'fiscalYear',
    'fiscalYearFocus',
    'Calendar_Year',
  ])('leaves a year ungrouped in the column %s', (column) => {
    expect(formatCell(2024, column)).toBe('2024')
  })

  it.each(['count', 'prior_year', 'revenue_this_year', 'years', 'year_total'])(
    'groups 2024 in the column %s, which does not hold a year',
    (column) => {
      expect(formatCell(2024, column)).toBe('2,024')
    }
  )

  it('leaves the CSV with the values as they came', () => {
    expect(rowsToCsv([{ rate: 0.0725123, fiscal_year: 2024, n: 12345 }])).toBe(
      'rate,fiscal_year,n\n0.0725123,2024,12345'
    )
  })
})
