import { describe, expect, it } from 'vitest'
import { canCancel, canRetry, diskLow, formatRate, localToIso, rateClass } from './admin'

const GB = 1024 ** 3

describe('diskLow', () => {
  it('follows the backend flag and the <10% / <50 GB thresholds', () => {
    expect(diskLow({ total: 1000 * GB, free: 500 * GB, low: false })).toBe(false)
    expect(diskLow({ total: 1000 * GB, free: 500 * GB, low: true })).toBe(true)
    expect(diskLow({ total: 1000 * GB, free: 90 * GB, low: false })).toBe(true)
    expect(diskLow({ total: 200 * GB, free: 40 * GB, low: false })).toBe(true)
    expect(diskLow({ total: null, free: null, low: false })).toBe(false)
  })
})

describe('job actions', () => {
  it('retries finished failures and cancels active jobs', () => {
    expect(canRetry('failed')).toBe(true)
    expect(canRetry('cancelled')).toBe(true)
    expect(canRetry('succeeded')).toBe(false)
    expect(canCancel('queued')).toBe(true)
    expect(canCancel('running')).toBe(true)
    expect(canCancel('failed')).toBe(false)
  })
})

describe('formatting', () => {
  it('formats success rates', () => {
    expect(formatRate(0.9876)).toBe('98.8%')
    expect(formatRate(null)).toBe('—')
    expect(rateClass(0.5)).toBe('danger')
    expect(rateClass(0.9)).toBe('warn')
    expect(rateClass(1)).toBe('ok')
  })

  it('converts datetime-local values to ISO', () => {
    expect(localToIso('')).toBeUndefined()
    expect(localToIso('nope')).toBeUndefined()
    expect(localToIso('2026-01-02T03:04')).toBe(new Date('2026-01-02T03:04').toISOString())
  })
})
