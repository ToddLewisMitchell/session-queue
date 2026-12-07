---
name: session-queue
description: Run a project as a Markdown queue of sessions (queue file + topic files, a go-ahead before building, discussion first, risk lines, approval before commits, optional auto-start and auto-commit, a Parallels setting for parallel worktrees, and optional notifications). Use for `next-session`, `parallel-session <id>`, or starting, showing, adding to (`Add to the queue:` or `Enqueue:`), reordering, dropping from, pausing, changing the settings of, or closing a queue (`queues/queue-*.md`).
---

# Session queue

Long projects are split into **sessions**, each sized to fit one conversation. A short **queue file** says what's next. A **topic file** per session holds its discussion, plan, and notes. Every session starts from those files, so nothing depends on an earlier conversation.

## Files

```
queues/                           always this name, at the project root (the plugin looks only here)
  queue-<name>.md                 queue file: goal, project rules, session table
  <name>/<topic>.md               one topic file per session or to-do
```

- **Queue file: short** (≤ about 500 lines), because every session reads it all. Only what `templates/queue.md` holds.
- **Topic files: everything else.** The user's words, quoted and dated. Decisions, open questions, plans, and `## Session notes` appended by each session.
- **Active queue.** A queue started to run after another has a line under its title, `Waits for queue-<name>.md: starts when it closes.` While that queue is open, the waiting one isn't active. A queue set aside while the user works in another has a line under its title, `Paused <date>: <why>.` It isn't active while another open queue is neither paused nor waiting, unless a session runs in it (an `IN PROGRESS` row). Every other open queue is active. A queue name always reaches a waiting or paused queue. On the user's word ("pause the docs queue"), add or delete the `Paused` line yourself.
- **Git.** The queue file records whether its folder is committed (many users ignore `queues/` because notes are private). Never stage an ignored queue folder. In a committed one, stage only this session's own edits (`git add -p`), never another session's claim or notes.
- **Templates:** `templates/queue.md`, `templates/topic.md`.
- **The user may edit these files by hand.** Their edits are authoritative: never undo or "repair" one unasked. If the table or a Status can't be read as below, a topic file named in the table is missing, or a queue file isn't at `queues/queue-<name>.md` (renamed, or the folder moved), stop and ask rather than guess.

**Session table:** `| # | Session | Topic file | Status | Model |`
- **#**: a short id (`1`, `2b`, `R3`). Never renumber. **Rows are in run order** (`next-session` takes the first runnable one), so insert or move a row to where it runs; ids may end up out of sequence.
- **Status:** `TODO`, `TODO (placement not decided)` (held by the user; doesn't run until placed), `TODO (after X)` / `TODO (last)`, `TODO (folded into X, pending)` (workflow 2, step 4), `IN PROGRESS <date> (<stage>; <session>)`, `PAUSED <date> (<why>; <where the partial work is>)` (workflow 3, Stopping early), `DROPPED <date> (<why>)` (workflow 2), or `**DONE <date>** (committed <hash>; outcome)`. In a committed queue folder, the hash isn't known until after the commit: write `DONE <date> (outcome)` in the session's commit (a parallel session's: in its merge commit), then add `committed <hash>;` right away and commit just that line as `Record <id>'s commit hash`. The session's approval covers this follow-up commit, so the session ends with nothing left uncommitted.
- **IN PROGRESS is a claim.** A session sets its row to `IN PROGRESS <date> (<stage>; <session>)` when it starts. Stages: `scope` while it waits for the go-ahead (`discussion` if it starts with one), then `building` once the user says go, then `waiting for approval` once the commit is proposed. `<session>` is the name other conversations message it by (see **Messages between sessions**); it stays through every stage, and is left out if the host has no messaging. Treat any `IN PROGRESS` row as running. A crashed or abandoned session leaves a stale claim: only the user clears it (back to `TODO`, or `PAUSED` if it left partial work), so ask rather than take a claimed row over. A go-ahead ("go") doesn't clear a claim, and a ★ option is never to take one over. If its named session isn't in `ListAgents`, say so when asking.
- **Model:** whenever a row's Model differs from this conversation's (an empty cell means the current model), name its model, ask the user to switch with `/model`, and **wait**, building nothing. Don't offer to run it on the current model instead; the user can ask for that. Never switch yourself, including by starting an agent on another model.

## Principles
1. **Ask only real questions:** ones whose answer changes what gets built and that the topic file, the code, or a sensible default can't settle. Give options only when a reasonable user might pick each of at least two (no strawman to make a pair), each with a risk line, the recommended one ★. Spell out each option as a reply the user can give (not "that"), never as a command such as `next-session` or `parallel-session <id>`: a command starts a workflow and doesn't answer the question. State your own choices plainly ("I'll compute it in the existing route"), not as options, with a risk line only when the risk isn't low.
2. **Never commit, push, merge, or publish without the user's approval,** except the commits and merges the **Auto-commit** setting allows. Propose a commit message instead. Where the plugin's hooks module runs, it enforces this while a queue is open: a commit or merge brings up a permission dialog unless **Auto-commit** is `on` or the user's latest message was a short approval (such as "commit", or "yes" to a commit proposal) or picked your recommended option when that option was the commit ("use your recommendation"), a push always does, and a subagent's commit, merge, or push is refused. The dialog is a backstop: still wait for the user's approval in the conversation before running the command.
3. **Every session waits for a go-ahead** after presenting its scope, even with nothing to decide (say "Nothing to decide"), unless **Auto-start** is `on`. Sessions that "start with their discussion" present their questions (Principle 1), and the go-ahead carries the decisions.
4. **Spike before queueing** a feasibility claim you can't verify. Split long plans into several sessions.
5. **Don't re-derive or re-litigate** what a topic file records as decided.
6. **Targeted edits only** to the queue file, never a full rewrite. Another session may be editing it.
7. **Document as you go:** remarks in code, decisions and notes in the topic file, and a one-line handoff in memory that replaces the last one (or, if the host has none, in the topic file's session notes). A parallel session writes its handoff in its session notes instead, so it can't overwrite another's.
8. **Name sessions, not just ids.** The user doesn't have the table open. Everywhere outside the queue file (replies, questions, commit proposals, notifications, and messages), follow each session id with a short name of two to four words from its Session cell, every time it appears, not just the first: "R22 (CSV export) waits for R19 (date parser)", never "R22 waits for R19".

## Settings
Each setting (Branching, Parallels, Auto-start, Auto-commit, Clear, Auto-advance, Notify) is a queue-file line in the form `**<Name>.** <setting> (chosen <date>; ...)`. Keep that form: the plugin reads these lines and shows them under the prompt. The user can change one any time: a targeted edit, with the date.

Where the plugin's hooks module runs, the user can also change one with a slash command (`/queue-parallels`, `/queue-autostart`, `/queue-autocommit`, `/queue-autoclear`, `/queue-autoadvance`, or `/queue-notify`, then the value and, with two active queues, the queue's name), see the queue with `/queue` (workflow 6), delete a row and its topic file with `/queue-remove <id>`, and set a queue aside or take it back with `/queue-pause [name]` (the why from its `PAUSED` row) and `/queue-resume [name]`. Unnamed, with two to four active queues, a command the user typed lists them in a dialog to pick from. These edit or read the queue file with no model turn: don't redo a change one reports.

## Branching
The user picks one of three modes when the queue starts. Always use the full mode names. Read `references/branching.md` only to explain the options, at queue start or when the user asks to change modes. Missing means **work on main**.

"Main" means the repo's default branch (often `main` or `master`). Find it with `git symbolic-ref refs/remotes/origin/HEAD`, or by which one exists. If both exist and there's no remote, ask.
- **work on main**: commit each session on main.
- **branch per session**: work on `q/<id>-<slug>` from an up-to-date main. After approval: commit, merge main in first if it moved on, rerun the Checks, merge into main (`--no-ff`), delete the branch.
- **branch for risky sessions**: main, except rows marked **Branch** (judged risky by the user or a topic file). Those follow branch per session.

An abandoned branch session leaves main untouched. Ask before deleting an unmerged branch.

**Merge conflicts:** stop. Show the conflicting files and a proposed resolution, with a risk line, and resolve only after the user says go. Then rerun the Checks before going on.

## Notifications
The queue's **Notify** line is `on` or `off`; missing means **off**. When it's on, read `references/notifications.md` at the start of the session. A notification never counts as approval.

## Parallels
The queue's **Parallels** line is `off` or `auto`; missing means **off**. It sets how much runs in parallel (workflow 4). An older `ask` reads as `off` (its offers were unreliable), as do an older **Pace** line's `economy` and `balanced`; Pace `speed` reads as `auto`. An older line becomes a **Parallels** line when changed. Parallel sessions don't use fewer tokens than running the same rows one after another: they finish sooner but use up limits faster. Each one usually needs main merged in and the Checks rerun, may conflict with another session, and needs its own Worktree setup. A background agent also adds its report to the conversation that launched it.
- **off:** one session at a time. Don't offer, suggest, or list parallel sessions or splits. Run one only when the user types `parallel-session <id>`, or in workflow 3, step 1's case (another session holds the main checkout, or a `PAUSED` row's work is in a worktree), which applies under either setting. Slowest overall, cheapest.
- **auto:** the setting is the user's standing yes. In `next-session`'s scope message (workflow 3, step 2), start every eligible row, with no cap, each as a background agent, and say in one line which ones started and which were held back, and why. List eligible rows that need a new conversation (workflow 4) for the user to open. Offer splits for any independent part. Commits and merges still wait for approval (unless **Auto-commit** is `on`). A usage limit can stop every running session at once; when the user is back, check the `IN PROGRESS` rows.

**When:** only in `next-session`'s scope message, and only under `auto` (apart from workflow 3, step 1's case). Never anywhere else: not at the end of a session, and not when a task is added.

A change to the setting applies from the next scope message and doesn't stop running sessions.

## Auto-start, Auto-commit, and Clear
An older queue's **Go-ahead** and **Commits** lines mean the same as **Auto-start** and **Auto-commit** (`auto` is `on`; `ask` and `approve` are `off`), and become the new lines when changed.

**Auto-start:** `off` or `on`; missing means **off**. With `on`, a session whose scope message has nothing for the user to answer goes straight on to building (workflow 3, step 4), without waiting or notifying. It still waits when there's anything to answer: a question (Principle 1), a model switch, a split offer, a `PAUSED` row's blocker, another running session or stale claim, or a session that starts with its discussion.

**Auto-commit:** `off` or `on`; missing means **off**. With `on`, when the end-of-session list (workflow 3, step 6) is complete, the session commits without waiting, merges where the branching mode or a parallel session calls for one, and then tells the user the commit message and hash. It still stops for approval when a Check fails beyond the recorded baseline, the code review couldn't run or left a finding unresolved, the end-of-session re-read found new items or changed decisions, or a merge conflicts. A work-in-progress commit when pausing still asks (**Stopping early**), in the conversation, since with `on` the plugin brings up no dialog for it. Pushing and publishing always need approval.

**Clear:** `on` or `off`; missing means **on** (an older queue's `auto` means `on`, and any other word means `off`). With `on`, the plugin's hooks module runs `/clear` when the user types `next-session` in a conversation that already has messages, and then runs `next-session` in the fresh conversation. While a background agent of that conversation is still running, the clear can't run, so it doesn't run `next-session` either: it says why, for the user to send it again once the agent finishes. A session never runs `/clear` itself. On a host without hooks modules, `on` does nothing.

**Auto-advance:** `off` or `on: until <n>% of the weekly usage limit`; missing means **off**, and it's set only by the user (`/queue-autoadvance <n>%`, which also sets Auto-start, Auto-commit, and Clear to `on`). With it on, the plugin's hooks module types `next-session` itself, after a 15-second toast the user can cancel by typing; if a background agent of the conversation is still running then, it waits for it (up to 30 minutes). It does this when a session's row goes DONE, and only while Auto-start, Auto-commit, and Clear are still `on`, nothing is `IN PROGRESS`, the next row isn't `PAUSED` and runs on the current model, and the weekly usage is under the line's percentage (with the 5-hour usage at 98% or more, it waits for that window's reset time first, and stops if it has none). A session does nothing for it beyond ending as usual, and never writes `next-session` itself to advance. Stopping for the user (a question, a failed check, approval) leaves the row unfinished, which stops it. A row that starts with its discussion is started too: it presents its questions and waits for the decisions (notify if on).

## Messages between sessions
Some hosts let one conversation message another on the same machine (for example, `ListAgents` to find sessions and `SendMessage` to send). A session learns its own name from `ListAgents` and writes it in its claim. Without messaging, the user is the only messenger.

When a conversation changes something a running session needs (a task folded in; a decision, correction, or question added to its topic file; a change to its row's scope or placement), it messages the session named in that row's claim. **Read `references/messaging.md`** before sending or answering a message, folding a task into an `IN PROGRESS` row in another conversation, or settling a `TODO (folded into X, pending)` row.

## Workflows

### 1. Start a queue
**Read `references/start-queue.md` before asking the user anything.** It covers an existing open queue, the goal and name, git, branching, Parallels, Notify, Checks, Worktree setup, and roll-overs from workflow 5.

### 2. Add a task
"Add to the queue: <task>" and "Enqueue: <task>" mean the same.
1. **Pick the queue:** the one the user named, else the active queue; with two active queues, ask.
   - **Place it yourself.** Never ask where it goes, or to confirm your choice. The user's placement wins; otherwise pick the best from the topic files and the code: its own row, ordered by dependencies and shared files, or folded into another session (step 4) when that's clearly better (e.g. a small task in the same files). Tell the user in one line where it went and why, with a risk line if the risk isn't low.
   - **Several tasks at once:** place each one separately, by the rule above. New tasks that belong together can share a session: give the first its own row and fold the others into it. Tell the user where each went, one line per task.
   - If it's folded, go to step 4 instead of steps 2–3. Otherwise, write a topic file from `templates/topic.md`: the user's words with the date, the placement and why, what's known, and open questions (Principle 1; none is fine).
2. Add a row at the chosen place with a targeted edit (`TODO`, or `TODO (after X)` / `TODO (last)`). Use `TODO (placement not decided)` only if the user asks to hold it. Update the ordering notes if needed.
   - **Reordering** means moving the row's line to its new place, then updating any Status constraints and ordering notes it contradicts. `DONE` and `DROPPED` rows stay put.
   - **Moving** a task to another queue, on the user's word: give it a row there (placed as in step 1) and move its topic file into that queue's folder. Set the old row to `DROPPED <date> (moved to queue-<name>.md as <id>)`, its Topic file cell pointing at the new path. An `IN PROGRESS` row isn't moved from outside its session.
   - **Dropping** a task, only on the user's word: set its row to `DROPPED <date> (<why>)` and keep the row and topic file as a record. For a task folded into a `TODO` or `PAUSED` row, take `+ <short title>` out of that row's Session cell and mark its `## Folded in` section dropped. If the row has partial work on a branch, ask before deleting the branch (see **Branching**). Never drop an `IN PROGRESS` row from outside its session; message it (see **Messages between sessions**), or let the user tell it. Only `/queue-remove` deletes a row outright, with its topic file unless another row names it.
3. **No parallel offer or start,** whatever the Parallels setting (see Parallels, **When**).
4. **Folding a task into another session X** (instead of giving it its own). On your own (step 1), fold only into the session running in this conversation or a `TODO` row; into a `PAUSED` row only when the user asks, since it widens work already under way. Never fold into, or suggest folding into, a session running in another conversation (an `IN PROGRESS` row this conversation doesn't own) unless the user asks. Write the task into X's topic file, not a topic file of its own. Add a `## Folded in` section there with the user's words and the date, what's known, and open questions (Principle 1).
   - into the session running in this conversation: no row of its own and no message. Tell the user it's added to this session's scope. Risk: low.
   - into a `TODO` or `PAUSED` row: no row of its own. Add `+ <short title>` to X's Session cell, so the table still shows it. Risk: low, because X reads its topic file when it starts or resumes.
   - into an `IN PROGRESS` row in another conversation: a placeholder row and a message (`references/messaging.md`). Risk: medium, because X may already be past building.

### 3. `next-session`
1. **First, the missing hash:** if the last DONE row has no commit hash (its session stopped before recording it), find its commit with `git log` and add `committed <hash>;` to it, before anything else in this step, even if the session then stops to ask something.
   **Pick the queue:** the one the user named (`next-session docs` runs `queue-docs.md`), else the active queue (see **Files**), without asking. Only with two active queues, ask. If the picked queue has a `Paused` line, delete that line (the plugin's hooks module already has, where it runs): running a session resumes it. **Switching queues:** if another active queue has no `IN PROGRESS` row, offer in the scope message to pause it: `Paused <date>: <why>.` under its title (the why from its `PAUSED` row, else `switched to <name>`). ★ Pause it. Risk: low, since `next-session <name>` or `/queue-resume` takes it back. Or keep both active. Risk: medium, since unnamed `next-session` and commands then ask which. It isn't a question for Auto-start (building doesn't wait for it), and never pause unasked. Read the queue file, the topic file of the first runnable `TODO` or `PAUSED` row, and the project memory. Where the plugin's hooks module runs, the prompt arrives with the queue file and the first `TODO` or `PAUSED` row's topic file attached: don't read them again, except to check for changes or before editing one. If only unplaced rows are left, ask the user to place them. Skip `IN PROGRESS` and `DROPPED` rows, and rows folded into another. A `PAUSED` row resumes from its session notes and partial work, in its worktree or on its branch, and finishes by the branch-per-session steps in every mode. If it paused on a blocker, ask whether it's cleared. If the main checkout has uncommitted changes (other than an untracked `.claude/worktrees/`), ask whether another conversation is running a session before starting here.
   - **Another session running:** if an `IN PROGRESS` row isn't this conversation's, name it to the user (it may be stale; see Status). Check the picked row could run beside each one (as in workflow 4: not ordered after it, no overlapping files), saying how sure you are; if not, say why and ask whether to wait. A `PAUSED` row's worktree isn't a running session. A running session with no worktree in `git worktree list` (a row's worktree is the one on its `q/<id>-<slug>` branch) holds the main checkout, even if its claim looks stale. Never run beside it in the main checkout: if the picked row could run beside it, offer exactly two replies, to run it as a parallel session in its own worktree (★) or to wait, and with a yes run it by `references/parallel-sessions.md`. A `PAUSED` row whose work is already in a worktree needs no such offer: say it resumes there, as a parallel session.
2. **Claim the row** (`IN PROGRESS`, see Status), re-reading it first: if another conversation claimed it since step 1, go back to step 1. **Present the scope in one message:** the work, with your own choices stated plainly; the questions for the user, or "Nothing to decide" (Principle 1); the model; and the branch (if any). In the same message, under Parallels `auto`, start parallel sessions (workflow 4), one line each with a risk line; under `off`, say nothing about running other rows in parallel. Then **wait for the user's go-ahead before building** (notify if on), unless **Auto-start** is `on` and nothing needs an answer. Their reply also answers any split offer.
3. If the session starts with its discussion, the go-ahead waits for the user's decisions. Record them in the topic file.
   - **Split before building** (Parallels `auto` only). In the scope message (step 2), check whether any parts touch different files and don't depend on each other's design. If so, offer to split them off, with a risk line that says how sure you are they're independent. With a yes, give each part its own placed `TODO` row (not ordered after this one) and a topic file holding the decisions it needs, so it doesn't start with a discussion. Keep one part in this session, and offer the new rows per workflow 4. A session that starts with its discussion offers no splits unless the user asks.
4. After the go-ahead, re-read the topic file and the row, and raise any change made since step 2 with the user before building. Then set the stage to `building`, and create the session branch if the mode calls for one.
5. Do the work, keeping the **Checks** clean. If they're quick, run them first for a baseline. A Check that fails without this session's changes (in the baseline run, or on the starting commit): say so, record it in the session notes, and leave it unless the user says to fix it. If a message says this session's topic file or row changed, re-read it, and tell the user about any new task before building it (see **Messages between sessions**).
6. **End of session:**
   - re-read the topic file and the queue row for changes since the go-ahead (such as a `## Folded in` section or a hand edit). Do new items or ask the user to carry them over, and raise changed decisions with the user, before the rest of this list;
   - the Checks pass, or fail only as the recorded baseline did (give the counts);
   - the code review named in the Checks (e.g. `/code-review`) has run on the diff, with findings applied or explained. Reading the diff yourself doesn't count. If it can't run here, say so in the commit proposal and ask whether to commit without it;
   - session notes are in the topic file;
   - the one-line handoff, saying DONE, is written (Principle 7);
   - the row says `IN PROGRESS <date> (waiting for approval; <session>)`, and a commit message is proposed (notify if on). With **Auto-commit** `on` and nothing to stop for, skip both and commit now.

   After approval (or with **Auto-commit** `on`): commit, and merge if on a branch. Mark the row DONE and settle any pending rows folded into it (`references/messaging.md`), then record the hash (see Status). Name the next session and its model. Unless **Clear** is `on` (an older `auto` counts), suggest `/clear` before typing `next-session`, so the next session starts from the queue files rather than this conversation; if the model differs, also tell the user to switch (`/model`) first.

**Stopping early.** On a blocker, when the user stops it, or when it can't finish before the conversation is summarized, pause instead of pushing on (notify if on):
- **Partial work:** ask where it goes. ★ A work-in-progress commit on the session's branch (`q/<id>-<slug>`, created now if the mode had none, then switch back to main), so main stays clean. Leave the queue folder out of that commit, so the `PAUSED` row stays on main. Risk: low. Or leave it uncommitted in place. Risk: medium, because the next session in this checkout starts on top of it. A parallel session's work stays in its worktree.
- **Session notes:** what's done, what's left, why it stopped, and where the partial work is. Write the one-line handoff (Principle 7).
- **Row:** `PAUSED <date> (<why>; <where the partial work is>)`. Pending rows folded into it stay pending; it settles them when it commits after resuming.

### 4. Parallel sessions in git worktrees
**Eligible:** a placed `TODO` row (not folded into another) that isn't ordered after the current session, and whose files don't overlap the current session's (judged from both topic files and `git status`). **Say how sure you are.** A row that starts with its discussion can't run as a background agent (it can't ask the user), so it runs only in a new conversation the user opens. The same goes for a row whose Model differs from this conversation's: a background agent runs on this conversation's model, so never give it another, and in the new conversation the user switches with `/model`. For other rows, Parallels `auto` (or the user's `parallel-session <id>`) is the agent's go-ahead; in a new conversation, present the scope and wait as in workflow 3, step 2. Under `off`, none start unless the user types `parallel-session <id>` or says yes in workflow 3, step 1's case.

**Running one** (`parallel-session <id>`, `next-session` beside a session in the main checkout, a yes to an offer, or Parallels `auto`): read `references/parallel-sessions.md` first.

### 5. Close or roll over
When the goal is met, the work moves to another goal, or the queue file passes about 500 lines:
1. mark it closed: a line `Closed <date>, a record only.` under the title;
2. start a successor with the open rows (workflow 1, as a roll-over);
3. point the memory at the new file (only this queue's entry, if there are two).

A queue waiting for the closed one: on a roll-over, point its `Waits for` line at the successor, so it keeps waiting. Otherwise it becomes active: tell the user it's next, and point the memory at it.

### 6. Show the queue
For "where's the queue?" or similar. Read only the queue file, `git worktree list`, and `ListAgents` (if the host has it); change nothing. Show each open row (id, title, status), what `next-session` would run next and on which model, any `PAUSED` reasons, and any `IN PROGRESS` claim whose named session isn't in `ListAgents` (possibly stale; without messaging, say you can't tell). With two open queues, show the one the user named, else each active one, then any paused one (its why) and any waiting one (what it waits for).
