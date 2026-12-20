/**
 * Test-only triggers for failure-path tests. They are not intent routing and must not
 * grow into it. Only the mock provider reads them.
 */
export const MOCK_TRIGGERS = {
  timeout: '[[mock:timeout]]',
  error: '[[mock:error]]',
  invalid: '[[mock:invalid]]',
} as const
