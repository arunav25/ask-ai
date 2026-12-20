# Clean checkout evidence

Command: `npm run verify:clean` (see [TESTING.md](../TESTING.md#clean-checkout)).
Mock provider, temp data dir, scrubbed environment. Host paths are not recorded.

- Cloned commit: cba69d7f36d2836fb222249e4d67eb3818aef242 (the docs commit; this file was added afterwards)
- Node: v22.24.0, npm: 10.9.9, OS: Linux

```text
PASS install
PASS typecheck
PASS lint
PASS docs-check
PASS build
PASS catalog-check
PASS seed
PASS start-server
PASS health
PASS chat
PASS stop-server
PASS reset
PASS reseed-hash
PASS eval-coverage
PASS eval
PASS bench
PASS test
PASS clean-tree
RESULT PASS
```

CI runs the same script in the `clean-checkout` job. Browser tests and `audit:check` run in the `check` and `e2e` jobs.
