// Holding questions that several people declined (ADR 0045, policy dispatch.declined_hold_after; issues 5301, 13304,
// 13410, 13576, 13922, 14474). Next-task already skips a task for the one person who released it as already-reported,
// premise-doubtful or out-of-scope (`dispatch.no_reoffer_release_reasons`, ADR 0037), but offers it to everyone else.
// A question answered under another task ID is never "answered" by its own ID, so it went round the whole swarm, one
// release each. Here a task of a `dispatch.single_answer_kinds` kind is held once `dispatch.declined_hold_after`
// different people released it with one of those reasons and no lease on it was fulfilled: next-task offers it to
// nobody, and the active task window and the question pool do not count it as work on offer. Nothing is stored and
// the task stays open: a claim by name still works, and a fulfilled lease lifts the hold. Without the key (or with a
// value below 1) the rule is off.
import type { Ctx } from "./context.ts";
import { all } from "./db.ts";
import { GUARDRAIL_REASON } from "./util.ts";

/** Default for `dispatch.no_reoffer_release_reasons` (as in leases.ts). */
const DECLINE_REASONS_DEFAULT = ["already-reported", "premise-doubtful", "out-of-scope"];
/** Policy values are written into SQL as literals below, so only plain lowercase identifiers are accepted. */
const PLAIN = /^[a-z][a-z0-9-]{0,63}$/;

export interface DeclineHold {
  /** Distinct people whose declines hold a task. */
  after: number;
  /** Release reasons that count as a decline. The guardrail reason (ADR 0043) is model-specific and never counts. */
  reasons: string[];
  /** Task kinds the hold applies to. */
  kinds: string[];
}

const plainList = (v: unknown, fallback: string[]): string[] =>
  (Array.isArray(v) ? v : fallback).filter((x): x is string => typeof x === "string" && PLAIN.test(x));

/** The hold rule from policy, or null when it is off. */
export function declineHold(ctx: Ctx): DeclineHold | null {
  const d = ctx.policy.dispatch;
  const after = d.declined_hold_after;
  if (typeof after !== "number" || !Number.isInteger(after) || after < 1) return null;
  const reasons = plainList(d.no_reoffer_release_reasons, DECLINE_REASONS_DEFAULT).filter((r) => r !== GUARDRAIL_REASON);
  const kinds = plainList(d.single_answer_kinds, []);
  if (!reasons.length || !kinds.length) return null;
  return { after, reasons, kinds };
}

const literals = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(",");

/**
 * SQL condition: the task with id `taskIdExpr` and kind `kindExpr` is held. For queries that count work on offer
 * (the active task window). Policy values are checked by `declineHold` before they are written in.
 */
export function heldByDeclinesSql(h: DeclineHold, taskIdExpr: string, kindExpr: string): string {
  return `(${kindExpr} IN (${literals(h.kinds)})
    AND (SELECT COUNT(DISTINCT dh.holder) FROM leases dh WHERE dh.task = ${taskIdExpr} AND dh.state = 'released'
         AND dh.release_reason IN (${literals(h.reasons)})) >= ${h.after}
    AND NOT EXISTS (SELECT 1 FROM leases df WHERE df.task = ${taskIdExpr} AND df.state = 'fulfilled'))`;
}

/** The IDs of the tasks held now, from one grouped read of the leases. Empty when the rule is off. */
export function heldByDeclines(ctx: Ctx, h: DeclineHold | null = declineHold(ctx)): Set<string> {
  if (!h) return new Set();
  const marks = (xs: readonly unknown[]) => xs.map(() => "?").join(",");
  return new Set(all<{ task: string }>(ctx.db,
    `SELECT task FROM leases
      WHERE state = 'released' AND kind IN (${marks(h.kinds)}) AND release_reason IN (${marks(h.reasons)})
        AND task NOT IN (SELECT task FROM leases WHERE state = 'fulfilled')
      GROUP BY task HAVING COUNT(DISTINCT holder) >= ?`, ...h.kinds, ...h.reasons, h.after).map((r) => r.task));
}
