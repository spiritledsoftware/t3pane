# `t3pane` Visual & UX Parity Specification

Derived from direct inspection of `vendor/t3code/apps/web/src`, `@t3tools/shared` (`keybindings.ts`, `themePalettes.ts`, `sidebarRowLayout.ts`), `@t3tools/client-runtime`, and live accessibility-tree bounds captured from `T3 Code (Nightly)` (`2038×1110`) via `agent-desktop`.

---

## 1. Layout Architecture & Surface Mapping

Stock T3 Code presents a 3-region desktop workspace:
- **Left Sidebar (`~257px` / `28–34 cols` in TUI)**: Brand + Back/Forward + Search + Project/Env Scope + New Thread (`+`), Drafts / Pinned / Active (or Boring Project Folders) / Thread Groups / Working / Snoozed / Settled shelves, Bottom utility rail (`Settings`, `Pull requests`, `Issues`, `Usage`).
- **Center Main Area**: Thread breadcrumb header (`Project / Parent? / Thread Title`), turn-jump rail, streaming transcript (`You` / collapsible `Worked for Xm Ys` work-log & thinking / `T3 Code` Markdown / interactive prompt cards), settle banner, queued runs bar, composer dock (multi-line editor, `@`/`/`/`$`/`#` menus, attach, provider/model/effort/runtime-mode pickers, send/queue/steer/stop), and workspace context strip (`Environment`, `Local vs Worktree`, `Base Branch`, `Repos`).
- **Right Panel / Inspector (`~286px` inspector or tabbed secondary surfaces)**:
  - Collapsible/reorderable **Thread Details** rail (Environment, Local/Worktree, Open in Editor, Project Scripts, Branch & PR, Git Actions / Diff stats, Repositories, Servers, Automations, Lineage/Side Chats, Agent Tasks, Usage Limits, Context Window, Machine Load).
  - Tabbed **Secondary Surfaces**: `Diffs`, `Files`, `File Viewer`, `Pull Requests`, `Linked Items`, `Issues`, `Terminal`, `Preview / Browser`, `Subagents`, `Side Thread`, `Linked Thread`, `Workflow Run`.

### Native Split-Pane Mode vs Single-Pane Mode

| Stock T3 Region / Overlay | Native Split Mode (Rex, Tern, herdr, herdr-app, tmux, zellij) | Single-Pane Mode (`--single` / plain terminal) |
|---|---|---|
| Sidebar + Active Thread | **Immediate split on launch**: `[Sidebar (28–34 cols) \| Active Thread (rest)]` | Flex horizontal layout `[Sidebar (toggleable Ctrl+B) \| Active Thread \| Optional Right Panel]` |
| Diffs, Files, PRs, Issues, Extra Thread, Subagent, Workflows, Usage, Settings, Connections, Scheduled Tasks | Opens as an **on-demand native split pane** (or focuses if already open); closing detaches only that surface | Opens inside Right Panel / main route overlay with `Esc` or `Ctrl+W` close |
| Terminal Drawer | Local env: spawns a **real native multiplexer shell pane** in the thread's worktree `cwd`. Remote/linked env: T3 server-backed PTY surface pane | T3 server-backed PTY drawer (`Ctrl+J`) |
| Command Palette, File Picker, Content Search, Model/Effort Picker, `@`-mention/Skill/Branch Pickers, Approvals/Questions/Secrets/Confirmations | **Native floating pane** on Rex, zellij, tmux >= 3.7; graceful **in-pane modal overlay** on Tern, herdr, herdr-app, tmux < 3.7 | In-pane centered modal overlay |
| Session Lifecycle | Closing secondary pane detaches only that surface. `Ctrl+Q` / Command Palette `Quit` closes all panes of this `t3pane` session. `Detach` closes client panes while leaving daemon warm for instant `t3pane attach`. | `Ctrl+Q` exits cleanly; `Detach` optional when daemonized |

---

## 2. Color & Theme Parity

- Directly consume `@t3tools/shared/themePalettes`:
  - Default theme: **T3 Code** (`T3_CODE_DARK_THEME_COLORS`, `T3_CODE_LIGHT_THEME_COLORS`)
  - Built-in themes: **T3 Chat** (`t3-chat`), **Grove** (`grove`), **Ocean** (`ocean`), **Ember** (`ember`), **Iris** (`iris`)
  - Plus custom themes synced from `ServerConfig.environmentThemes`!
- Convert all OKLCH/CSS color tokens via `culori` to 24-bit `#RRGGBB` hex colors for OpenTUI (`canvas`, `sidebar`, `sidebarForeground`, `sidebarMutedForeground`, `sidebarRowHover`, `sidebarRowActive`, `sidebarRowSelected`, `sidebarBorder`, `surface`, `surfaceRaised`, `surfaceOverlay`, `text`, `textMuted`, `border`, `focus`, `accent`, `accentForeground`, `messageSurface`, `codeBackground`, `error`, `errorSurface`, `warning`, `warningSurface`, `update`, `terminalBackground`, etc.).
- Status colors match stock semantic badges:
  - `working` / `preparing` / `goal`: info accent (`●` / spinner)
  - `woke`: info accent (`◷`)
  - `approval` / `limited`: warning amber (`!`)
  - `input` / `action`: indigo (`?`)
  - `request`: guest accent (`◉`)
  - `failed`: error red (`✕`)
  - `done` (unread): success green (`✓`)
  - `waiting` / `snoozed`: muted gray (`◷`); `settled`: muted gray (`✓`)

---

## 3. Core Workspace Parity Checklist

### 3.1 Sidebar Surface (`SidebarSurface`)
- **Top chrome**: Back (`Alt+[`) / Forward (`Alt+]`) navigation history, Search box (`/` focuses search; live title & message search + search history), Project & Environment scope selector (`All projects`, pinned projects, `Add project`, per-environment filter), New Thread (`+` / `Ctrl+N`).
- **Shelves (matching stock order & collapsibility)**:
  1. **Drafts** (`draft-sessions`)
  2. **Pinned**
  3. **Active** (flat/grouped OR **Boring Mode** project folders with per-project `+`, status dot, expand/collapse)
  4. **Thread Groups** (collapsible groups with badge count, most-urgent status, snooze wake label, context actions)
  5. **Working** (collapsible shelf with live duration timer)
  6. **Snoozed** (collapsible shelf with wake-time countdown)
  7. **Settled** (collapsible shelf with `"Show more"` pagination)
- **Thread Row Anatomy**:
  - Title (inline rename with `F2`), Project name/monogram, Environment badge (multi-env), Status icon + short label (`Working`, `Goal`, `Approval`, `Input`, `Needs you`, `Failed`, `Done`, `Woke`, `Limited`, `Waiting`), Linked PR pill (`#123` + state), Linked Issue pill, Branch/Worktree indicator, Relative time / Snooze wake time, Quick Settle/Un-settle (`x` / `Alt+S`), Quick Pin (`p` / `Alt+P`), Jump hint (`Alt+1..9`).
- **Context Menu (`m` or right-click)**:
  - Pin/Unpin, Snooze (presets + custom) / Wake, Settle / Un-settle, Mark unread
  - Rename, Regenerate title, Add/Move/Remove Group, Move to project, Open in split pane
  - Hand off to another machine, Share guest link, Copy Thread ID / Branch / Path / Reference
  - Archive, Delete (with confirmation)
- **Bottom utility bar**: `Settings`, `Pull Requests`, `Issues`, `Usage`, `Workflows` + inline status/connection/undo notices.

### 3.2 Thread Surface (`ThreadSurface`)
- **Header**: Breadcrumb (`Project / Parent? / Thread Title`), environment/branch/worktree badge, right-rail toggles (`Diff`, `Files`, `Term`, `Info`), `Find in thread` (`Ctrl+F`).
- **Transcript (`<scrollbox stickyScroll stickyStart="bottom">`)**:
  - **User Messages**: styled surface card, `Steer` marker if steering, attachment badges (images with inline Kitty graphics preview where supported + file cards + context refs), `Edit from here` (checkpoint revert), `Copy`.
  - **Collapsible Work Log & Thinking**: `Worked for Xm Ys` / `Thinking…` toggleable disclosure expanding full tool calls (tool name, args summary, output/error, duration) and reasoning trace.
  - **Assistant Messages**: incremental block-cached Markdown via OpenTUI `<markdown>` + `<code>` (tree-sitter syntax highlighting, GFM tables, lists, blockquotes, links, inline diffs, citations), footer actions (`Copy`, `Fork`, `Reply`).
  - **Proposed Plan Card**: bordered plan card with expand/collapse, `Copy`, `Save to workspace`.
  - **Subagent / Delegated Child Cards**: provider badge, status dot, elapsed time, attention badge, **`Enter` / `o` -> open subagent thread in native split pane** (or focus pane).
  - **Checkpoints & Turn Fold / Compaction / Handoff / Fork dividers**: revert/undo (`Alt+Z` / `u` on focused checkpoint), expand folded turns, jump to fork/parent/child.
  - **Turn jump navigation**: Previous turn / Next turn (`[[` / `]]` when viewing transcript).
  - **Settle bar** at end of settled threads (`Un-settle`).
- **Interactive Prompt Cards (Inline + Floating Trigger)**:
  - **Tool / Command / File / Permission Approvals**: `Approve` (`y`), `Allow Session` (`a`), `Decline` (`n`), `Cancel` (`c`) with exact command/path preview.
  - **Pending User Input (`ask_question`)**: step counter (`1/N`), question markdown, single-select / multi-select options (`1..9` keys + arrow toggle), option preview, freeform custom answer, Back/Submit/Dismiss.
  - **Secret Requests**: masked `••••` input fields (toggle reveal), provider reference selector, `Save securely` / `Decline`.
  - **MCP OAuth Sign-In**, **Worktree Layout Approval**, **Handoff Request**, **Peer Link Request**, **Feedback Request**.
- **Queued / Outbox Messages**: visible bar above composer (`Send now` / steer, `Edit in composer`, reorder up/down, remove).
- **Composer**:
  - Multi-line `<textarea>` (`Enter` sends, `Shift+Enter` or `Alt+Enter` inserts newline; configurable send shortcut).
  - Trigger menus (floating pane or inline popover):
    - `@` — workspace files/folders, threads, projects
    - `/` — local UI slash commands (`/project`, `/model`, `/theme`, `/clear`, `/diff`, `/files`, `/pr`, `/issues`, `/usage`, `/workflows`, `/settings`, `/connections`, `/scheduled`, `/preview`, `/detach`, `/quit`)
    - `$` — provider skills
    - `#` — project pull requests (planned; not yet implemented)
  - Prompt stash (`Ctrl+S` stash / browse stashes / restore / delete).
  - Footer controls:
    - Provider/Instance + Model picker (`Alt+M` / `<leader> m`)
    - Effort / Thinking / Traits picker (`Alt+E` / `<leader> e`, plus `Ctrl+Shift+.` / `Ctrl+Shift+,`)
    - Runtime / Permission Mode (`Supervised` / `Auto-accept edits` / `Auto` / `Full access`, `Alt+A`)
    - Interaction Mode (`Default` / `Plan`)
    - Environment + Local/Worktree toggle (`Alt+X` / `<leader> x`) + Base Branch picker (`Alt+G` / `<leader> b`)
    - Attach path / file via Files pane (`a`) or `@` mention
    - Send / Queue / Steer / Stop (`Esc`) / Resume

### 3.3 Secondary Panes & App-Wide Views
1. **Thread Details Rail (`DetailsSurface` / collapsible side strip)**: Environment, Workspace/Worktree, Open in Editor, Project Scripts (run script), Branch & PRs, Git Actions (`+N -M` -> opens Diffs), Repositories, Servers, Automations, Lineage/Side Chats, Usage Limits, Context Window meter.
2. **Diffs (`DiffSurface`)**: Scope selector (`Changes` vs base, `Uncommitted`, `Latest turn`, `Turn`, `Commit`), multi-repo switcher, base ref picker, file tree with `+N -M`, `<diff>` syntax-highlighted unified & side-by-side split view, whitespace toggle, inline review comments -> composer context, Git actions (stage, unstage, commit, push, pull, create/switch branch, worktree cleanup).
3. **Files (`FilesSurface`)**: Workspace file tree, fuzzy file picker (`Ctrl+P`), project content search (`Alt+Shift+F` / `<leader> /`), syntax-highlighted `<code>` preview with line numbers & open-in-editor.
4. **Pull Requests (`PullRequestsSurface`)**: Filter bar (involvement, state, sort, repo, host, search, saved views), stacked PR list, PR Detail (`Summary` + CI checks, `Timeline` comments/reactions, `Code` diff + review drafts/inline replies, `Artifacts`), actions (Approve, Merge/Squash/Rebase, Checkout in thread/worktree, Link PR to thread, Ask agent).
5. **Issues (`IssuesSurface`)**: Linear/Jira/GitHub issue list with filters (state, involvement, sort, host, assignee, labels, search, saved views), Issue Detail (description, labels, assignee, comments + composer, linked threads, launch new thread from issue).
6. **Terminal (`TerminalSurface`)**: Local native split mode -> spawns real shell pane in thread worktree `cwd` via active mux provider. Single-pane / remote env -> T3 server-backed PTY session (`terminalSession`) with live VT output, input forwarding, resize, new/split/clear/close.
7. **Preview & Media (`PreviewSurface`)**: Active preview tabs & tunnel URLs, open in system browser (`open`/`xdg-open`), screenshot/image rendering via OpenTUI `<image>` (Kitty graphics where supported, halfblock/text metadata fallback).
8. **Command Palette (`OverlaySurface`)**: `Ctrl+K` (or `Super+K`; `<leader> p`) — fuzzy search across all stock groups: Actions (`>` prefix), Recent Threads, All Threads & Message Search, Projects, Settings sections, Theme/Appearance switchers, Pane/Mux actions (`Focus`, `Close Pane`, `Detach`, `Quit`), plus `Ctrl+P` File Picker and `Alt+Shift+F` / `<leader> /` Content Search modes.
9. **Workflows (`WorkflowsSurface`)**: Environment selector, `All` vs `Queue` (needs-you) feed, run progress steps, inline workflow question response, linked thread/PR/issue references, workflow definition viewer/editor.
10. **Usage & Quotas (`UsageSurface`)**: Time window (`24h` / `7d` / `30d` / `90d`), Metric tabs (`Cost` `c` / `Tokens` `t` / `Limits` `l`), hero totals, ASCII/Unicode stacked bar chart by provider, token breakdown (cached/uncached/output/savings), Model & Day breakdown tables, and live Quota Limits progress bars with reset countdowns.
11. **Scheduled Tasks (`ScheduledTasksSurface`)**: List, create, edit, enable/disable, delete, run-now, delivery history & open spawned thread.
12. **Connections, Peer Links & Handoff (`ConnectionsSurface`)**: Primary/Remote/Relay environments status, Add/Pair remote server (`url` + pairing token or bearer token), Peer links & pairing codes, Active client sessions & revoke, Load balancing & PR routing permissions, Thread Handoff wizard.
13. **Settings (`SettingsSurface`)**: Left section nav + scoped search covering every stock section: General, Appearance (live theme & dark/light switching), Chat, Threads, Archived, Diffs, Worktrees, Projects & Scripts, Providers, Tools/MCP, Keybindings (view/edit/reset), Connections/Environments, Access/Sharing, Source Control & Issues, Scheduled Tasks, Secrets, Maintenance/Storage, Diagnostics (live processes, spans, failures), Labs, About.

---

## 4. Terminal-Safe Keybinding Map

T3 Code uses `Mod` (`Cmd` on macOS, `Ctrl` on Linux/Windows). Terminals either forward Kitty keyboard protocol modifiers OR standard `Ctrl`/`Alt` sequences. `t3pane` supports **both** (matching Kitty `super` when forwarded, plus terminal-safe `Ctrl`/`Alt` bindings everywhere, customizable in `~/.t3/userdata/tui-keybindings.json` with one-time migration from legacy `~/.config/t3pane/keybindings.json`):

| Action | Stock T3 Code | `t3pane` Terminal Binding |
|---|---|---|
| Command Palette | `Mod+K` | `Ctrl+K` (and `Super+K` under Kitty) |
| Go to File | `Mod+P` | `Ctrl+P` |
| Search Project Contents | `Mod+Shift+F` | `Alt+Shift+F` / `<leader> /` |
| Toggle Sidebar | `Mod+B` | `Ctrl+B` |
| Focus Next / Prev Pane | `F6` / `Shift+F6` | `F6` / `Shift+F6` |
| Back / Forward History | `Mod+[` / `Mod+]` | `Alt+[` / `Alt+]` |
| New Thread | `Mod+N` / `Mod+Shift+O` | `Ctrl+N` / `Alt+N` |
| Toggle Diffs Pane | `Mod+D` | `Ctrl+D` (outside editor) / `Alt+D` |
| Toggle Terminal | `Mod+J` | `Ctrl+J` / `Alt+T` |
| Toggle Thread Details | `Mod+Shift+B` | `Alt+I` |
| Toggle Right Panel | `Mod+Alt+B` | `Alt+R` |
| Close Active Secondary Pane | `Mod+W` | `Ctrl+W` / `Alt+W` |
| Reopen Closed View | `Mod+Shift+T` | `Alt+Shift+T` |
| Find in Thread | `Mod+F` | `Ctrl+F` |
| Model Picker | `Mod+Shift+M` | `Alt+M` |
| Effort Picker | `Mod+Shift+E` | `Alt+E` |
| Permission Mode Cycle | `Mod+Shift+A` | `Alt+A` |
| Workspace Mode (Local/Worktree) | `Mod+Shift+X` | `Alt+X` |
| Branch Picker | `Mod+Shift+G` | `Alt+G` |
| Stash Prompt | `Mod+S` | `Ctrl+S` |
| Settle Thread | `Mod+Shift+S` | `Alt+S` |
| Pin Thread | `Mod+Shift+P` | `Alt+P` / `p` (in sidebar) |
| Previous / Next Thread | `Mod+Shift+[` / `]` | `Alt+Up` / `Alt+Down` |
| Jump to Thread 1..9 | `Mod+1..9` | `Alt+1..9` |
| Open Usage | `Mod+U` | `Ctrl+U` / `Alt+U` |
| Open Pull Requests / Issues / Settings | Palette / Rail | `Alt+Shift+P` / `Alt+Shift+I` / `Ctrl+,` / `Alt+,` |
| Stop / Interrupt Run | `Esc` | `Esc` in NORMAL mode (first `Esc` leaves composer INSERT) |
| Undo / Revert Checkpoint | `Mod+Z` | `Alt+Z` (outside editor) |
| Detach Session (keep daemon warm) | — | `Ctrl+Shift+Q` / Command Palette `Detach` |
| Quit Session (close all panes) | `Mod+Q` | `Ctrl+Q` / Command Palette `Quit` |
