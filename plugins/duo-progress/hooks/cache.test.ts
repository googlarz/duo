import { describe, expect, test } from 'claude-code/testing'
import { cacheLeft, statusSvg } from './register'

const top = (cache: number | null) => statusSvg(480, [], 0, 'Job', 0, [], 0, '', '', cache).source

describe('cache countdown', () => {
  test('counts whole minutes down to 0, nothing before the first answer', () => {
    expect(cacheLeft(null, 1000)).toBe(null)
    expect(cacheLeft(3_601_000, 1000)).toBe(60)
    expect(cacheLeft(61_001, 1000)).toBe(2)
    expect(cacheLeft(500, 1000)).toBe(0)
  })
  test('is drawn in the pane header, coloured near the end', () => {
    expect(top(null)).not.toContain('cache ')
    expect(top(52)).toContain('cache 52m')
    expect(top(52)).not.toContain('style="fill:')
    expect(top(15)).toContain('style="fill:')
  })
})
