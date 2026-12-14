# 0045 — Hold a question that several people declined

Status: PROPOSED (contributor platform PR; needs a maintainer's decision). The threshold is policy
(`dispatch.declined_hold_after`, proposed value 2) and the rule is off without the key.

## Context

Since ADR 0037 (amendment of 2026-12-12, `dispatch-3`), next-task never offers a task again to a person who released
a lease on it as `already-reported`, `premise-doubtful` or `out-of-scope`. It still offers the task to everyone else.
That is enough when the answer is recorded under the task's own ID: the task is then answered, retired at once
(`answered_retire_after: 0`) and withheld from everyone (`single_answer_kinds`, dispatch-5).

Most repeated work does not look like that. The question bank holds many near-duplicates, and a question is often
answered by a merged record filed under another task ID. Its own ID never becomes answered, so the task stays open
and next-task hands it to one contributor after another. Each of them finds the earlier holders' outcome notes only
after claiming, checks the cited record, posts another note, files another prior-work report and releases. The bug
reports describe the same loop: issues 5301, 13304, 13410, 13576, 13922 and 14474. Examples there: TASK-003095 had
29 leases, 28 with notes saying it was already answered; TASK-011374 and TASK-020527 came with three to five such
notes each. Each repeat costs a lease, a release from the contributor's weekly allowance
(`non_submitted_releases_per_7d`), and a duplicate report for triage.

ADR 0040 already treats two declines as a signal for question-sourcing tasks (`replenish.close_after_declined: 2`).
ADR 0037 keeps an unanswered question open whatever its releases say (test "an unanswered question is never retired
by already-reported releases"), so that a few wrong releases cannot remove a question for good.

## Decision

1. **Hold, do not retire.** A task of a `dispatch.single_answer_kinds` kind is held once at least
   `dispatch.declined_hold_after` different people released leases on it with a reason in
   `dispatch.no_reoffer_release_reasons` and no lease on it is fulfilled. Guardrail releases (ADR 0043) never count:
   they say something about a model, not about the question.
2. **Next-task offers a held task to nobody.** A `no-work` reply counts it as `declined-by-others`.
3. **A claim by name still works**, as for the per-person rule, so someone who believes the earlier holders were
   wrong can take it and answer it. A fulfilled lease lifts the hold.
4. **Not work on offer.** The active task window (ADR 0041) and the question pool (ADR 0040, `issuableQuestions`) do
   not count a held task. Otherwise held tasks would fill the window and the pool and stop both from refilling.
5. **Nothing is stored.** The hold is computed from the leases on each call (one grouped query for next-task and the
   pool, one correlated condition in the window's on-offer queries, both served by the `leases_task` index). The task
   keeps its base state, so the release history and a rebuild behave as before.

## Consequences

- An already-answered question costs at most `declined_hold_after` leases instead of one per contributor.
- Two people who decline wrongly can hide a question from next-task. It stays open and claimable by name, and the
  threshold is policy; triage of the prior-work reports can still retire or reopen it by hand.
- Review kinds and multi-person coverage kinds are untouched: they are not in `single_answer_kinds`.
