# <Project> <name> queue

<Successor to `queue-<previous>.md` (closed <date>, a record only).> `next-session` runs from this file.

<Waits for queue-<other>.md: starts when it closes. | Waits for queue-<other>.md <id>: starts when it's DONE.>

<Re-opened <date>: <why>.>

**Goal.** <One sentence.>

**How the queue runs.** With the `session-queue` skill (workflows, principles, parallel sessions). Only this project's specifics are below. The queue folder is <committed | ignored by git: never stage it>.

**Memory.** The handoff is one line in the `<memory-name>` memory, replaced each session <or, if the host has none, in each topic file's session notes>.

**Branching.** <work on main | branch per session | branch for risky sessions> (chosen <date>; see the skill's Branching section).

<**Base.** <branch> (chosen <date>; merges into main at close, with approval; see the skill's Branching section).>

**Parallels.** <off | auto> (chosen <date>; see the skill's Parallels section).

**Auto-start.** <off | on: start building without waiting when there's nothing to decide> (chosen <date>; see the skill's Auto-start, Auto-commit, and Clear section).

**Auto-commit.** <off | on: commit and merge without waiting when the Checks and review pass> (chosen <date>; see the skill's Auto-start, Auto-commit, and Clear section).

**Clear.** <on: clear the conversation when I type next-session | off> (chosen <date>; see the skill's Auto-start, Auto-commit, and Clear section).

**Notify.** <off | on: push a notification when a session stops for my decision or approval> (chosen <date>; see the skill's Notifications section).

## Checks
Keep at 0 / green after every session:
- <tests, e.g. `pytest`>
- <linters / type checks>
- <build warnings>
- A <medium> `/code-review` of each session's diff before its commit.

## Worktree setup
For a parallel session in a git worktree:
- <State: e.g. set `APP_DATA_DIR` to a folder of its own>
- <Ports: e.g. use ports other than 5173 / 5000>
- <Dependencies: e.g. the main checkout's `.venv` by full path; `npm ci` only if the frontend is touched>

## Sessions

| # | Session | Topic file | Status | Model |
|---|---|---|---|---|
| 1 | <What it does, in a few words>. **Starts with its discussion** | `<name>/<topic>.md` | TODO | <model> |
| 2 | <What it does, in a few words> | `<name>/<topic>.md` | TODO | <model> |
| 3 | <What it does>. **Branch** (risky: <why>) | `<name>/<topic>.md` | TODO (after 1) | <model> |

<Ordering notes, e.g. "2 and 4 don't depend on each other. 5 comes last.">

<## User tests (only while a test the user runs by hand is open; see the skill's User tests section)
- [ ] <id> (<short name>): <what to test>; details in `<name>/<topic>.md`>

<## History (only once the queue has been closed and re-opened; oldest first)
- <date>: closed (<why>)
- <date>: re-opened (<why>)>
