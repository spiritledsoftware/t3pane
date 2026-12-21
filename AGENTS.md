## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (`spiritledsoftware/t3pane`, via `gh`). See `docs/agents/issue-tracker.md`.

### Code host

GitHub, via `origin`. See `docs/agents/code-host.md`.

### Triage labels

Default five canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

## Worktree bootstrap

In a fresh git worktree where `node_modules` is absent, run `bun run worktree:setup && bun install --frozen-lockfile` before running tests or checks.

## Changesets & Releases

Every PR that changes user-facing files (`src/**`, `packages/t3pane/**`, `install.sh`, `vendor/t3code`, or runtime dependencies in `package.json`) **must** include a changeset file under `.changeset/<short-slug>.md`. The `Changeset` PR check enforces this in CI.

Create the file directly (no interactive prompt needed):

```markdown
---
"t3pane": patch
---

Short user-facing summary of the change.
```

- Use `"t3pane"` as the package name (not `t3pane-workspace`).
- Choose `patch` for bug fixes/polish, `minor` for new features, or `major` for breaking changes.
- PRs touching only `tests/**`, `docs/**`, `assets/**`, `.github/**`, `scripts/**`, or `devDependencies` do not require a changeset.
- If a PR touches `src/**` for a strictly internal refactor with zero user-facing impact, apply the `skip-changeset` label to the PR instead of adding a changeset.
