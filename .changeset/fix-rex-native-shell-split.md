---
"t3pane": patch
---

Fix Rex native terminal pane splits failing with `--interactive requires a command run through a shell` by omitting `--interactive` when opening a default shell split.
