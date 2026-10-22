import { describe, expect, it } from 'vitest'
import { aidToBvid, av2bv } from '../src/shared/bvid'

describe('av2bv', () => {
  it.each([
    [1, 'BV1xx411c7mQ'],
    [170001, 'BV17x411w7KC'],
    [455017605, 'BV1Q541167Qg'],
    [1054803170, 'BV1mH4y1u7UA'],
    [2n ** 51n - 1n, 'BV1aPPTfmvQq'],
  ])('av%s -> %s', (aid, bvid) => {
    expect(av2bv(aid)).toBe(bvid)
  })

  it.each([0, -1, 2n ** 51n])('rejects out-of-range av%s', (aid) => {
    expect(av2bv(aid)).toBeNull()
  })

  it('parses decimal aid text only', () => {
    expect(aidToBvid('170001')).toBe('BV17x411w7KC')
    expect(aidToBvid('17x')).toBeNull()
    expect(aidToBvid('')).toBeNull()
    expect(aidToBvid('99999999999999999')).toBeNull()
  })
})
