import { defineAction, defineModule } from '../registry/index.js'
import { act } from '../handlers/kit.js'
import * as t from '../handlers/tickets.js'

const A = (n: number): string => `M47.A${String(n).padStart(2, '0')}`

export default defineModule({
  id: 'M47',
  name: 'Support Tickets',
  description: 'Track customer issues and resolution work.',
  actions: [
    defineAction({ id: A(1), moduleId: 'M47', name: 'Create support ticket', description: 'Open a support ticket for a contact or an email address. A repeated idempotencyKey returns the first ticket.', input: t.createInput, output: t.createOutput, effects: ['write'], execute: act(A(1), true, t.createTicket) }),
    defineAction({ id: A(2), moduleId: 'M47', name: 'Get ticket details', description: 'Read one ticket with its note and reply counts.', input: t.getInput, output: t.getOutput, effects: ['read'], execute: act(A(2), false, t.getTicket) }),
    defineAction({ id: A(3), moduleId: 'M47', name: 'Search tickets', description: 'List support tickets by status, priority, owner, contact or subject text. Use it to find customers with an open support ticket. Returns summaries and a total.', input: t.searchInput, output: t.searchOutput, effects: ['read'], execute: act(A(3), false, t.searchTickets) }),
    defineAction({ id: A(4), moduleId: 'M47', name: 'Assign ticket owner', description: 'Set the owner of an open ticket to an active user.', input: t.assignInput, output: t.ticketOut, effects: ['write'], execute: act(A(4), true, t.assignOwner) }),
    defineAction({ id: A(5), moduleId: 'M47', name: 'Set ticket priority', description: 'Change the priority of a ticket. SLA due times follow the new priority.', input: t.priorityInput, output: t.ticketOut, effects: ['write'], execute: act(A(5), true, t.setPriority) }),
    defineAction({ id: A(6), moduleId: 'M47', name: 'Update ticket status', description: 'Move a ticket to a new status. Only allowed transitions work. Closed is final.', input: t.statusInput, output: t.ticketOut, effects: ['write'], execute: act(A(6), true, t.setStatus) }),
    defineAction({ id: A(7), moduleId: 'M47', name: 'Add internal ticket note', description: 'Attach an internal note. The requester never sees it.', input: t.noteInput, output: t.noteOutput, effects: ['write'], execute: act(A(7), true, t.addNote) }),
    defineAction({ id: A(8), moduleId: 'M47', name: 'Reply to ticket requester', description: 'Send a reply to the requester. Simulated: stores a local record and sends nothing.', input: t.replyInput, output: t.replyOutput, effects: ['external'], execute: act(A(8), true, t.replyToRequester) }),
    defineAction({ id: A(9), moduleId: 'M47', name: 'Link ticket to contact', description: 'Link a ticket to a CRM contact.', input: t.linkInput, output: t.ticketOut, effects: ['write'], execute: act(A(9), true, t.linkContact) }),
    defineAction({ id: A(10), moduleId: 'M47', name: 'Get ticket SLA status', description: 'Compute first response and resolution SLA state from priority and the current time.', input: t.slaInput, output: t.slaOutput, effects: ['read'], execute: act(A(10), false, t.getSla) }),
  ],
})
