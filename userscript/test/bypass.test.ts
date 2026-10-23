import { describe, expect, it } from 'vitest'
import { BYPASS_KEY, isBypassed, setBypassed } from '../src/sandbox/bypass'

const store = () => {
  const map = new Map<string, string>()
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) }
}

describe('bypass', () => {
  it('remembers bvids per tab and forgets them again', () => {
    const s = store()
    expect(isBypassed(s, 'BV17x411w7KC')).toBe(false)
    setBypassed(s, 'BV17x411w7KC', true)
    setBypassed(s, 'BV17x411w7KC', true)
    setBypassed(s, 'BV1xx411c7mQ', true)
    expect(JSON.parse(s.map.get(BYPASS_KEY)!)).toEqual(['BV17x411w7KC', 'BV1xx411c7mQ'])
    expect(isBypassed(s, 'BV17x411w7KC')).toBe(true)
    setBypassed(s, 'BV17x411w7KC', false)
    expect(isBypassed(s, 'BV17x411w7KC')).toBe(false)
    expect(isBypassed(s, null)).toBe(false)
  })

  it('ignores garbage left in sessionStorage', () => {
    const s = store()
    s.map.set(BYPASS_KEY, '{bad')
    expect(isBypassed(s, 'BV17x411w7KC')).toBe(false)
    s.map.set(BYPASS_KEY, JSON.stringify(['BV17x411w7KC', 1, '<x>']))
    expect(isBypassed(s, 'BV17x411w7KC')).toBe(true)
  })
})
