#!/bin/sh
# Idempotent tag helper invoked by changesets/action when a Version Packages PR merges.
# Creates and pushes `v<version>` from packages/t3pane/package.json if it doesn't exist yet,
# which triggers `.github/workflows/release.yml` (binaries, GitHub Release, Homebrew, npm OIDC).
set -eu

version=$(node -p "require('./packages/t3pane/package.json').version")
tag="v${version}"

if git ls-remote --exit-code --tags origin "refs/tags/${tag}" >/dev/null 2>&1; then
  echo "Tag ${tag} already exists on origin; nothing to do."
  exit 0
fi

echo "Creating and pushing release tag ${tag}..."
git tag "${tag}"
git push origin "${tag}"
