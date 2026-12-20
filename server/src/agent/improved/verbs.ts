import { stem } from '../retrieval.js'

export type Verb = 'read' | 'write' | 'send' | 'draft'
/** English grammar: verb to class. It does not map prompts to actions. */
export const VERBS = Object.fromEntries(
  Object.entries({
    read: ['find', 'search', 'list', 'show', 'get', 'view', 'look', 'lookup', 'display', 'see', 'fetch', 'open'],
    write: ['create', 'add', 'make', 'update', 'edit', 'change', 'set', 'assign', 'rename', 'move', 'delete', 'remove', 'cancel', 'merge', 'tag', 'schedule', 'book'],
    send: ['send', 'text', 'email', 'message', 'reply', 'notify'],
    draft: ['draft', 'compose', 'write'],
  } as Record<Verb, string[]>).flatMap(([cls, words]) => words.map((w) => [stem(w), cls] as const)),
) as Record<string, Verb | undefined>

