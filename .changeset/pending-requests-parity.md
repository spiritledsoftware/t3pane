---
"t3pane": patch
---

Align pending user-input and approval request handling in ThreadSurface with T3 Code: sort pending requests oldest-first, submit option values instead of labels, seed and reset user-input drafts per request/thread, enforce required/minSelections and dismissible/resumable guards, surface RPC failure toasts, gate non-live approvals, and decline live approvals before dispatching a redirect prompt.
