import { describe, expect, it } from 'vitest'
import { createLexicalRetriever, stem, tokenize } from '../../src/agent/retrieval.js'
import { sharedRegistry } from '../helpers.js'

const TOP = 5
const CASES: Array<[string, string]> = [
  ['Create a contact named Sarah Chen', 'M01.A01'],
  ['add a new contact, Bob Lee, bob@example.test', 'M01.A01'],
  ['make a contakt for Dan', 'M01.A01'],
  ['save a caller Tim with phone 555 123 4567 as a contact', 'M01.A01'],
  ['Find the contact Sarah Chen', 'M01.A03'],
  ['look up contacts for company Acme', 'M01.A03'],
  ['Assign the contact Sarah Chen to a new owner', 'M01.A07'],
  ['change the contact owner for Sam', 'M01.A07'],
  ['show me the details of this contact', 'M01.A02'],
]

describe('lexical retrieval', () => {
  it.each(CASES)('ranks the right action in the top %#: %s', async (q, id) => {
    const r = createLexicalRetriever(await sharedRegistry()).retrieve(q, { budget: 12 })
    expect(r.candidates.slice(0, TOP).map((c) => c.actionId)).toContain(id)
  })
  it('never exceeds the budget and is deterministic across index builds', async () => {
    const reg = await sharedRegistry()
    const a = createLexicalRetriever(reg).retrieve('create a contact with an owner', { budget: 5 })
    const b = createLexicalRetriever(reg).retrieve('create a contact with an owner', { budget: 5 })
    expect(a.candidates.length).toBeLessThanOrEqual(5)
    expect(a).toEqual(b)
  })
  it('keeps the owner lookup in the shortlist when the query names an owner', async () => {
    const r = createLexicalRetriever(await sharedRegistry()).retrieve('Create a contact named Priya Nair, priya@example.test, owner Ana Reyes', { budget: 12 })
    expect(r.candidates.map((c) => c.actionId)).toContain('M48.A03')
    expect(r.candidates).toHaveLength(12)
  })
  it('reports no match for chit-chat', async () => {
    const retriever = createLexicalRetriever(await sharedRegistry())
    for (const q of ['hello there', 'how are you', 'thanks', '']) expect(retriever.retrieve(q, { budget: 12 }).noMatch).toBe(true)
  })
  it('pins actions from a pending question', async () => {
    const r = createLexicalRetriever(await sharedRegistry()).retrieve('sarah@example.test', { budget: 12, pin: ['M01.A01'] })
    expect(r.candidates[0]).toMatchObject({ actionId: 'M01.A01' })
    expect(r.noMatch).toBe(false)
  })
  it('ignores emails and numbers in the query and stems words', () => {
    expect(tokenize('Contact bob@example.test 555 creating')).toEqual(['contact', 'creat'])
    expect(stem('contacts')).toBe(stem('contact'))
  })
})
