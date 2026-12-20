#!/usr/bin/env bash
# Fails when a commit on this branch, or the pull request body, credits an AI assistant
# (a Co-Authored-By line naming Claude or Anthropic, or a "Generated with Claude" footer).
# The project does not add AI attribution to commits or pull requests (see CLAUDE.md).
#
#   bash scripts/ci/no-ai-attribution.sh [base]     base defaults to origin/master
#   PR_BODY="..." bash scripts/ci/no-ai-attribution.sh  also checks a pull request body
#
# To fix a commit: git rebase -i <base>, mark it "reword", delete the line, then push with
# --force-with-lease to your own task branch.
set -uo pipefail
base="${1:-origin/master}"
pattern='^[[:space:]]*co-authored-by:.*(claude|anthropic)|generated with[^a-z]*(\[)?claude|noreply@anthropic\.com'

# Commits squashed away on merge, before this check existed (T22 #38, T23 #36).
allow=" 5457fc2 c36684c "

if ! commits=$(git rev-list --no-merges "$base..HEAD" 2>/dev/null); then
  echo "Could not list commits since $base; fetch it first (actions/checkout fetch-depth: 0)." >&2
  exit 2
fi
bad=0
for c in $commits; do
  case "$allow" in *" ${c:0:7} "*) continue;; esac
  hits=$(git log -1 --format=%B "$c" | grep -inE "$pattern" || true)
  if [ -n "$hits" ]; then
    echo "::error::Commit ${c:0:7} has AI attribution: $(echo "$hits" | head -1 | cut -d: -f2-)"
    bad=1
  fi
done
if [ -n "${PR_BODY:-}" ] && grep -qiE "$pattern" <<< "$PR_BODY"; then
  echo "::error::The pull request description has AI attribution."
  bad=1
fi
[ "$bad" = 0 ] && echo "No AI attribution in $(echo "$commits" | grep -c . ) commit(s) since $base."
exit "$bad"
