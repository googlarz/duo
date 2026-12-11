# History, learning and context hygiene (read from SKILL.md section 14)

## History file

`~/.claude/duo-history.jsonl` is duo's own log, one JSON line per finished run, written by you at close with Bash (`printf '%s\n' '<json>' >> ~/.claude/duo-history.jsonl`):

`{"at": epoch s, "title", "tasks": {"low": n, "medium": n, ...}, "opus_calls": n, "fable_calls": n, "escalations": n, "returns": n, "fails": n, "cost_usd": {"Sonnet 5.5": usd, ...} or null, "used_5h": pct points or null, "used_7d": pct points or null, "shape": "loop"|"swarm"|"duo"}`

- `returns` counts tasks sent back for another attempt, `fails` the verifier and reviewer reports that opened with FAIL, plus failed command checks. `cost_usd` is copied from the panel's answer to `finished: true` ("cost by model", subagents only, not your own session); null when it gave none.
- `shape` is optional: how the work ran, written at close: `loop` or `swarm` only when the whole run was one loop or one swarm, else `duo`. A line without it counts as `duo`.
- Create the file if it is missing; if a write fails, skip it silently.
- The file stays on the user's machine; tell them it exists in the final report once.

## Forecast and learning

- Before planning, read at most the last 40 lines.
- Ignore `loop` and `swarm` lines when forecasting and learning about ordinary flows (each counts as one task, `loops.md`, so they mislead).
- Forecast = the range of `used_5h` over past runs of a similar size (task count within one), shown as a range, not a point. With fewer than 3 such runs, say nothing about it.
- Learning: if a tier shows escalations in more than a third of its past runs, start similar tasks one tier higher and say so in one line.

## Context hygiene

Every earlier message is resent on every turn, so a session that carries a finished flow pays for it on each later request. Once the run is reported and the user's next request is unrelated to it:

1. Write anything worth keeping to a file or memory first (decisions, open questions, the history line).
2. Clear the conversation yourself: call `mcp__ccd_session_mgmt__clear_session` with `session_id: "self"` if it is among your tools (load it with ToolSearch; the app asks the user to approve, and the old conversation stays recoverable through "Resume previous session"), otherwise tell the user to run `/clear`.

If the next request continues the same work, use `/compact` instead of clearing.
