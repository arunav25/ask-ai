/** Seed ids and messages of the journey specs. The planner answers come from server/test/agent/fixtures/e2e-j*.json. */
export const J3_LEADS = {
  unbooked: ['lead-j3-unbooked-1', 'lead-j3-unbooked-2', 'lead-j3-unbooked-3'],
  cancelledOnly: ['lead-j3-cancelled-only-1', 'lead-j3-cancelled-only-2'],
  completed: ['lead-j3-completed-1'],
  booked: ['lead-j3-booked-1', 'lead-j3-booked-2'],
}
export const J3_ALL = [...J3_LEADS.unbooked, ...J3_LEADS.booked, ...J3_LEADS.cancelledOnly, ...J3_LEADS.completed]
export const J3_EXPECTED = [...J3_LEADS.unbooked, ...J3_LEADS.cancelledOnly, ...J3_LEADS.completed]

/** J4 and J5: last week's leads (the seed clock is 2026-01-05). */
export const J4 = {
  eligible: ['edge-start', 'outbound-only-1', 'outbound-only-2', 'inbound-before-1', 'never-1', 'never-2', 'never-3-fb'].map((s) => `lead-j4-${s}`),
  facebook: ['outbound-only-1', 'inbound-before-1', 'never-3-fb'].map((s) => `lead-j4-${s}`),
  /** The lead that the J5 user excludes. */
  j5Dropped: 'lead-j4-never-1',
  protected: ['replied-1', 'replied-2', 'booked-fb', 'booked-replied', 'edge-end', 'before', 'after'].map((s) => `lead-j4-${s}`),
  /** Reps that must get no work: inactive or unavailable. (u-rep-cleo is overloaded only until another spec cancels her backlog, so it is not listed.) */
  noWork: ['u-rep-dev', 'u-rep-eli'],
}

export const ask = {
  j4Look: "e2e-j4-look: Look at last week's leads and the team workload of the sales reps.",
  j4Assign: "e2e-j4-assign: Assign last week's leads that have not replied and have no booking to available reps, and create follow-up tasks.",
}
