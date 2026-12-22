# session-queue

**Save tokens and stay organized while working on a project with Claude Code.**

## Install
```
/plugin marketplace add ToddLewisMitchell/session-queue
/plugin install session-queue@session-queue
```

To try a local copy instead, point Claude Code at the folder: `/plugin marketplace add /path/to/session-queue`.

The settings in the prompt footer, the automatic `/clear` before `next-session`, the queue files attached to `next-session`, the commit guard, the `/queue` commands, and the queue pane come from a small hooks module in `hooks/`, written against Claude Code 2.1.322 (the clear, the attached files, the guard, and the commands against 2.1.328). On a version without hooks modules, none of them happens; the rest of the plugin is unaffected.

## Use

| You type | Claude does |
|---|---|
| "Start a queue for <goal>" | Checks for an open queue first, suggests goals from the repo, asks about git, branching, parallel sessions, and notifications, then about auto-start, auto-commit, and clear, then writes the queue file |
| "Add to the queue: <task>" or "Enqueue: <task>" | Places it where it fits best (or folds it into a related session) without asking, and tells you where and why (a list is placed task by task); writes a topic file and a row, or adds it to that session's topic file |
| `next-session` | Runs the next placed TODO session of the active queue (`next-session <name>` runs another one, resuming it if it was paused, and offers to pause the one you left) |
| `parallel-session <id>` | Runs that session in a git worktree alongside the current one |
| `/queue` (or "Where's the queue?") | Shows each open row, what runs next, the tests you still have to run by hand, and the settings, with no model turn. Asking in words also lists paused or stale sessions |
| `/queue-autoadvance <n>%` (or `off`) | Starts each next session by itself until <n>% of your weekly usage limit is used (80% if you give no number; see below) |
| `/queue-autoclear on` (or `off`) | Clears the conversation before `next-session` (see below) |
| `/queue-autocommit on` (or `off`) | Commits without asking when the checks and review pass (see below) |
| `/queue-autostart on` (or `off`) | Skips the wait when there's nothing to decide (see below) |
| `/queue-notify on` (or `off`) | Sends a notification (to your phone, with Remote Control connected) when a session stops for your decision or approval (see below) |
| `/queue-pane` | Opens the same list in a pane beside the chat that updates after every turn |
| `/queue-parallels auto` (or `off`) | Switches between off and auto (see below). Plain words ("Set the queue's parallels to auto") work where the hooks module isn't running |
| `/queue-pause [name]` | Sets a queue aside while you work in another: unnamed commands and `next-session` stop going to it. The reason comes from its paused session (see below). A session there that hasn't started building is paused with it |
| `/queue-remove <id>` | Deletes a row and its topic file (see below). To keep a record instead, use "Drop" below |
| `/queue-resume [name]` | Takes a paused queue back, so it's active again |
| "Drop <task> from the queue" | Marks it dropped and keeps it on record |
| "Close the queue" | Closes it as a record and starts a successor with the open rows, if any |
| "Re-open the <name> queue" | Replaces its Closed line with one Re-opened line, moves the older history to a list at the end of the file, and offers to pause the queue you were in |
| "Start a queue to run after this one" / "Move <task> to it" | Writes a second queue with the same settings, asking only its goal and name; it waits until the first one closes, so `next-session` keeps running the first without asking which |

## Why use it
- **Pick up exactly where you left off.** Type `next-session` in any new conversation and Claude knows what's next, what was decided, and why. No re-explaining, no "where were we?"
- **Spend fewer tokens.** Each session starts fresh and reads only a short queue file and its own topic file. A long project doesn't turn into one ever-growing, ever-costlier conversation. See [How it keeps token use down](#how-it-keeps-token-use-down).
- **Decide before Claude builds.** Real choices come up as options, each with a ★ recommendation and a risk line (for example, "Risk: medium, because the next session starts on top of uncommitted work"), and nothing gets built until you've chosen. Choices Claude can settle itself are stated plainly, not dressed up as questions. Less rework, fewer surprises.
- **You stay in charge.** Claude never commits, merges, or publishes without your approval, and suggests a commit message at the end of each session, unless you turn on auto-commit. Pushing and publishing always ask.
- **Quality doesn't slip.** Your tests, linters, and build checks must stay clean after every session, with a code review before each commit.
- **Choose how much runs in parallel.** Off (the default) runs one session at a time, and `parallel-session <id>` starts one beside it. Auto runs every safe session in parallel at once, and the prompt footer shows which setting is on.
- **Nothing to run or host.** It's plain Markdown in your repo, readable and editable by you, and it works with Claude Code's own worktrees and memory.

## How it works
A Claude Code plugin for running a long project as a **queue of sessions**, kept in plain Markdown.

- A short **queue file** (`queues/queue-<name>.md`) holds the goal, the project's checks, how to set up a parallel worktree, and a table of sessions.
- One **topic file** per session holds its discussion, decisions, and notes.
- Type **`next-session`** and Claude reads both, presents the scope, waits for your go-ahead, does the work, keeps the checks green, and proposes a commit message. Sessions can **start with a discussion** to settle choices first.
- **Your choice of branching**, made when the queue starts after Claude explains the trade-offs:
  - work on main;
  - a branch per session, merged into main when you approve;
  - main, with a branch only for sessions flagged as risky.

  In any mode, a queue can work on a long-lived **base branch** in place of main (`**Base.** <branch>`): sessions commit on it, risky sessions branch from it, and it merges into main only when the queue closes, with your approval even if auto-commit is on.
- **A Parallels setting**, chosen when the queue starts and changeable any time. It's shown in the prompt footer with every other setting, beside Claude Code's own modes (`queue · parallels: off · auto-start: on · auto-commit: off · auto-clear: on · auto-advance: off · notify: on`; with two active queues on different settings, `queue a · …` and `queue b · …`), and on the phone at the end of the hint line under the prompt. A change to any setting, by a command or a hand edit of the queue file, shows as a short toast (`Parallels → auto`). A queue from before the rename keeps working: its Pace line reads as off (economy or balanced) or auto (speed), an older Parallels ask as off, and its Go-ahead and Commits lines as auto-start and auto-commit (auto = on, ask = off). The next `next-session` renames those lines once, keeping what they say.
  - **off** (the default): one session at a time, and a parallel session only when you type `parallel-session <id>`. Slowest overall, cheapest. (An earlier `ask` setting, which offered up to two parallel sessions, was removed because its offers were unreliable.)
  - **auto:** when `next-session` presents a session's scope, every independent session starts as a background agent in its own worktree at once, with no cap (one that starts with a discussion or needs another model is listed for you to open in a new conversation), and Claude offers splits of independent parts. Fastest, but it uses up limits soonest and leaves more merges to approve. Commits and merges still wait for you.
- **Running sessions are claimed.** A session marks its row `IN PROGRESS` with its stage (scope, discussion, building, waiting for approval, or waiting for user test), so another conversation knows it's taken. Typing `next-session` in a second conversation names the running session, picks the next free row, and checks that the two can't clash. If the running one holds the main checkout, the new one runs in its own worktree, after your yes. Where the host lets sessions message each other, a conversation that changes a running session's topic file tells it right away. A task added to a running session keeps a placeholder row until it's done, and every session re-reads its topic file before proposing the commit, so a late addition isn't lost.
- **Tests you run by hand.** When a session's work needs a test only you can run (on your hardware, in another app), it either commits and adds a line to `<name>/user-tests.md`, kept out of the queue file so sessions don't load the tests (its row says `user test pending` until you report back; a failure becomes a new session), or, when it can't finish without your results, waits at the `waiting for user test` stage. `/queue` and the pane list the open tests by session and short name, with the path of the file that has them in full, and closing a queue asks whether they move to its successor.
- **Sessions can stop early.** If a session hits a blocker, you stop it, or it's too big to finish in one conversation, Claude pauses it. Its notes say what's done and what's left, and the partial work goes on a branch or stays in place, as you choose, so the next `next-session` picks up from there. Checks that were already failing before a session started are recorded as a baseline, not blamed on it. Merge conflicts are shown to you and resolved only with your go-ahead.
- **Fewer stops, if you want them** (each off by default, and shown in the prompt footer when on):
  - **auto-start:** a session with nothing to decide starts building right after showing its scope. Any question, model switch, or split offer still waits for you;
  - **auto-commit:** at the end of a session, Claude commits (and merges, in branch modes) without asking, but only when the checks pass and the code review is clean. A failing check, an unresolved finding, or a merge conflict still stops for you;
  - **auto-advance:** when a session finishes, the next one starts by itself after a 15-second toast (type anything to cancel). `/queue-autoadvance 70%` turns it on until you've used 70% of your weekly usage limit (80% if you give no number), and turns on auto-start, auto-commit, and auto-clear with it. It stops at anything that needs you: a question, a failed check, a paused session, a model switch, or no weekly usage reading (as with API-key billing). If the 5-hour limit is at 98% or more, it waits for the reset, then starts the next session (type anything to cancel), and stops if the window has no reset time. A session that starts with its discussion is started too: it asks its questions and waits for your answers, with a notification if notify is on.
- **Commits that can't slip through.** While a queue is open, a git command that makes a commit or a merge (`commit`, `merge`, `pull`, `cherry-pick`, `revert`, `am`, or `rebase`) brings up a permission dialog unless auto-commit is on (its row in the transcript then says it was auto-committed) or your latest message was a short approval ("commit", "go ahead and commit", or a "yes" to Claude's commit proposal; a question or "don't commit yet" isn't), and a `git push` always does. A subagent's commit, merge, or push is refused (a background session leaves committing to you), and so is force-staging a `queues/` folder that git ignores. While a queue has a base branch, a commit or merge that would land on main asks too, whatever auto-commit says. Claude still asks you in the conversation first; the dialog is the backstop.
- **A fresh context for every session.** Typing `next-session` in a conversation that's already been used clears it first (`/clear`), then runs `next-session` in the empty one. It won't clear while a background session is still running there. Turn it off per queue with the Clear setting.
- **A quicker start.** `next-session` arrives with the skill's instructions, the queue file, and the next session's topic file already attached, so Claude doesn't spend tool calls loading or reading them.
- **Settings and status without a model turn.** `/queue` shows the open sessions, what `next-session` runs next, and the settings. `/queue-parallels`, `/queue-autostart`, `/queue-autocommit`, `/queue-autoclear`, `/queue-autoadvance`, and `/queue-notify` change one setting in the queue file (for example `/queue-parallels auto`). `/queue-remove <id>` deletes a row from the session table and its topic file (kept if another row names it; a running row is refused). With two to four active queues, a settings command, `/queue-remove`, `/queue-pause`, or `/queue-resume` typed without a queue name lists them in a dialog to pick from (`/queue` shows them all). With more queues, or with no one to ask (a `-p` run), the reply lists them: add the name. `/queue-pane` opens the same list in a pane beside the chat that updates after every turn, with the running session marked ● and the next one ▶ (the settings stay under the prompt). `next-session` works in any case (`Next-session` too).
- **One queue at a time, or several.** An open queue is active unless it waits for another (`Waits for queue-<name>.md`, or one of its rows: `Waits for queue-<name>.md <id>`; a single session can wait the same way, as in `TODO (after R7 and queue-docs D3)`, and a wait naming a queue or row that doesn't exist is reported, since it may be a typo) or is paused (`Paused <date>: <why>.` under its title). Unnamed, `next-session` and the commands go to the active queue. To switch, run `next-session <name>`: it resumes that queue if it was paused, and offers to pause the one you left (or to close it, if it has no open sessions). A session there that hadn't started building is paused with it, so it isn't named as running every session; one that's building, or still open in another conversation, is offered to pause instead. `/queue-pause` and `/queue-resume` do the same by hand, and `/queue` lists a paused queue after the active ones, with its reason. With every queue paused, they all count as active again. Keeping two active at once is fine for unrelated work, but then each unnamed command asks which.
- **Optional notifications.** Turn them on when the queue starts, and Claude sends a notification when a session stops for your decision or approval. With Remote Control connected, it reaches your phone. `/queue-notify on` or `off` changes it later. Off by default, and never for routine progress. A session that dies from a usage limit or crash can't send one, so silence doesn't mean it's still working.

## How it keeps token use down
Every token in a conversation's context is paid for again on every turn. A long project run as one long conversation gets more expensive with each step, and gets summarized and loses detail. This method keeps each session's context small and focused.

**Less to read at the start of each session**
- **Fresh session per queue item.** Each session starts with an empty context (`next-session` clears the old one for you) and reads only what it needs. Old conversations aren't carried forward.
- **A short queue file.** About 500 lines and 12 KB at most, with one short line per session and a finished session's outcome in about 20 words. Every session reads it, so it's kept small on purpose: `/queue` and `next-session` warn when it passes either limit, and `next-session` offers to roll it over.
- **One topic file per session.** A session reads its own topic file, not every past discussion. Finished topics stay on disk but aren't loaded.
- **Closed queues are records.** When a queue is done or gets long, a successor carries over only the open rows. The old file isn't read again.
- **Short memory handoffs.** The next session learns where things stand from a few lines, not from re-reading the last conversation.

**Less work redone**
- **Decisions are written down.** A session doesn't re-derive or re-argue what a topic file records as decided.
- **Discussion first.** Every session shows its scope and waits for your go-ahead, and sessions marked "starts with its discussion" settle the choices first, so less work is built and then thrown away.
- **Spike before queueing.** A risky claim is checked in a small test first, before a whole session is planned around it. A spike or decision session that ends with nothing to commit is marked done as `no commit`.
- **Right-sized sessions.** Long plans are split so each session fits one conversation without being summarized midway.

**Less spent per step**
- **A model per session.** The Model column lets routine sessions run on a lighter model and saves the strongest one for the steps that need it.
- **Targeted edits.** The queue file is changed with small edits, never rewritten in full.
- **Parallel only as fast as you choose.** Parallel sessions don't use fewer tokens than running the same work one after another. Each one usually needs main merged in and the checks rerun, may conflict with another session, and needs its own worktree setup. A background agent also adds its report to the conversation that launched it. Off runs none unless you ask, and auto runs them all. Worktrees keep parallel sessions from clashing, which avoids redoing work after a conflict.

The savings depend on the project and haven't been measured. The biggest are usually the fresh session per item and the short queue file.

## Testing
`test/test_skill.py` is an end-to-end test of the skill. Each scenario builds a throwaway git repo, runs `claude -p` in it with this plugin loaded, and checks the queue, files, and git state it leaves behind. A small model grades the wording of replies.

```
python3 test/test_skill.py --list           # scenario names and descriptions
python3 test/test_skill.py --changed --dry  # scenarios your edits affect, with a cost estimate
python3 test/test_skill.py resume skip      # run scenarios by name
```

It needs the `claude` CLI on your PATH, and it runs on your own login: the full suite costs about $11. Sandboxes and transcripts go in `test/runs/`, which git ignores.

### Description trigger check
`test/trigger-eval.json` holds 21 prompts: 11 that should make Claude load the skill and 10 near-misses that shouldn't, such as Celery queues or a conference's "next session". It checks the skill's `description` line after an edit, using `scripts/run_eval.py` from Anthropic's skill-creator skill. Two settings matter, or the scores come out falsely low:

- Run it from an empty scratch folder whose `.claude/settings.json` turns this plugin off, so the installed copy doesn't compete with the test copy: `{ "enabledPlugins": { "session-queue@session-queue": false } }`.
- Use `--num-workers 1`. Parallel workers put their copies of the skill in the same folder, where they compete with each other.

```
cd <scratch folder>
PYTHONPATH=<skill-creator folder> python3 -m scripts.run_eval \
  --eval-set <repo>/test/trigger-eval.json \
  --skill-path <repo>/skills/session-queue \
  --model <model id> --num-workers 1 --runs-per-query 3 --timeout 90 --verbose
```

The description scored 20/21 on 2026-12-22. The only miss was "drop queue-remove from the list…", which never says "queue".

## License
[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/): free to share and adapt with credit, for non-commercial purposes only, under the same license. It may not be sold. See `LICENSE`.
