---
"t3pane": patch
---

Replace the hand-rolled greedy fuzzy matcher in `src/ui/fuzzy.ts` with `fuzzysort` v4.1.0 (preserving smart-case semantics) for faster picker filtering and multi-term/Unicode-aware matching.
