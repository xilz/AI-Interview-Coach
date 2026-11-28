import test from 'node:test'
import assert from 'node:assert/strict'
import { analysisRequestKey, getOrCreateInFlight } from '../src/analysisRequestKey.ts'

test('same normalized analysis context reuses one in-flight entry', () => {
  const requests = new Map()
  const context = { transcript: 'A|B', jd: ' Product ', role: ' PM ', round: 'Case' }
  const first = getOrCreateInFlight(requests, context, () => ({ request: 1 }))
  const second = getOrCreateInFlight(requests, { ...context, jd: 'Product', role: 'PM' }, () => ({ request: 2 }))
  assert.equal(first, second)
  assert.equal(requests.size, 1)
})

test('changing jd, role, round, or company creates an independent request', () => {
  for (const field of ['jd', 'role', 'round', 'company']) {
    const requests = new Map()
    const base = { transcript: 'same', jd: 'jd', role: 'role', round: 'round', company: 'company' }
    const first = getOrCreateInFlight(requests, base, () => ({}))
    const next = getOrCreateInFlight(requests, { ...base, [field]: `${base[field]}-different` }, () => ({}))
    assert.notEqual(first, next, field)
    assert.equal(requests.size, 2, field)
  }
})

test('stable JSON tuple avoids delimiter collisions and normalizes optional whitespace', () => {
  assert.notEqual(
    analysisRequestKey({ transcript: 'a|b', jd: 'c', role: '', round: '' }),
    analysisRequestKey({ transcript: 'a', jd: 'b|c', role: '', round: '' }),
  )
  assert.equal(analysisRequestKey({ transcript: 'same', jd: '  ', role: ' PM ', round: undefined }), analysisRequestKey({ transcript: 'same', jd: '', role: 'PM', round: '' }))
})
