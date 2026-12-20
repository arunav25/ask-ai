import { z } from 'zod'
import { ActionError, defineAction, defineModule } from '../../../src/registry/index.js'

export default defineModule({
  id: 'M99',
  name: 'Test extension',
  description: 'Test-only module. Not part of the shipped catalog.',
  actions: [
    defineAction({
      id: 'M99.A01',
      moduleId: 'M99',
      name: 'Echo',
      description: 'Return the given text.',
      input: z.object({ text: z.string().min(1) }),
      output: z.object({ text: z.string() }),
      effects: ['read'],
      execute: async ({ text }) => ({ text }),
    }),
    defineAction({
      id: 'M99.A02',
      moduleId: 'M99',
      name: 'Record note',
      description: 'Pretend to write a note.',
      input: z.object({ note: z.string() }),
      output: z.object({ saved: z.boolean() }),
      effects: ['write'],
      execute: async ({ note }) => {
        if (note === 'boom') throw new ActionError('note_rejected', 'Note rejected.')
        return { saved: true }
      },
    }),
    defineAction({
      id: 'M99.A03',
      moduleId: 'M99',
      name: 'Wipe notes',
      description: 'Pretend to delete all notes.',
      input: z.object({}),
      output: z.object({ deleted: z.number() }),
      effects: ['destructive'],
      execute: async () => ({ deleted: 0 }),
    }),
  ],
})
