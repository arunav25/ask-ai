import { defineAction, defineModule } from '../registry/index.js'
import { act } from '../handlers/kit.js'
import * as t from '../handlers/teams.js'

const A = (n: number): string => `M49.A${String(n).padStart(2, '0')}`

export default defineModule({
  id: 'M49',
  name: 'Teams',
  description: 'Organize users and shared work allocation.',
  actions: [
    defineAction({ id: A(1), moduleId: 'M49', name: 'Create team', description: 'Create a team with an assignment strategy and an optional manager.', input: t.createInput, output: t.teamOut, effects: ['write'], execute: act(A(1), true, t.createTeam) }),
    defineAction({ id: A(2), moduleId: 'M49', name: 'Get team details', description: 'Read a team with its members.', input: t.getInput, output: t.getOutput, effects: ['read'], execute: act(A(2), false, t.getTeamDetails) }),
    defineAction({ id: A(3), moduleId: 'M49', name: 'List teams', description: 'List teams with member counts. Archived teams are hidden unless requested.', input: t.listInput, output: t.listOutput, effects: ['read'], execute: act(A(3), false, t.listTeams) }),
    defineAction({ id: A(4), moduleId: 'M49', name: 'Rename team', description: 'Change the name of an active team.', input: t.renameInput, output: t.teamOut, effects: ['write'], execute: act(A(4), true, t.renameTeam) }),
    defineAction({ id: A(5), moduleId: 'M49', name: 'Add team member', description: 'Add an active user to a team. Safe to repeat.', input: t.memberInput, output: t.addMemberOutput, effects: ['write'], execute: act(A(5), true, t.addMember) }),
    defineAction({ id: A(6), moduleId: 'M49', name: 'Remove team member', description: 'Remove a member from a team. Safe to repeat. The manager cannot be removed.', input: t.memberInput, output: t.removeMemberOutput, effects: ['destructive'], execute: act(A(6), true, t.removeMember) }),
    defineAction({ id: A(7), moduleId: 'M49', name: 'Assign team manager', description: 'Set the manager. The manager must be an active member with the manager or admin role.', input: t.managerInput, output: t.teamOut, effects: ['write'], execute: act(A(7), true, t.assignManager) }),
    defineAction({ id: A(8), moduleId: 'M49', name: 'Set team assignment strategy', description: 'Choose round_robin or least_loaded for the team.', input: t.strategyInput, output: t.teamOut, effects: ['write'], execute: act(A(8), true, t.setStrategy) }),
    defineAction({ id: A(9), moduleId: 'M49', name: 'Get team workload', description: 'Show each member\'s availability, open tasks and eligibility, the pick order and the next rep.', input: t.workloadInput, output: t.workloadOutput, effects: ['read'], execute: act(A(9), false, t.getWorkload) }),
    defineAction({ id: A(10), moduleId: 'M49', name: 'Archive team', description: 'Archive a team. Blocked while members own open work, unless force is set.', input: t.archiveInput, output: t.archiveOutput, effects: ['destructive'], execute: act(A(10), true, t.archiveTeam) }),
  ],
})
