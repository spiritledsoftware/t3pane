---
"t3pane": minor
---

Implement the OSC 7501 Program Status Protocol so multiplexers and terminals such as Rex, herdr, and Ghostty display live working, blocked (`permission`, `question`, `auth`), completed, failed, and idle indicators across active and background threads, with multi-thread child records and clean teardown clearing.
