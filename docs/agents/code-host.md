# Code host: GitHub

- **Reference:** `github.md`
- **Push remote:** `origin`
- **Merge method:** squash
- **Submodule worktree cleanup:** Worktrees containing the `vendor/t3code` submodule cause `gh pr merge --delete-branch` (and plain `git worktree remove`) to fail with `fatal: working trees containing submodules cannot be moved or removed`. Clean up after merge with `git worktree remove --force <path>` followed by `git branch -D <branch>`.
