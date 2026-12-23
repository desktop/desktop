import assert from 'node:assert'
import { describe, it } from 'node:test'
import { range } from '../../src/lib/range'

describe('range', () => {
  it('counts from zero when called with a single argument', () => {
    assert.deepStrictEqual(range(4), [0, 1, 2, 3])
  })

  it('counts from zero when stop is null', () => {
    assert.deepStrictEqual(range(3, null), [0, 1, 2])
  })

  it('returns an empty array for range(0)', () => {
    assert.deepStrictEqual(range(0), [])
  })

  it('counts from start to stop', () => {
    assert.deepStrictEqual(range(2, 5), [2, 3, 4])
  })

  it('counts down when stop is below start', () => {
    assert.deepStrictEqual(range(3, 0), [3, 2, 1])
  })

  it('honours an explicit step', () => {
    assert.deepStrictEqual(range(0, 10, 4), [0, 4, 8])
  })

  it('returns an empty array when start equals stop', () => {
    assert.deepStrictEqual(range(5, 5), [])
  })
})
