#!/usr/bin/env bash
# Commits an updated data model to its own branch and opens a pull request, or
# updates the one that is open. Run by .github/workflows/sync-data-model.yml after
# sync_data_model.js. Usage: open_data_model_pr.sh SUMMARY_FILE
set -euo pipefail

summary=$1
file=src/v1/configs/magic/data_models/3.0.js
branch=auto/sync-data-model
base=master
title="Update the 3.0 data model from MagIC"

if git diff --quiet -- "$file"; then
  echo "The data model is up to date."
  exit 0
fi

if git fetch --quiet origin "+refs/heads/$branch:refs/remotes/origin/$branch" 2>/dev/null &&
  git diff --quiet "origin/$branch" -- "$file"; then
  echo "$branch already has this version."
else
  git switch --quiet --force-create "$branch"
  git add -- "$file"
  git -c user.name="github-actions[bot]" \
    -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    commit --quiet -m "$title"
  git push --quiet --force origin "HEAD:refs/heads/$branch"
  git fetch --quiet origin "+refs/heads/$branch:refs/remotes/origin/$branch"
fi

{
  cat "$summary"
  echo
  echo "---"
  echo "Merging this deploys the API. Opened by \`.github/workflows/sync-data-model.yml\`, which overwrites this branch if the model changes again, so make other changes on a different branch."
} > "$summary.body"

open=$(gh pr list --head "$branch" --base "$base" --state open --json number --jq '.[0].number // empty')
if [ -n "$open" ]; then
  gh pr edit "$open" --body-file "$summary.body"
  exit 0
fi

# A pull request that was closed without merging stays closed until the model
# changes again.
sha=$(git rev-parse "origin/$branch")
closed=$(gh pr list --head "$branch" --base "$base" --state closed --json headRefOid --jq '.[].headRefOid')
if grep -qxF "$sha" <<< "$closed"; then
  echo "A pull request for this version was closed, so it is not opened again."
  exit 0
fi
gh pr create --head "$branch" --base "$base" --title "$title" --body-file "$summary.body"
