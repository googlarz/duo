# Limit marker and wake-up (read from SKILL.md section 5)

`~/.claude/duo-limit-hit.json` (`{"at": epoch s, "session_id"}`) is a hint, written when a turn dies from a rate limit. A rate-limited worker may write none.

- Baseline: before the first dispatch, and again whenever the user resumes after a stop, read `at` from the file if it exists (otherwise 0).
- Check the file between dispatches. The marker counts only if its `at` is greater than the baseline, and is ignored when `five_hour.resets_at` from the usage reading you used is already in the past; with no reading, it counts.
- If it counts, or a worker error names a rate or usage limit (marker or not), stop dispatching, update the task states in the plan file (SKILL.md section 8) and report: accepted, finished-but-unreviewed, interrupted and pending tasks, and the plan file path. A worker or turn that died this way is interrupted, not a failed attempt.
- The reset time is the `resets_at` of the exhausted window (the one the limit error names, else any window at 95% or more; if several, the latest). With no reading, or no such `resets_at`: schedule no wake-up and tell the user.
- Otherwise offer, in one line, to resume by itself at that time. If a scheduling tool is among your tools (`CronCreate` or `ScheduleWakeup`, possibly deferred), schedule one wake-up then with a prompt that names the plan file and tells you to continue from it. Do it only after the user says yes, and say that the session must stay open for it to fire.
- If your own turn died, the user simply says continue and the flow resumes from the plan file.
- Switching model does not help for session or weekly limits (shared across models); only for a model-specific Opus or Sonnet limit message.
