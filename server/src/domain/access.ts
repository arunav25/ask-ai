import type { UserRole } from './types.js'

export const PERMISSIONS = [
  'tickets.read',
  'tickets.write',
  'users.read',
  'users.manage',
  'users.manage_roles',
  'teams.read',
  'teams.manage',
  'reports.read',
  'reports.manage',
] as const
export type Permission = (typeof PERMISSIONS)[number]

const READS: Permission[] = ['tickets.read', 'users.read', 'teams.read', 'reports.read']

/** Documented defaults. One role per user. */
export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  admin: [...PERMISSIONS],
  manager: [...READS, 'tickets.write', 'teams.manage', 'reports.manage'],
  support: [...READS, 'tickets.write'],
  rep: [...READS, 'tickets.write'],
}
/** The role a user falls back to when a role is revoked. */
export const BASELINE_ROLE: UserRole = 'rep'

export function can(role: UserRole, p: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(p)
}
