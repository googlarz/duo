# duo: see every AI agent Claude spawns for you

<p align="center">
  <img src="assets/duo-panel-overview.png" alt="The agents panel for a plan of fourteen tasks in four stages: a card with its own crab per task, arrows from what each task waits for; green with a tick for done, blue for working, red for an error with its reason, dashed grey for waiting with what it waits for; each card names its model and effort; a red exclamation mark joins two agents that wrote to the same file; an amber loop badge with a count marks a call that keeps failing; on top the job's name, usage meters under the title, each named by the time left to its reset (the Claude mark for the 5-hour and weekly windows, the OpenAI mark for Codex), a progress bar, and below the plan a legend of the marks on the screen" width="740">
</p>

<p align="center"><em>The panel on a sample plan of 14 tasks (rendered from simulated events, not a live run: the times, the usage and what the agents do are made up).</em></p>

On a big job, Claude Code starts helper agents by itself. By default you can't see what they are doing, which model each one runs on, or what they cost you. **duo shows every one of them live**: its task, model, effort, steps and tokens, plus how much of your usage limit you have used. You don't create or steer the agents; you watch.

*An **agent** is a helper Claude starts for one task. The **model** (Haiku, Sonnet, Opus or Fable) is the brain it runs on, and **effort** is how hard it thinks. A **token** is a small piece of text the model reads or writes; your limit is counted in them.*

| | |
| --- | --- |
| **What it is** | A panel and a bar for Claude Code on a Pro or Max plan, plus a small flow that picks a model and effort for each agent. |
| **What it costs** | It may use **more** of your limit than plain Sonnet. In our first runs a worker used about 76k tokens and a checker about 14k, even for a one-file change (unmeasured beyond that: three tiny tasks on one machine, not a benchmark). Cost compared with plain Sonnet is **unmeasured**. Try it on one task first; removing it is two commands. |
| **Who it is for** | People who want to see what their agents are doing, and are fine paying for that visibility. |

> **A fork of the amazing [claude-kit](https://github.com/JohnnyVizz/claude-kit) by [JohnnyVizz](https://github.com/JohnnyVizz)**, the home of savvy-flow, savvy-progress and session-band. duo is built on his flow, panel and band; we adapted it for Pro and Max and renamed parts of it. [What is his and what is new](#claude-kit-and-duo).

## Install

```
/plugin marketplace add googlarz/duo
/plugin install duo@duo
/plugin install duo-progress@duo
```

Restart Claude Code, then give it a task:

```
/duo:duo add rate limiting to the upload endpoint and cover it with tests
```

`duo` is the flow and `duo-progress` is the panel; you need both to see your agents. The panel reads your usage live; `/duo:setup` is only the fallback for the status line. duo plans, Claude creates the agents, and you watch them in the panel and in the bar above the prompt. At the end you get a short report with what changed, what was verified, and how much of your limit the run used.

## What you see

- **A live panel** with every agent: task, **model and effort**, progress, steps (open *Details* under a task), context, tokens, an estimated cost and time. With many agents at once (more than 8) it groups them by stage and shows the model mix.
- **Your usage:** meters under the title show how much of each window you have used, each named by the time left to its reset ("4h 36m"). The Claude mark leads the 5-hour and weekly ones, read from Claude Code itself (no setup); the OpenAI mark leads Codex's, read from its session files under `~/.codex/sessions` as of its last turn, so it shows only if you use Codex. A bar turns amber from 80% and red from 95%. A number beside each mark says how many of that provider's agents are working right now; Gemini, OpenCode, Mistral Vibe, Copilot CLI, Qwen Code, Ollama, LM Studio and Lumo keep their official marks in the header once they are installed, and get a number while they are working (Ollama shows its mark only). Every bar is green until it turns amber or red. They stay at the top of the grouped view too. When a run ends the header says how much that run used.
- **The plan and the work, as a picture.** One card with a crab per task: green and ticked when done, blue with a pulsing dot while running (with what it is doing), dashed while it waits, red when it broke, asleep when it has shown no sign of life for three minutes (ten for the advisor, reviewer and verifier, and ten while it runs a tool). A bar on each card fills with its progress, and arrows show what waits for what. Above it: the job, the usage meters, how far it is and what the run took of it. The bar above the prompt shows a count of what broke or went quiet (⚠ 2).
- **What each agent is doing now** ("editing cart.py", "running: python3"), what it returned, whether the checker said PASS or FAIL, which files it edited, and, when the orchestrator says so, why it picked that tier.
- **A bar above the prompt** that shows the flow's progress and your usage, and appears together with the plan. It also follows agents Claude starts outside a duo flow.
- **A run receipt:** `/duo:receipt` prints a markdown receipt of the run (every agent, model, steps, tokens, estimated cost, verdicts, files), built by the panel from what the agents did, not written by a model. Paste it into a pull request or keep it; the panel keeps the last ten finished runs.
- **Something Claude Code does not show by default.** Claude Code has `/agents` (which lists agent definitions) and `/usage` (which shows your totals). duo adds the live, per-run view of who is working on what, and on which model.

## When to use it

Use it on multi-step work where you want to follow what happens, for example "add rate limiting to the upload endpoint and cover it with tests". Claude splits it into a few tasks, Sonnet workers do them, a fresh checker verifies, and you can see each step.

Skip it for a one-file fix: the agents add overhead and plain Claude is simpler.

## What is tested

In our own runs in the desktop app, duo works from the task to the report: Sonnet workers, a fresh checker, the panel with model, effort, steps and usage, and the bar above the prompt. **Seen once, not tested:** the Fable plan (run once in a self-review) and the final Fable review (ran once). **Not tested live yet:** the 80% and 95% limit behaviour, and the newest additions (the plan picture with its arrows, the run receipt and the "why" line), which have unit tests but have not been seen in a real run.

<details>
<summary><b>The full list</b></summary>

Tested live (desktop app): the whole `/duo:duo` flow, the panel (model, effort, steps, usage meters), the bar above the prompt, the per-run usage line, the history file, `/duo:setup`. In a terminal the status-line helper wrote the usage file. Automated tests: the panel (`cd plugins/duo-progress && claude plugin test .`, including the agent lifecycle, the receipt and contrast checks) and the helper scripts (see `plugins/duo/scripts/selftest.sh`); a GitHub Actions workflow runs both and the plugin validation on every push (green on the last two pushes).

Seen once: the Fable plan (once, in a self-review) and the final Fable review (once). Not tested live: the 80% and 95% limit behaviour, the hook for a real limit, the cost forecast beyond tiny tasks, learning from past runs, resuming after a reset, a bare `/duo` (use `/duo:duo`), and narrow terminals. The panel uses Claude Code's early-access hooks and may change between releases.

</details>

## claude-kit and duo

duo is a fork of **claude-kit** by JohnnyVizz ([JohnnyVizz/claude-kit](https://github.com/JohnnyVizz/claude-kit)), "public Claude Code skills and mods" in his words. claude-kit has three plugins: **savvy-flow** (an orchestrated flow with tiered workers), **savvy-progress** (a progress bar and an agents panel) and **session-band**. They work on any plan; savvy-flow's default workers are Opus and Fable, which spend a subscription limit faster. duo keeps the same ideas and retunes them for Pro and Max.

| In claude-kit | In duo | What is new in duo |
| --- | --- | --- |
| `savvy-flow` (the orchestrated flow, Opus and Fable workers) | [`duo-flow`](plugins/duo-flow), the same flow renamed | nothing of its own beyond the original plus renames and an always-parallel rule |
| `savvy-progress` (the agents panel) | [`duo-progress`](plugins/duo-progress), renamed and extended | a picture of the plan and the work (cards, arrows, progress), your limit, per-run usage, more costumes, a bar with usage |
| `session-band` | [`session-band`](plugins/session-band), unchanged | |
| | [`duo`](plugins/duo) | the Sonnet-based flow: eleven agents (workers by effort, an advisor, a reviewer, a verifier), a usage guard, a run history |

**Which one to use:** the original claude-kit (savvy-flow) if you want Opus or Fable workers; it works on any plan, including Pro. duo if you want Sonnet workers with Fable only for the plan and the review, tuned for how fast a Pro or Max limit drains. To install the original (these are the steps in his README): `/plugin marketplace add johnnyvizz/claude-kit`, then `/plugin install savvy-flow@claude-kit` and, for the panel, `/plugin install savvy-progress@claude-kit`. You can have both: the commands differ (`/savvy-flow:savvy-flow` there, `/duo-flow:duo-flow` for the same flow here, `/duo:duo` for the Sonnet flow), and `duo-progress` shows agents from either. Install only one panel plugin, not both `savvy-progress` and `duo-progress`.

## Optional extras

**Usage guard (`/duo:setup`).** The panel reads your usage live; run this only as the fallback if you want the guard through the status line, so duo slows down near your limit: at 80% it stops using the Fable plan and caps workers at medium, at 95% it stops starting new work. It asks first, then adds a small helper to your status line (your own status line keeps working) by changing `statusLine` in `~/.claude/settings.json` and keeping a backup as `settings.json.bak-duo`. At session start duo upgrades that helper copy only if it is an unmodified, older shipped version; a copy you edited or a symlink is kept, with a one-line notice. Designed, not yet tested on a real limit. Details: [usage-limits guide](plugins/duo/docs/usage-limits.md).

**Your own rules in `CLAUDE.md`.** duo's defaults are plain instructions, so you change them the way you change any Claude Code behaviour: with rules in `CLAUDE.md`, global (`~/.claude/CLAUDE.md`) or per project. For example:

```markdown
## duo
- Fable for the plan and the review; as a worker only as a last resort, once per flow, with my approval.
- Opus as a worker only after a failed Sonnet `max` attempt, with my approval.
- Cap effort at medium unless I say otherwise.
- Always run the final review, even on small jobs.
```

The safety stop stays: `duo-opus` and `duo-fable` as workers need your yes, unless you have pre-approved that model (in the task or with a rule).

**What duo keeps on your machine.** `~/.claude/duo-history.jsonl` (one line per run: size, tiers, how much of your limit it used; used for a forecast after a few runs), the panel's last ten run receipts (in the plugin's own store under your Claude Code config folder), and with `/duo:setup` also `~/.claude/duo-usage.json`. duo's own scripts make no network calls (the agents themselves use Claude Code's normal tools, such as the shell, and the advisor can fetch web pages).

**duo-flow.** The original flow with Opus and Fable workers ([README](plugins/duo-flow)): `/plugin install duo-flow@duo`.

**session-band.** A band above the prompt with turn, speed, cost, cache countdown and context. Optional: `/plugin install session-band@duo`.

## Requirements and uninstall

A recent Claude Code (tested on 2.1.314, needs 2.1.292 or later) on a Pro or Max plan; the usage reading needs a subscription. The panel works in the desktop app.

To update, refresh the marketplace, then each plugin you installed, and restart Claude Code:

```
claude plugin marketplace update duo
claude plugin update duo@duo
claude plugin update duo-progress@duo
```

To remove duo (also uninstall `duo-flow@duo` and `session-band@duo` if you added them; the last line removes the marketplace):

```
/plugin uninstall duo@duo
/plugin uninstall duo-progress@duo
/plugin marketplace remove duo
```

Only if you ran `/duo:setup` (it is what creates the backup), put your status line back: change `statusLine` in `~/.claude/settings.json` to what it was (the backup `~/.claude/settings.json.bak-duo` shows the old value; copying the whole file back also undoes any settings you changed since), and delete `~/.claude/duo-usage-cache.sh`, `duo-usage.json`, `duo-limit-hit.json` and `duo-history.jsonl` if you like.

## Questions and words

**Do I have to create or steer anything?** No. Claude creates the agents and picks models; you watch. Shape duo only with `CLAUDE.md` rules if you want.

**What is an agent? A model? Effort?** An *agent* is a helper Claude starts for one task. The *model* (Haiku, Sonnet, Opus, Fable) is the brain it runs on. *Effort* (low to max) is how hard it thinks. duo shows all three for every agent.

**What is the "gate"?** Fable is asked to write the plan and to review the finished work; Sonnet does the building. Small jobs skip it.

**Will it use more of my limit?** Possibly, see the box at the top. Each run reports how much it used, so you can judge for yourself.

**Does it change my files?** The builder agents edit your project, as in any Claude Code run. The planner (the advisor), reviewer and verifier have no Edit or Write tools (they keep a shell for running checks and are told not to change files).

**Is Gemini supported?** Sessions of the Gemini CLI get cards in the panel. There is no Gemini usage meter for now: as checked with Gemini CLI 0.74.0, it keeps no usage limit or reset time in its local files, which is where the panel reads Codex's from. Showing one would mean asking Google with your sign-in, which the panel does not do, or guessing, and a guessed meter is worse than none.

**Something looks off.** Please [open an issue](https://github.com/googlarz/duo/issues) with what you saw.

## The crabs

Every agent in the panel is a small animated pixel crab, and its costume follows the job: a detective for verification, a robot for building, a doctor for fixes, a rocket for deploys, ninjas for speed, cold and hot fixes, and more (29 costumes; unknown jobs get the plain crab). They are decoration, and we like them. [See them all](assets/duo-crabs.svg).

<details>
<summary><b>How the flow works</b></summary>

<p align="center">
  <img src="assets/duo-stages.svg" alt="The seven duo stages and the model used at each: explore on Haiku or Sonnet, plan on your session model for small jobs and on Fable for bigger ones, build on Sonnet from low to max effort, verify on Sonnet, review on Fable, last resort on Opus or Fable" width="100%">
</p>

<p align="center">
  <img src="assets/duo-task.svg" alt="Each task: brief, built by Sonnet, checked by a fresh checker, reviewed by Fable, accepted. Failures go back with a defect list, max two Sonnet attempts, then Opus after a failed max attempt or Fable once per flow, as workers only with your approval" width="100%">
</p>

Sonnet does the volume and Fable is the gate. Up to 2 tasks skip both Fable calls (you plan them yourself); 3 to 4 low-risk tasks get the Fable plan and one final review. At most two Sonnet attempts per task and a checker that did not write the code. Then Opus (once, only if the second attempt was at `max` and failed) and Fable (once per flow: after Opus failed, or for a very high-stakes task), each as a worker only with your yes, unless pre-approved.

| Effort | Used for |
| --- | --- |
| `low` | renames, boilerplate, config, small fixes |
| `medium` | standard features, bugs with a known cause |
| `high` | delicate work: refactors, many edge cases (default ceiling) |
| `xhigh` | unfamiliar code, unclear root cause (after a failure or when explicit) |
| `max` | very complex logic, or a bug that survived xhigh |

Environment overrides win over duo: if you set `CLAUDE_CODE_SUBAGENT_MODEL` (especially with `_FORCE`) or `CLAUDE_CODE_EFFORT_LEVEL`, Claude Code applies them over duo's per-stage models and effort. Full rules: [SKILL.md](plugins/duo/skills/duo/SKILL.md). Whether duo costs more or less than plain Sonnet is what [the benchmark](benchmark/README.md) is meant to answer; [the first small run](benchmark/mini-run.md) only checks the plumbing.

</details>

<details>
<summary><b>What is in this repo</b></summary>

| Plugin | What it is |
| --- | --- |
| [duo](plugins/duo) | The flow and the eleven agents: model and effort per stage, a usage guard, a run history |
| [duo-progress](plugins/duo-progress) | The panel and the bar: every agent with model, steps and usage |
| [duo-flow](plugins/duo-flow) | claude-kit's savvy-flow (Opus and Fable workers), renamed |
| [session-band](plugins/session-band) | Band above the prompt: turn, speed, cost, cache countdown, context |

Develop: `scripts/check-versions.sh` before pushing (a plugin change needs a version bump, or `update` will not see it), `plugins/duo/scripts/selftest.sh`, `cd plugins/duo-progress && claude plugin test .`, `claude plugin validate .`, and `plugins/duo/scripts/gen-agents.sh` (regenerates the eight worker agents from one shared body).

</details>

---

## Credits

duo stands on the work of **[JohnnyVizz](https://github.com/JohnnyVizz)** and his [claude-kit](https://github.com/JohnnyVizz/claude-kit): the orchestration flow (savvy-flow, now `duo-flow`), the tiered-worker idea, the agents panel (savvy-progress, now `duo-progress`) and session-band all come from it. This repository began as a fork of it, keeps his code and licence, and adapts the idea to Pro and Max plans. Thank you.

MIT licence, see [LICENSE](LICENSE). Original work © 2026 JohnnyVizz (written "johnnyvizz" in the licence file); duo additions © 2026 googlarz.
