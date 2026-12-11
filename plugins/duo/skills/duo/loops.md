# Loops and swarms (SKILL.md section 12a)

Section numbers below are those of `SKILL.md`.

**Loop** (replaces the 2 Sonnet attempts): only for a task whose done is a pass/fail command (tests, build, lint) unlikely to pass first try. Mark it in the plan as `loop: <command>, limit 3` (iteration limit 5 at most).
- Each iteration is a new worker on the same tier, briefed with the input scope and the last failing output; run the command after each. Partial, empty and blocked reports count as iterations (a blocked one that section 12 exempts does not); a rate-limit death does not.
- Stop when the command passes and the verifier accepts (below), at the iteration limit, on the same failure twice, or when usage reaches the cap (section 5). A loop stopped by the usage cap is not a failed loop, but its iterations count: section 5.
- The worker may not edit the check (tests, config, the command); a diff that touches it (without git: against the snapshot, section 11) ends the loop as failed.
- On a pass, a fresh `duo-verifier` runs the command once more and checks the work against the brief. Any verifier result other than PASS means the task is not accepted and that iteration failed: if iterations remain, the next worker gets the verifier's output (the check stays off limits); the same finding twice counts for the same-failure-twice stop. With none left, the loop has failed. A failed loop has used up the task's attempts: report or re-plan; no further retry or escalation without asking.

**Swarm** (the Workflow tool): only for many items under one brief, and only when the user asked for it in their own words or said yes to your offer; otherwise offer it in one line and run waves of at most 3. Without the Workflow tool, run waves.
- The 3-worker cap does not apply inside a swarm. Never at the usage cap (section 5), never `duo-opus` or Fable per item. State the agent count and an item budget first.
- The brief states the input scope (accepted types and ranges, what is out of scope); the verifier and the reviewer get the same scope, and behaviour outside it is not a defect.
- Pilot on 2-3 items and check them before the rest; check every item mechanically and have a fresh verifier sample the results.
- An item fails on a failed check, a defect found by you, the verifier or the reviewer, a missing, empty or partial result, or a blocked one as section 12 counts it (a rate-limit death is interrupted, not a failure: section 12). This replaces section 12's tier jump: one retry by a new worker on the same tier, briefed with the finding, outside the swarm in waves of at most 3; at the usage cap, no retry, report it. Then report; no escalation without asking.
- A defect found in the sample means the unsampled items are verified too.
- Only the orchestrator may strengthen a check, never a worker, and only inside the input scope; items already passed are run against the new check.
- A swarm is never fast path: the final review applies (`duo-reviewer`; on an Opus or Fable session your own, `sessions.md`; at the cap, section 5).
- Whether the panel shows swarm agents is unverified: say so.

In the history file a loop or a swarm counts as one task, so forecasts from such runs are rough.
