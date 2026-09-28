import { describe, expect, it } from 'vitest'
import { formatSubs, formatViews } from './format'

describe('format', () => {
  it('compacts view counts', () => {
    expect(formatViews(999)).toBe('999')
    expect(formatViews(1234)).toBe('1.2K')
    expect(formatViews(3_400_000)).toBe('3.4M')
  })

  it('pluralizes subscribers', () => {
    expect(formatSubs(1)).toBe('1 subscriber')
    expect(formatSubs(45_600)).toBe('45K subscribers')
  })
})
