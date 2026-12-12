import { describe, expect, it } from 'vitest'
import { timingSafeEqual } from './secret'

describe('timingSafeEqual', () => {
  it('matches identical non-empty secrets', () => {
    expect(timingSafeEqual('s3cr3t-token', 's3cr3t-token')).toBe(true)
  })
  it('rejects mismatched, empty, nullish, or different-length strings', () => {
    expect(timingSafeEqual('s3cr3t-token', 's3cr3t-tokeN')).toBe(false)
    expect(timingSafeEqual('s3cr3t', 's3cr3t-token')).toBe(false)
    expect(timingSafeEqual('', '')).toBe(false)
    expect(timingSafeEqual(null, 's3cr3t')).toBe(false)
    expect(timingSafeEqual('s3cr3t', undefined)).toBe(false)
  })
})
