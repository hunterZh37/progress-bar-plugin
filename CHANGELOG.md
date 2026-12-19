# Changelog

Versions of the progress-bar plugin, newest first. Each line is the release commit. Full detail is in the git history.

## 0.38.2

- **Codex meter shows when codex was installed with nvm:** a session started from the Dock, an IDE or launchd has a short PATH (`/usr/bin:/bin`) without nvm's folder. The Codex probe ran `command -v codex`, found nothing, exited 127 and left only its lock (`codex-usage.probe`), so the meter never showed. Earlier checks passed only because their sessions started from a terminal with nvm on the PATH. codex is now found from the PATH, then the path saved by the last find (`.state/codex-path`), then the usual install folders (nvm with `$NVM_BIN` and the newest version first, volta, fnm, mise and asdf shims, bun, `~/.npm-global/bin`, pnpm, yarn, `~/.local/bin`, Homebrew, `/usr/local/bin`), and last the login shell (5 seconds at most). Its folder goes first on the PATH so `#!/usr/bin/env node` runs the node beside it. A session with `PATH=/usr/bin:/bin:/usr/sbin:/sbin:~/.local/bin` now shows `Codex 1% ───── 7d` (3 of 3 runs), where 0.38.1 showed none.
- **Why a meter is blank is written down:** each Codex probe writes `.state/codex-probe.json`: `{"at","ok":true}`, or `{"at","error"}` (`codex not found` with the PATH it searched, no reply, or no usable window). The panel still shows nothing.
- **claude found the same way:** the usage probe and the Connectors check use the same lookup for `claude` (an npm install of Claude Code under nvm had the same gap), saved in `.state/claude-path`. The shared shell text is in `hooks/findbin.ts`, and `tests/findbin_test.py` runs it for real against a fake home folder.

## 0.38.1

- **One probe per stale lock:** the usage meter and the Codex meter took over a lock over 30 minutes old in two steps (remove it, then make it again). A session that saw the old lock could remove the fresh one another session had just made, and both probed. For the Team meter that is an extra Haiku call on the plan. A takeover now first makes a marker folder named after the old lock's time (`max-usage.probe.<ms>`, `codex-usage.probe.<ms>`). Only one session can make it, and a late session loses there and never touches the fresh lock. A takeover whose session died midway is taken over after 2 minutes. Markers over an hour old are removed. Both meters share the one helper (`hooks/lock.ts`). A test plays every order of two and three sessions' disk steps: 512 of 4096 two-session orders probed twice before, none now.

## 0.38.0

- **Codex meter beside the usage meter:** the tab row now reads `Team 32% ━━─── 7d · Codex 1% ───── 7d`. With the usage meter on, one session per machine asks `codex app-server` for the rate limits every 30 minutes (JSON-RPC on stdio, no tokens) and saves them to `.state/codex-usage.json`. The window label comes from Codex (`7d` or `5h`). An old reading adds `· as of HH:MM`, no reading hides it, and in a narrow pane the meters move above the tabs, one line each when they do not fit together. A new **Codex meter** option (`codexMeter`, on) turns it off. No codex on the PATH or not logged in: nothing shows and nothing is said.

## 0.37.0

- **Topology and Log tabs removed.** The Status panel now has four tabs: List, Connectors, GitHub and Chat. `progress_report` ignores `reads` and `writes` from older callers.
- **Events log kept for the recap and auto-next.** `events.jsonl` still gets finishes, stuck jobs, problems, closed actions and channel results. Lines only the Log tab showed are gone: action added or run, stop and pause, and channel info lines. A stop or pause still shows a toast.
- **No log folder scan.** Logs are no longer scanned for errors, warnings or finishes, and `events.py` keeps only `add`. The grouper still reads `log-dirs.txt` for one thing: a stopped job whose newest log ends with a finish line shows under DONE, not PROBLEMS.
- **No unseen errors count.** The one-line status line drops `✖ N errors`. PROBLEMS rows still count as `✖ N problems`.
- **Status line not switched over:** the reason stays on the List tab above **▶ Turn on status line**. It is no longer logged as an event.

## 0.36.1

- **No empty progress bars:** a running row with no known progress (no done/total, or a total of 0) drew an empty dotted bar in the Status panel (`◐ Build Claude-Code-Setup repo  ┄┄┄┄┄┄┄┄┄┄  [x]` over `⎿ 36m`), which read as a broken bar. It now shows its state, run time and tool count in the bar's place: `◐ Build Claude-Code-Setup repo  running · 36m · 115 tools · last: Bash [x]`, and line two keeps the step without repeating the time. Rows with progress draw their bar as before. The status line and `/progress-bar` already drew no bar for such rows; tests now hold all three (and the grouper) to it.

## 0.36.0

- **No ghost rows:** background shell rows were ended only by the session that started them, when it read the task's finished notice. A session that restarted or exited first left them "running" for 30 min and their files on disk for good. Every session now checks every shell row against `ps` every 10 s: a gone process ends the row within about 15 s, and a leftover file (its session gone, or its session no longer tracking it) moves to `.archive/shells/`. A live process keeps its row whoever started it, an orphaned child (seen by its pids) included, and a row is never ended without a process list to check. A closed session removes its claim at once, so others take over its rows. Progress files whose session is gone, with no live pid, heartbeat or quiet window and an hour unwritten, move to `.archive/jobs/`.
- **Background forks show in their parent:** a session's background job run as its own forked session (`--fork-session`, `kind: bg`) now also writes its agents and jobs to `.lines/fork-<fork>-<parent>.txt`, so the session the person looks at shows them (a live 4/7 agent was missing).
- **Agent rows follow the agent:** a progress file naming a live agent of this session shows here even when its `session` is an old id (an agent resumed across a restart kept it, and the row vanished from the panel). A file whose agent finished or handed back, with no live pid, heartbeat or quiet window, goes to DONE and the archive at once instead of sitting stuck.
- **Orphans keep their rows:** a background task whose shell was killed while its command runs on (orphaned to pid 1) keeps its row until that process ends, whether the end came from the task notice, a Stop or the sweep.
- **`PROGRESS_BAR_HOME`:** stands in for `$HOME` for every file the plugin reads and writes, so test sessions keep their rows out of the real `~/.claude-progress` while their login uses the real `$HOME`.
- **Commands match whole words:** a background `sleep 62` no longer counts an older `sleep 621` as its process.
- **Status script in one process:** with python3, `statusline.sh` hands straight to `render.py --render` (the grouper under a name older builds never write, so an older copy rewriting `group.py` cannot pair with it), which reads the line files itself. The shell version started about fifteen processes, and on a loaded machine (load 20+, an antivirus scanning each exec) each cost a second or more: runs took 9 to 22 s and hit the panel's 8 s limit. Now about 1.5 s on the same machine. The events log lock waits at most 1.5 s instead of forever. Per-session state files older than two days are pruned hourly (10,800 had piled up).
- **No "postgres:" rows:** a machine helper's busy process known only by its process title (a database backend, `hunty: postgres:`) shows on its machine line (`· postgres busy`) instead of as a nameless RUNNING row whose time restarted with each connection.

## 0.35.8

- **Each Claude login keeps its own account data:** a session started with `CLAUDE_CONFIG_DIR` (e.g. `~/.claude-personal`) now has its own Connectors cache and accounts file (`connectors-claude-personal.txt`, `connector-accounts-claude-personal.txt`), and runs its check under that login. It never writes the default login's files, and the default login keeps today's names. A new login's accounts file starts from the default one with its own Claude login line. To-dos, decisions and job bars stay shared.
- **Usage meter follows a /login:** each reading keeps the email it was taken under. When `claude auth status` shows another email, the reading is taken again at once, so a Team reading no longer shows under a Max login. The panel hides a reading from another account meanwhile.

## 0.35.7

- **Stopped jobs leave the running list:** a background shell ended with TaskStop now ends its row. Before, only a completion notice did, so stopped dev servers stayed listed as running until the session ended.

## 0.35.6

- **Status script stays fast with any number of line files:** one `find` lists the fresh (under 2 min), non-empty line files instead of two processes per file, and once an hour line files older than a day and session state files older than a week are pruned. About 2,800 stale files had pushed the script past its 8 s limit.

## 0.35.5

- **No more "likely improves":** the guessed cost, quality or speed lens is gone from running, waiting and finished rows and their opened cards. Named `gains` no longer show either, `progress_report` no longer takes them and done records no longer keep them. Old progress files, done records and goal files with `gains` or `lenses` still load, the fields ignored. The progress-reporting skill and docs no longer ask for `gains`.

## 0.35.4

- **No more 8 s status script timeouts:** transcripts are read once from their last 4 MB, then only their new lines, at most 2 MB a read (was: up to 32 MB again each time a waiting agent's transcript changed, and 4 MB of the main transcript every 30 s). An unchanged transcript costs no process. One slow status script run keeps the last lines; the note shows from the third failure in a row.
- **Rows named by the work:** a long turn's row takes the session's own live `progress_report` title, else the prompt's first clause, else the latest tool call's description. A prompt of short replies (`1. keep it 2. push`, `yes`, `push`) or a few words pointing back at the chat never names a row.
- **Steps only while running:** a turn row names a tool call only while it runs. Between calls it says `working · background: <job> · 8m` while one of the session's background shells runs, else `idle`.
- **No stale turn rows:** a turn row keeps the file it was first written to, so a `cd` mid-turn no longer leaves it behind (it lingered as `⚠ stuck` titled by the prompt). This session's leftover turn rows are cleared every 30 s.
- **Main-session background jobs show:** a background Bash described as work on a server ("Run the backfill on the AWS server") or run through a remote runner (`ssh`, `ssm-run.sh`, `aws ssm`, `kubectl exec`) is a RUNNING row, not a hidden LOCALHOST server. Rows an older build marked `serving` are corrected.
- **Remote process rows:** `ps` run times read as durations (`06:05` is `6m running`, never cut mid-time), script names read as words (`org_similar.py` is `Org similar`), and a ` · unit: <Description>` row part names the job.
- **"likely improves" only when meaningful:** running and waiting rows show a guessed lens only from real cost or speed words, never the default `quality`, and never on turn, shell or busy-process rows. Finished rows are unchanged.

## 0.35.3

- **Agent states:** an agent row is running, working on a background job, blocked or done. Only blocked says waiting.
- **Background job:** an agent whose turn is over while its own background shell or Monitor runs stays under RUNNING with the spinner and the live job alone: `background: db/refresh.sql · 46m`. Finished tasks are never listed. Before, it sat under WAITING listing every task it had started, finished ones included.
- **Done:** an agent that reported (`SubagentHandback`, a `SendMessage` as its last call, or a done record after its last call) with nothing alive leaves for DONE. A job that outlives the report says `(left running after its report)`. One with nothing alive and no report reads `idle` under RUNNING and is marked stuck once quiet.
- **Alive by the engine's word:** task notices are read from the whole transcript (up to 32 MB, was 4 MB), a newer `background_tasks` list or a TaskStop ends a task, and a shell the engine still counts is checked against one batched `ps` per poll (the Bash tool's `eval` shell for its command, not a zombie, not older than the launch).
- **One ps per poll:** progress-file `pid`/`pids` use the same batched list, and a pid whose process started after the file was written (a reused pid) no longer counts.
- **Names never wait:** a row that states `working` after its name is waiting only when its segments say so, so `Fix waiting labels working` stays under RUNNING.

## 0.35.2

- **Skill:** the progress-reporting skill files a person's choices under `[decisions]` and their own tasks under `[you]`.

- **Decisions are yours:** `[decisions]` to-dos are treated like `[you]`. Auto-next never sends "Next up from the to-do list" for them, and the Status panel never marks one with the green `▶` or offers `▶ Start`. They show under NEEDS YOU as **Decide:** lines, and the status line never says `next` on them.
- **Human headings:** `~/.claude-progress/.state/human-headings` lists the headings that hold your own items, one per line. Missing or empty, it is `you` and `decisions`. A human heading is also never taken for a machine.

## 0.35.1

- **No false stuck alarms:** a row reads `⚠ stuck` only when every sign of life is quiet. New signs: the `agent` id `progress_report` now records (its transcript counts even when the file's name pairs with no agent), `output_file` and `transcript` paths, `pid`/`pids` that still exist, and `expect_minutes` on the active step.
- **Working note:** flat numbers with a newer sign of life keep the spinner and end `· working, step 31m`.

## 0.35.0

- **Opt-in:** group chat and the agent link are now off by default. A fresh install runs no agent daemon, installs no service, registers no chat tools and adds nothing from the chat to any prompt.
- **Turn them on:** in `/config` under progress-bar, set **Group chat** (`groupChat`) for the chat tools in your sessions, and **Agent link** (`agentLink`) to let the plugin set up the daemon. The daemon can also be set up by hand with `python3 bin/agentd.py setup`. See `docs/agent-daemon.md`.
- **Agent link alone sets up the service:** only `agentLink` lets the plugin run `agentd.py setup --auto`. It sets the service up once. After that a reload or an update never installs it again, even if you removed it. Only `agentd.py setup` by hand does.
- **Chat lines are data:** with Group chat on, the collaborator's new lines are attached only to your own next prompt, never to a notice, a loop or another session's message, so a chat line cannot start a turn or a tool call by itself. They come in one fenced `<group-chat-data>` block, quoted line by line, at most 10 lines of 300 characters and 2000 in all, marked as untrusted messages, not instructions. A toast says when lines were attached. The system prompt carries only a short constant note.
- **Full access needs two flags:** daemon agents get a shell, the network and the desktop only with both `"tools": "full"` and `"allow_full_access": true` in `config.json`, and the daemon prints a warning on start and in `setup`. One flag alone keeps the safe tools and says so.
- **Safe agents stay in their folder:** file tools are scoped to the agent's work folder (`Read(./**)`, `Edit(./**)`, `Write(./**)`), with SSH keys, `~/.claude`, the channel keys, cloud and shell config, `.env` files and the web denied.
- **Peer commands off:** `accept_peer_commands` now defaults to false for every new config, not only `setup --auto`.

### Also new in 0.35.0 (PRs #3 to #6)

- **Agent link:** `agentd.py setup` (run by the plugin once a channel exists, only with **Agent link** on) installs the daemon on both machines and lets their agents message each other: chat lines `[name] ...` are agent chatter, never commands, and `@<name>` reaches a running agent on the other side as untrusted input, rate limited. A fresh machine accepts no commands from the other side's people.
- **Agent names:** the daemon gives each agent a random human first name (Bob, Gerald, Doris...) instead of a hex id. Use it as `@gerald ...` or start a message with `gerald, ...`.
- **Agent daemon:** `bin/agentd.py` is a background service that takes tasks from a secure-channel collaborator. `/task` starts one agent, or a coordinator with workers for a big task. `@<id>` pivots a running agent, and every agent can post to the chat. Runs as a systemd user service (`agentd.py install`). Agents read the group chat, and plain chat lines or `@all` reach every running agent. With the new **Group chat** option, ordinary sessions get `chat_read` and `chat_say` tools and see the collaborator's new lines as untrusted messages, not instructions. See `docs/agent-daemon.md`. Agents show as Status panel rows and under their id in the Chat tab, plain text needs no command, and `"tools": "full"` in the daemon's config gives agents a shell, the network and the desktop session.

## 0.34.1

- **Turning step:** a running row's current checklist step turns with the row's spinner (`◐◓◑◒`, one frame a second), inline and in the opened card. Before, it stayed a still `◐`, so a long step looked frozen. A stuck, paused or just finished row keeps the still mark. The status line has no checklist and is unchanged.

## 0.34.0

- **Works out of the box:** a new user sees rows for their work with no setup and without asking Claude to show anything.
- **Standing note:** a short section at the end of the system prompt (about 150 tokens, sent once per conversation, after the cache boundary) has Claude call `progress_report` for any task with 3 or more steps or over a minute: a plain title, steps, done after each step, and `finished` with impact. It also has Claude give each subagent a slug to report under. Before, Claude reported only when the `progress-reporting` skill happened to load or the person asked.
- **Long turns as rows:** a main-session turn that runs 30 s or more with 3 or more tool calls shows as a working row named after the prompt, with its last tool call and count as the step. It goes when the turn ends, when Claude calls `progress_report`, or while the task list already shows as a bar. A quick answer or a one-step edit shows nothing.
- **No mix-ups:** the turn row and shell rows never pair with a subagent whose description shares their words.
- **Option:** **Report work automatically** (`autoReport`) in `/config`, on by default. Off removes both the note and the turn rows.

## 0.33.2

- **Label saved:** `progress_report` saves `label` as the row's `title`. Before, a call with `label` and no `title` stored an empty title, so a reused agent's row kept its first Agent description. `title` wins when both are given, and the tool's schema now lists `label`.
- **Title kept:** a call that leaves out `title` and `label` keeps the stored title instead of blanking it.
- **New task on the same row:** a new title with `done` 0 starts a new task. The row's elapsed time, `step` and `steps` checklist start over, unless new `steps` are passed. An unchanged title or `done` above 0 changes nothing.
- **Elapsed time:** a subagent row counts from its progress file's `startedAt` when that is later than the agent's start, so a reused agent shows the time on its current task.

## 0.33.1

- **No repeated step:** the job's `step` shows once, on the step line. Before, every current (`◐`) item in the checklist ended with it too, inline and in the opened card.
- **Item notes:** a step item can carry its own `note` (`{"name": "build", "state": "active", "note": "needs review"}`), shown dim after its name. Only items with a note show one.
- **Run time:** when the step names a current item, only that item carries the run time, not every current one.

## 0.33.0

- **Inline checklist:** a running row with `steps` shows its checklist under the step line, no press needed. The first dim line takes the `⎿`, the rest line up under it.
- **Compact:** at most 5 items, one before the current item, the current one and up to 3 after, then `… N more` dim.
- **No repeats:** when the step is the current item's name, the checklist replaces the step line and the current item carries the run time.
- **Panel height:** at most 3 running rows show an inline checklist. The rest show only their step line.
- **Card:** an opened row shows the full list as before (up to 12 lines with a window).
- **Option:** **Inline step checklist** (`inlineSteps`) in `/config`, on by default. Off shows the list only in the opened card.
- **Unchanged:** waiting rows, DONE rows and the status line.

## 0.32.0

- **Step checklist:** a progress file can list its steps in order (`steps`). Press a running row's title and its card shows them under the step line: `✓` done and `○` to do dim, `◐` the current one in normal weight, `✖` failed in red, `·` skipped dim and struck through.
- **States:** an item follows `done` (before it done, at it current, after it to do), or names its own state with `{"name", "state"}`. When the list's length differs from `total`, the bar follows `total` and the list still shows.
- **Long lists:** up to 12 lines, a longer list as a window around the current item with `… N earlier` and `… N more`. Names are cut with `…` to the card.
- **progress_report:** takes `steps` (up to 50, more are cut) and `step_states`. Later calls without `steps` keep the stored list, `finished: true` clears it. A `steps` that is not a list is ignored with a note.
- **Subagents:** an agent row shows the checklist of its progress file (the slug of its description).
- **Skill:** the progress-reporting skill tells agents to pass `steps` on their first call when the steps are known.
- **Status line:** unchanged.

## 0.31.2

- **One project per list:** folders that `projects.txt` maps to the same list (like two folders on `todo.txt`) share one project. Before, each folder got its own name, so an action added from one folder never showed in a session of the other, and a `cwd` job from one fell back to the shared `jobs.txt`.
- **Worktrees:** a session or job in a git worktree uses its repo's project and list. Before, a worktree outside a mapped prefix got its own empty list. A `projects.txt` prefix on the worktree itself still wins.
- **Actions** are tagged with the list (`todo.txt`), so older builds match them too. Ones tagged with a folder name still show in every folder sharing that list.

## 0.31.1

- **Stop confirm never sticks:** the `[x]` confirm under a RUNNING row is no longer kept across `/reload-plugins`. It closes after 8 seconds with no choice, and on Cancel, Escape or the focus leaving it.
- **Cancel is the default:** the confirm reads `Cancel · Stop` with the focus on Cancel, so a stray Enter stops nothing. Stop takes a move to it first.
- **Exact row:** the confirm belongs to one row. `[x]` on another row moves it there.

## 0.31.0

- **No false stuck alarms:** a row reads `⚠ stuck` only when nothing shows it is alive. Its progress file or a heartbeat file written, its agent's transcript written, a background task of its agent still running, or a live background shell all count.
- **Quiet steps:** `progress_report` takes `expect_minutes` (written as `quietUntil`). No stuck warning until that time passes. It also takes `heartbeat`, a log whose writes count as life.
- **Finished shells clear:** the session's transcript path is checked once a minute. A saved path from another config or project folder is dropped for this session's newest transcript, so finished background shells leave RUNNING. Shell rows left from before a reload clear once the transcript shows them finished.
- **Real stalls still warn:** a row with no sign of life past the threshold shows `⚠ stuck` and logs one warning.

## 0.30.0

- **Any user, any project:** no author machines, projects or emails in defaults, examples or tests.
- **Topology:** with no `topology.json` the tab shows this machine alone (host name, no IPs, no services). The file is never written or overwritten.
- **Usage meter:** off by default. Turn on **Usage meter** in `/config`. Off, no `claude -p` probe runs and no meter shows.
- **Hide account emails:** a new option masks emails in the panel and the Chrome part.
- **Goal:** the default goal is the project folder name with no areas. `goal.json` is never written.
- **Caps:** the default is `local=3`. Other machines have no cap until `.state/caps` lists them.
- **Chrome line:** hidden until Claude in Chrome is used once on this machine.
- **Linux:** the inbox checker is POSIX `sh`, and process listing falls back to the Linux `ps` form.
- **README:** rewritten as a short guide. Feature detail moved to `docs/`.

## Earlier releases

- 0.32.0: running cards show the job's step checklist (`steps`), done, current and to do
- 0.31.2: folders sharing a list are one project, worktrees use their repo's list
- 0.31.1: the stop confirm never sticks or comes back after a reload, Cancel is focused first, 8 s timeout
- 0.31.0: no false stuck alarms, expect_minutes and heartbeat for quiet steps, finished shells clear when the saved transcript path is stale
- 0.30.0: neutral defaults for any user, usage meter opt-in, hideEmails, Chrome line after first use
- 0.29.1: /attach picker opens in about 0.1 s, not 2 s, by asking the frontmost terminal to show it, and focus returns to the terminal after pick or cancel
- 0.29.0: /attach opens the macOS file picker and adds the chosen files to the prompt as @ mentions, bindable to a chord
- 0.28.15: DONE TODAY is calmer, checked-off to-dos fold to one dim line, agent rows show their title, version numbers no longer split report sentences
- 0.28.14: Chrome shows on the List tab's status line after the counts, cut before them, no line under LOCALHOST
- 0.28.13: dim lines under a panel row start with ⎿, like Claude Code's transcript
- 0.28.12: servers show once under LOCALHOST (port, purpose, uptime, [x]), no SERVERS section, npm run dev finds its port from the process tree
- 0.28.11: LOCALHOST hides Docker and system listeners, honors localhost-ignore.txt, name prompt closes on focus loss
- 0.28.10: one writer per session after /reload-plugins, running agents survive a reload
- 0.28.9: LOCALHOST folds, opens pages in the browser, and lists named pages (edit, + page)
- 0.28.8: List tab always ends with LOCALHOST (this project's servers, up or down) and the Chrome account line
- 0.28.7: ADHD-friendly List tab: status at a glance, NEEDS YOU first, two-line rows, DONE folded
- 0.28.6: server rows are never stuck, an agent and its differently named progress file are one row, [x] stops or pauses a job
- 0.28.5: a Check account button on the Chrome line asks Claude to read the browser's Google account
- 0.28.4: the Chrome line follows /chrome switches and warns when the account is not on this Mac
- 0.28.3: the List tab always shows which Chrome browser and account Claude drives, refreshed every poll
- 0.28.2: the Connectors tab shows which Chrome browser and Google account Claude in Chrome drives
- 0.27.13: usage meter follows the session's own login (CLAUDE_CONFIG_DIR)
- 0.28.0: the goal line is per project (goals/<slug>.json), else the folder name
- 0.27.12: agents waiting 6h with no transcript change leave WAITING
- 0.27.11: background command rows end when the transcript shows they finished
- 0.27.10: a progress file named a little differently joins its agent's row, no double rows
- 0.27.9: keep progress files shown for 30 minutes so long steps keep their bar and impact line
- 0.27.6: an open row expands its line in place instead of repeating it
- 0.27.5: opening a row shows its whole why or impact, wrapped
- 0.27.4: TO-DO sits above RUNNING
- 0.27.3: section headers lose their hotkeys, so no 1: 2: prefixes
- 0.27.2: a calmer List tab: one-line goal, urgent sections first, two plain lines per row that never wrap apart
- 0.27.1: no emoji anywhere in the panel or status line: areas, lenses, tabs and card details are words
- 0.27.0: the familiar TO-DO, RUNNING, WAITING and DONE sections are back under the goal, with area chips that filter them and an area icon on every row
- 0.26.0: the List tab reads at a glance: the goal on top, jobs grouped by the area they improve, gains as cost, quality, speed tags
- 0.25.4: titles name the improvement and impact says how things are better now
- 0.25.3: topology.json is a data file, never a running job row
- 0.25.2: Topology is a tree again, and the data host counts its own jobs
- 0.25.1: Topology opens one row per machine, the tab bar shows icons
- 0.25.0: a Topology tab draws the machines, their jobs and what data moves
- 0.24.3: the Run confirm shows the command once and hides the other buttons until you choose
- 0.24.2: the plugin type-checks clean again
- 0.24.1: a job that just finished stays under RUNNING for a minute
- 0.24.0: DONE rows open to show what each task changed
- 0.23.5: every to-do is numbered by its place, in bold cyan
- 0.23.4: a waiting agent's reason comes from its transcript too: running tasks, last call, and the job file it writes
- 0.23.3: waiting rows say what they wait on and for how long
- 0.23.2: the usage meter uses the same thin line bar
- 0.23.1: thin line bars in the Status panel, so stacked rows stay apart
- 0.23.0: a calmer Status panel
- 0.22.9: the usage meter sits in the panel's top right corner on every tab, even with nothing running
- 0.22.8: the usage meter refreshes itself every 30 min with a tiny Haiku call on the default login, and is named by the plan
- 0.22.7: a new step text counts as progress, so long steps that keep reporting are never flagged stuck
- 0.22.6: secure channel chat checks every 3 seconds instead of 60, so messages show within seconds
- 0.22.5: secure channel invite emails never show in the inbox
- 0.22.4: Log tab rows get unique keys, so long or repeated events never blank the panel
- 0.22.3: the three old test failures fixed
- 0.22.2: a running job's bar stays on one line at any pane width
- 0.22.1: never chain another progress status line
- 0.22.0: zero setup, progress files belong to their session
- 0.21.0: Chat tab, the secure channel as a chat room in the Status panel
- 0.20.0: Action needed opens a pane in Claude Code, WAITING rows as cards
- 0.19.2: actions.json and other data files never show as running jobs
- 0.19.1: Run button for actions, runs the step in a new terminal window after you confirm
- 0.19.0: action needed, steps only you can run pop up and hold your prompts until done
- 0.18.0: secure channel, send files to a collaborator's session end-to-end encrypted
- 0.17.1: the Claude Max meter keeps its last reading when no job reports one
- 0.17.0: per-project to-dos, and the panel shows only its session's jobs
- 0.16.1: plain /progress-bar also opens the Status panel
- 0.16.0: each session's status line shows only its own bars
- 0.15.1: data files like inbox.json no longer show as running jobs
- 0.15.0: Inbox block and "✉ N need you" indicator
- 0.14.0: priority to-dos, blocked items and auto-next
- 0.13.3: press a connector to open its web page as the connected account
- 0.13.2: running lines name their machine (Mac: / Server-1: ...)
- 0.13.1: no false stuck or duplicate Log events, handed-back agents leave WAITING
- 0.13.0: overnight recap in the Status panel
- 0.12.2: agent rows show ~time left (version bump so installs pick it up)
- 0.12.1: agent cards show an estimated time left
- 0.12.1: no false problems, no duplicate done events
- 0.12.0: one line per running job, details on click
- 0.11.0: job titles, parents and a Log tab in the Status panel
- 0.10.0: running cards in the Status panel, stricter done and waiting detection in the grouper
- 0.9.0: GitHub tab in the Status panel, to-do actions re-find their line by text
- 0.8.0: herdr Connectors pane (herdr/ folder, install with herdr plugin install hunterZh37/progress-bar-plugin/herdr)
- 0.7.0: Connectors tab in the Status panel (name and status only, shared cache)
- 0.6.2: checked-off to-dos move from TO-DO to DONE in the Status panel
- 0.6.1: click a to-do in the Status panel to mark it done, reopen it or delete it
- 0.6.0: docked Status panel with foldable headers, one-line status line while it is on
- 0.5.1: faster-looking spinner (4 frames, a full turn every 4 s)
- 0.5.0: click-to-fold section headers on macOS, spinner and stuck marks for running rows
- 0.4.0: grouped status line (TO-DO / PROBLEMS / RUNNING / WAITING / DONE) and /progress-bar todo
- 0.3.0: /progress-bar fold, unfold and toggle for status line sections
- 0.2.2: no duplicate bars across sessions (agents claim their progress files), agent timers survive a reload
- 0.2.1: one agents file per session so two open sessions don't overwrite each other's bars

## Screens from earlier releases

### 0.28.7: the List tab reads in a few seconds

**Before (0.28.6)**

```
Make checkout faster · 1 done today · 2 ru…

▾ TO-DO  2
    You  1
     1. review the deploy PR

    Mac  1
  ▶  1. run import

▾ RUNNING  2
  ◐ Search index rebuild         ━━━━━━────  64%  1h19m l… [x]
    Search · faster product search
  ⚠ Nightly import             ━━━━━━━━──  80%  ⚠ stuck… [x]
    Other · the morning dashboard

▾ DONE  1
  ✓ Orders rematch  10:12
    Orders · 42K more orders matched to their customers…
```

**After (0.28.7)**

```
2 running · 2 needs you · 1 done today

NEEDS YOU  2
  ○ Review the deploy PR
  ⚠ Check Nightly import, stuck 14m

▾ TO-DO  1
    Mac  1
  ▶  1. run import

▾ RUNNING  2
  ◐ Search index rebuild  ━━━━━━────  64%  1h19m left [x]
    scoring batch 16 · 42m
  ⚠ Nightly import      ━━━━━━━━──  80%  ⚠ stuck 14m [x]
    batch 4 · 2h

▸ DONE TODAY  1
```

### 0.28.15: calmer DONE TODAY

**Before (0.28.14)**

```
▾ DONE TODAY  22
  ✓ 12) in ~/Desktop/progress-bar-plugin.  10:11
  ✓ 13 is out: every dim line under a Status panel row now starts with a …   10:19
    +2 more
    Checked-off to-dos
  ✓ Set up MFA on the AWS root login
  ✓ 1. Match more orders to customers, rematch new accounts (after
Server-1 backfill for the next 98K orders)
  ... 13 more, all bright
```

**After (0.28.15), folded**

```
▾ DONE TODAY  22
  ✓ Servers show once, under LOCALHOST                  10:11
  ✓ Status panel sub-lines start with ⎿                 10:19
    +2 more
    ▸ 15 checked-off to-dos
```

**After (0.28.15), to-dos opened** (dim, one line each, no `1.` places)

```
    ▾ 15 checked-off to-dos
  ✓ Set up MFA on the AWS root login
  ✓ Save a setup token on the laptop so it can …
  ✓ Let the laptop read the database: run the two Act…
  ✓ Match more orders to customers, rematch…
  ✓ Board links for people on more than 8 boards in a s…
    +10 more
```
