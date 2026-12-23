# duo-progress

A Claude Code mod: a progress bar above the prompt and a live panel of subagents. Made for the [duo](../duo) and [duo-flow](../duo-flow) skills (`/duo` and `/duo-flow`), and useful with any subagents.

> Formerly **savvy-progress** from [JohnnyVizz's claude-kit](https://github.com/JohnnyVizz/claude-kit), renamed and extended here (usage tile, grouped view, run receipt, needs-attention queue).

- **Progress bar**: the flow's title, phase, accepted tasks out of planned, and a button with the crew size that opens the panel. It appears once something reports progress (duo-flow does) or a `duo-flow-*` or `duo-*` worker (or a legacy `savvy-*` one) starts.
- **Agents panel** (`/agents-info` toggles it; `/agents-info open` opens it or brings it forward without toggling): running, finished and planned subagents with model, effort, task progress, context, estimated cost and time. Working crabs walk, and each duo-flow tier animates its prop: the astronaut floats, the detective sweeps the magnifier, the engineer turns the wrench, the chef tosses the omelette, the racer runs with a fluttering flag. `prefers-reduced-motion` stops them.
- **"main model"** (after the model name): an agent outside the duo and savvy pipelines that was started without a model (or is a fork) and runs on the main session's model says so on its card, terminal row and Details (its definition may pin that same model; the host does not tell the two apart).

## Tiers

Besides `fable`, `heavy`, `careful`, `medium` and `light`, the panel knows the [duo](../duo) agents (`duo-<x>`, also as `duo:duo-<x>`): `duo-haiku` (Haiku), `duo-low`, `duo-medium`, `duo-high`, `duo-xhigh`, `duo-max` (Sonnet), `duo-verifier` (Sonnet medium) and `duo-opus` (Opus xhigh), `duo-fable` (Fable high) and the Fable gate agents `duo-advisor` and `duo-reviewer` (high). Planned tasks take the same names (`tier: "duo-high"`). They reuse the existing crabs (low light, medium medium, high careful, xhigh heavy, max fable; advisor, reviewer, verifier and opus have their own, see below) tinted with the tier colour; advisor, reviewer, verifier and opus have their own costumes, which carry the costume's own tint instead (the tier colour still marks their text and bars). Unknown agent types stay `other`.

## Details

Under each running or finished agent row a `▸ Details · <model>` button opens a block with the model (friendly name, effort and the id as reported), agent type, full description, status and round, context, tokens, cost, start/end/elapsed and the steps. With a `plan` the steps are its titles as a checklist (✓ done, ▸ in progress, ○ pending); without one, the notes the worker logged. Open rows are remembered in the panel state (`openIds`). On the desktop the plan is one picture and a picture takes no press (the engine's `Svg` has no `onPress`), so each run gets the same `▸ Details · <n>. <title>` button under the picture, with the same block below it (the model line carries the effort, "Sonnet 5.5 · high", before the host has reported one); the card itself stays as small as before. Only the cards of open stages have buttons; with more than twelve, they go to the open ones, then the running, then the failed. Rendering was not checked visually.

## The current run

The panel and the bar show the job you are watching now, not the whole session. For agents Claude starts outside a duo flow, agents that follow each other within five minutes count as one job; when a later agent starts after a longer pause, a new job begins and the earlier agents leave the panel. They are not lost: `/duo:receipt` prints the receipt of the current or last job, and the panel keeps the last ten. So the header counts and the grouped view are about what you are watching now, not the whole session. There is no collapse button: the grouped view and the `Finished` toggle keep long lists short.

## The plan and the work, as a picture

The panel is a picture, not a list. On top: a **cache** countdown under the usage meters ("cache 52m": minutes of the one-hour prompt cache left since the main session's last answer; amber from 20, red from 10; it assumes the one-hour lifetime), the job's name, your usage as two named meters ("5h ▮▮▯▯ 27% resets in 1h 54m   7d ▮▯▯▯ 40%": a bar per window that turns amber from 80% and red from 95%, where duo's guard acts, with a small **cap** pill from 80% (hover: one agent at a time, no escalation past medium), and the time to the 5-hour reset), a line with how far it is ("3/6 done · 2 running · 1:42", and what this run took of your window once it ends) and a segmented bar (done, running, failed, limit). Under it, one **card** per task, with its crab: green border and tick when done, blue while it runs (with what it is doing: "editing cart.py", or "step 2/5" when the worker reported a plan), dashed and dimmed while it waits (saying what it waits for: "after 5, 7"), red when it broke (with the reason the agent gave, after "error ·"), amber with a pause mark and the word **limit** when it stopped because the usage limit was reached (an API error ended the turn and the host named it a rate limit, or named no kind while a window was full at 100%; not counted as failed in the top line, which shows it as "1 limit"), amber and asleep when it has shown no sign of life for three minutes (ten for the advisor, reviewer and verifier, and ten while it is running a tool; "stalled 4m"). Reruns of one task (same title) that followed each other are **one card**, the latest run, saying **round 2** (or 3...) first on its status line; its Details are the latest run's, and the receipt still lists every run. Runs of one title that were going at the same time stay separate cards. A task re-run under a different description or tier is not matched (nothing is hidden by a guess). A bar along the bottom of a card appears only where it says something: full when the task is done or failed, partly filled while the agent reports steps. A card that is working shows a **pulse** next to its model where the line has room (the newest bars that fit; with room for fewer than four, none): a bar per half minute for the last five minutes, one for each tool call or model request, so you see at a glance that it is busy, waiting on a long build, or silent. A card gets an amber **↻4** pill under its crab (the count is how many times; hover for the words: "looping? same call failed ×4") when the same call has failed three times in its last six, or the same file has been written five times in its last twelve (a hint, not proof: a test, fix, test cycle looks like this too; no command text is kept, only a hash). When two agents have written to the same file while one is still working, their cards are joined by a red dashed line and each carries a red **!** (hover for the file), because they can undo each other. Each card also names the model that does the task and its effort: the one that ran it ("Sonnet 5.5 · medium", as the host reported it, the effort a few seconds after it starts), or for a task that has not started the one it is planned for ("Opus · high"). A line too long for its card is cut with an ellipsis. Keep task titles unique: a title that appears twice is matched to the same agent twice. A title that does not fit takes two lines, and then every card in that drawing is taller, so they keep one size. When Claude gave a plan, the cards sit in layers, a task one layer below everything it waits for, with **arrows** between them (green once the task they come from is done), so you see the dependencies and where the work is. Below the plan a one-line **legend** names the marks that are on the screen now (working, done, waiting, error, limit, two agents on one file, repeating, activity) and nothing else. Without a plan (agents Claude started on its own) the cards wrap into a grid. A card keeps its place while its colour changes, and the picture stays the same when the job ends (the plan and the job's name are kept), so nothing jumps. The bar above the prompt shows the job's name, "Tasks 3/10" and a bar that fills with the agents that really finished, with a second colour for the ones running now (it follows the agents, not only what the orchestrator reported), your usage, and a count of what broke or went quiet (⚠ 2).

Costume crabs are up to 9 KB of drawing each and the engine refuses a drawing past 128 KB, so from ten cards in the run on the crabs are plain, and a drawing of more than 24 cards shows the ones not done yet and counts the rest ("+176 agents"). There are no switches on the desktop; `/duo:receipt` prints everything (answers, files, steps, tokens) as markdown. The terminal still switches between per-agent rows and per-stage lines, with a margin so it does not flip back and forth.

## Stages

A plan that grew is shown in stages. Tasks in the first plan are one stage; titles that a later `progress` call adds start the next one (one per call). A task may carry a `stage` name: tasks with the same name share a stage whenever they are added, and the name is its header. Patching `accepted` or `why`, or sending the same titles again, adds none. An agent with no task (a verifier nobody listed) joins the stage that was current when it started, after the planned cards.

With one stage the panel has no header. With more, each stage has a `▾ Stage 2 · 1/3` button (name, finished cards of all cards) over its own picture; plan numbers run on across stages and arrows stay inside a stage (a file two agents share still marks both cards). A stage closes by itself once a later one exists and nothing in it is running, waiting or failed; the latest never closes by itself, and a stage you opened or closed stays that way. The terminal groups its rows, or its per-prefix lines, under the same headers, a closed stage being one line.

## Costumes

Every card has a crab. Its costume follows the label prefix before the first colon in the agent's description (`truth:A12` is `truth`), or else the first word of the title that names one ("Map internal links" wears the explorer, "Prepare SEO fix list" the doctor); advisor, reviewer, verifier and Opus workers keep their own. Each card's crab also has its own body colour (orange, blue, teal, violet, rose, gold, then round again), so two cards in the same costume still tell apart. The costumes: wizard (plan, advisor), monocle (review, reviewer), detective (truth, verify, check, test), judge (value, judge, rank), hardhat (risk, security, audit), explorer (map, explore, scout), bulb (ideate, brainstorm, design), quill (synthesize, write, summary), rocket (deploy, release, ship, launch), robot (build, compile, generate), scientist (research, analyze, investigate, study), artist (ui, visual, style, render, css), ninja (perf, optimize, speed, bench), doctor (fix, debug, repair, patch, bug), librarian (docs, readme, document), viking (migrate, refactor, move), cleaner (lint, clean, prune, tidy, format), cyborg (guard, enforce, policy, compliance, protect, auth), thunder (lightning, storm, async, parallel), fireninja (hotfix, urgent, incident, burn), iceninja (freeze, cache, cold, archive, snapshot); other names get the plain crab. The same costumes now mark `duo-advisor` (wizard), `duo-reviewer` (monocle), `duo-verifier` (detective) and `duo-opus` (crown) in the detailed view.

## Codex jobs

Jobs started from this session through the Codex plugin (`codex@openai-codex`) get their own cards, with an animated terminal instead of a crab; its colour and screen follow the job (review, check, fix, write, search, ship): what the job is, its phase and time, and how it ended. The panel reads the plugin's job files under `~/.claude/plugins/data/` and runs `kill -0` to tell a job whose process is gone. The cards are not in the token and cost totals. The header also shows the account's Codex usage window, as of Codex's last turn. The card names the model and effort the thread ran with, and Details lists the brief, tokens, context, commands, the latest actions and note or the answer, read from the job log and the rollout file under `~/.codex/sessions`. A finished `codex:codex-rescue` agent that only handed over a job gets no card (it still counts, cost included). Jobs from the Codex app or CLI are not listed.

## Gemini sessions

Sessions of the Gemini CLI written to since the panel started get cards too, in blue with a sparkle: the model, the first request, the latest tool calls and note or answer, read from `~/.gemini/tmp/*/chats/*.jsonl`. A session counts as working while its file was written to in the last 90 seconds. The CLI does not say which Claude session ran it, so a Gemini run from any terminal shows. Tokens are those of the last request. Gemini keeps no usage limit on disk, so there is no meter for it.

## OpenCode sessions

Sessions of OpenCode updated since the panel started get cards too, with a square-framed figure: the title, the model and the tokens. They are read with `sqlite3 -readonly` from the `session_v2` table in `~/.local/share/opencode/opencode.db`, and nothing else in that file is queried. A session counts as working while OpenCode marks it busy (for at most ten silent minutes). As with Gemini, a session from any terminal shows, and there is no usage meter: OpenCode works with many providers.

## Other CLIs

Each one installed keeps its official mark in the header. Sessions written to since the panel started also get cards:

- **Mistral Vibe:** `~/.vibe/logs/session/*/`.
- **Copilot CLI:** `~/.copilot/session-state/*/events.jsonl`.
- **Qwen Code:** `~/.qwen/projects/*/chats/*.jsonl`.
- **Lumo Code:** `~/.lumo/sessions/*/*.jsonl`.
- **LM Studio:** a model that is busy in `lms ps --json`, asked only while its service already runs.
- **Ollama:** the mark only; it does not say whether a model is working.

Copilot, Qwen, Lumo and LM Studio are built from their published formats and tested on made-up data only. A session counts as working until its turn ends, or for 90 silent seconds.

## Tools it adds

- `mcp__duo-progress__progress`: the orchestrator reports the plan (each task optionally with a `stage` name), phase and accepted tasks. Only the main session can: a call from a subagent is ignored, so a worker cannot rename, finish or reset the flow.
- `mcp__duo-progress__usage`: the subscription usage right now (`five_hour` and `seven_day`, percent used and reset time), read live from Claude Code.
- `mcp__duo-progress__receipt`: a markdown receipt of the current or last run (every agent with model, effort, status, steps, tokens, estimated cost, the orchestrator's reason for its tier, a PASS or FAIL verdict, the start of its answer and the files it edited), built by the panel, not by a model. The last ten finished runs are kept in the plugin's store between sessions. `/duo:receipt` (in the duo plugin) prints it.
- `mcp__duo-progress__step`: a worker reports its own steps (`done`, `total`, `note`, and on the first call an optional `plan`: the step titles). Every call is logged on the run (last 40 calls; plan capped at 30 titles). A worker that does not report shows its context fill in grey instead. The tool is listed up front rather than behind ToolSearch, and each `duo-flow-*` and `duo-*` worker (and legacy `savvy-*` ones) (plugin-prefixed or not) gets one line at the end of its brief asking for these reports, except `duo-advisor`, `duo-reviewer` and `duo-verifier`.

Cost is a rough estimate from token counts and a built-in per-model price table (`PRICES` in `hooks/register.tsx`, list prices as of 2026-10-10), not a bill. Cache writes are priced at the 1-hour rate, which is what Claude Code writes on a subscription; a session that writes 5-minute entries is overestimated there.

## Settings

`language`: `auto` (default), `en`, `ru` or `he`. Hebrew draws the bar and the panel right to left. `auto` follows Claude Code's `language` setting, then the system locale, and falls back to English. Set it in `/config`, or, for a mod loaded by hand, in `~/.claude/settings.json`:

```json
{ "pluginConfigs": { "duo-progress": { "options": { "language": "ru" } } } }
```

`autoOpen`: `flow` (default) or `any`. With `flow` the panel opens by itself when a `duo-flow-*` or `duo-*` worker (or a legacy `savvy-*` one) starts or a plan is reported. With `any` it also opens, once per session, when any other subagent starts. `/agents-info` toggles it either way.

Install instructions are in the [repository README](../../README.md).

## The job's name

The name above the agents is the one the orchestrator gives the job (a few words about your task or project). If it gives none, the panel and the bar show the name of the folder you work in, never a placeholder.

## Why a later agent is not on the panel yet

The panel draws the agents that exist and the steps the orchestrator announced. An agent Claude starts later (a verifier after the worker finishes) cannot be shown before it exists, unless Claude announced the plan first with the `progress` tool (a `title`, and every step in `tasks` with `after`). Then the later steps are on the panel from the start as waiting cards. `/duo:duo` and `/duo-flow` do this; for any other delegation the `duo` plugin adds a short reminder to each session (a SessionStart hook), and you can say it once in your own `CLAUDE.md`: "When delegating to two or more subagents and `mcp__duo-progress__progress` is available, call it first with a `title` and every planned step in `tasks`." Without a plan the panel names the job after the first agent's task.
