# Deployment and rollback

## Pipeline (SuperPlane, PAT mode)

GitHub webhooks cannot reach a local SuperPlane. Transitions that would normally follow GitHub events are handled by polling inside automations:

- **Approve → Release & observe:** `Promote on merge` polls the PR every 30 s (up to 2 h), requires the `Verify gate` to have passed on the merged head, records the merge commit as the `release-commit` artifact and moves the task.
- **Verify gate:** waits up to 15 min for GitHub Actions check runs on the PR head. Only Actions runs count as CI; SuperPlane's own checks are commit statuses in PAT mode.
- **Release & observe:** builds exactly `release-commit` inside the runner, boots it with the mock provider, smoke-tests it and scans logs. This is a runner-internal check, not the copy you browse.

A human merges every PR. Nothing in the pipeline merges.

## Local master deployment (host)

`scripts/local/askai-local.sh` deploys `master` to http://127.0.0.1:3000:

1. Fetch into a bare mirror (`~/.ask-ai-local/repo.git`); never your working copy.
2. Resolve the exact commit; refuse commits not on `master`; skip a commit already deployed and healthy.
3. Take the deploy lock (one deploy or preview at a time; stale locks are cleared).
4. Create a worktree in `releases/<sha>`; `npm ci`, `typecheck`, `lint` (when present), `build`, `test` with the mock provider and a throwaway data dir. Mandatory scripts missing = failure.
5. Boot the release on :3090 against a **copy** of master data, so migrations and boot are proven before anything changes.
6. Back up `data/master`, repoint `current`, restart the LaunchAgent, check `/health`, the chat page and that the data file count did not drop.
7. Record `state/deployed.json` (commit, time, previous, backup).

On failure before the switch nothing changes. On failure after the switch the tool restores the data backup and the previous release, and records the reason in `state/last-attempt.json` and the logs.

## Watcher

A LaunchAgent runs `reconcile` every 90 s:

- `git ls-remote` for `master` (no API quota); deploys a new commit.
- With `WATCH_PREVIEWS=1`, previews the most recently updated open same-repository PR by the repository owner. Fork PRs never run locally.
- Each commit gets at most `MAX_ATTEMPTS_PER_SHA` (3) automatic attempts; after that only a manual `npm run local:deploy` retries it.
- Offline or GitHub errors skip the tick; the running app is untouched.
- Disable with `scripts/local/askai-local.sh watch off` (or create `~/.ask-ai-local/WATCH_DISABLED`).

## Manual rollback

```bash
scripts/local/askai-local.sh deploy <older-master-sha>
```

To restore data as well, stop the app, copy a directory from `~/.ask-ai-local/backups/` over `data/master`, and start again.

## Docker and public hosting

Docker is not provided. The app has no authentication, so do not expose it to untrusted networks. `ASK_AI_MOCK_SCRIPT` is refused when `NODE_ENV=production`. See [ARCHITECTURE.md](ARCHITECTURE.md#limitations).
