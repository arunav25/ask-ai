import { defineAction, defineModule } from '../registry/index.js'
import { act } from '../handlers/kit.js'
import * as u from '../handlers/users.js'

const A = (n: number): string => `M48.A${String(n).padStart(2, '0')}`

export default defineModule({
  id: 'M48',
  name: 'Users',
  description: 'Manage platform user accounts and access.',
  actions: [
    defineAction({ id: A(1), moduleId: 'M48', name: 'Invite user', description: 'Invite a person by email with a role. Simulated: stores a local invite and sends nothing.', input: u.inviteInput, output: u.inviteOutput, effects: ['external'], execute: act(A(1), true, u.inviteUser) }),
    defineAction({ id: A(2), moduleId: 'M48', name: 'Get user profile', description: 'Read one user with team memberships and permissions.', input: u.getInput, output: u.getOutput, effects: ['read'], execute: act(A(2), false, u.getProfile) }),
    defineAction({ id: A(3), moduleId: 'M48', name: 'List users', description: 'List users by role, active flag, team or name text.', input: u.listInput, output: u.listOutput, effects: ['read'], execute: act(A(3), false, u.listUsers) }),
    defineAction({ id: A(4), moduleId: 'M48', name: 'Update user profile', description: 'Change the name, title or phone of a user.', input: u.updateInput, output: u.userOut, effects: ['write'], execute: act(A(4), true, u.updateProfile) }),
    defineAction({ id: A(5), moduleId: 'M48', name: 'Assign user role', description: 'Give an active user a new role. The last active admin cannot lose the admin role.', input: u.assignRoleInput, output: u.assignRoleOutput, effects: ['write'], execute: act(A(5), true, u.assignRole) }),
    defineAction({ id: A(6), moduleId: 'M48', name: 'Revoke user role', description: 'Remove a role the user holds. The user falls back to the baseline rep role.', input: u.revokeRoleInput, output: u.userOut, effects: ['destructive'], execute: act(A(6), true, u.revokeRole) }),
    defineAction({ id: A(7), moduleId: 'M48', name: 'Deactivate user', description: 'Deactivate a user. Reports open work, or reassigns tasks and unassigns tickets when asked.', input: u.deactivateInput, output: u.deactivateOutput, effects: ['destructive'], execute: act(A(7), true, u.deactivateUser) }),
    defineAction({ id: A(8), moduleId: 'M48', name: 'Reactivate user', description: 'Restore an inactive user.', input: u.reactivateInput, output: u.userOut, effects: ['write'], execute: act(A(8), true, u.reactivateUser) }),
    defineAction({ id: A(9), moduleId: 'M48', name: 'List user permissions', description: 'List the permissions a user holds through the role. Inactive users hold none.', input: u.permissionsInput, output: u.permissionsOutput, effects: ['read'], execute: act(A(9), false, u.listPermissions) }),
    defineAction({ id: A(10), moduleId: 'M48', name: 'View user audit activity', description: 'List audit events where the user acted or was the target.', input: u.auditInput, output: u.auditOutput, effects: ['read'], execute: act(A(10), false, u.viewAudit) }),
  ],
})
