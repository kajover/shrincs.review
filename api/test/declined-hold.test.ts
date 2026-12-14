// Questions that several people declined (ADR 0045, policy dispatch.declined_hold_after, dispatch-9; issues 5301,
// 13304, 13410, 13576, 13922, 14474): once enough different people released a single-answer task as already-reported,
// premise-doubtful or out-of-scope, next-task offers it to nobody, and the window and the question pool stop counting
// it as work on offer. A claim by name still works. All IDs here are synthetic.
import { describe, expect, it } from "vitest";
import type { Policy } from "@shrincs/checker";
import { declineHold, heldByDeclines } from "../src/declined-hold.ts";
import { issuableQuestions } from "../src/replenish.ts";
import { windowOnOffer } from "../src/window.ts";
import { AGENT, MIN, POLICY, makeEnv, type TestEnv } from "./helpers.ts";

const profile = { capability: { tracks: ["cryptography", "engineering", "general"], tools: ["python"] } };
const ASKER = 9_450_001;

/** A synthetic lead-research question (like `POST /api/v1/questions`), open now. */
function question(env: TestEnv, id: string, priority = 90): void {
  env.ctx.db.prepare(`INSERT INTO tasks (id, kind, title, scope, scope_by_maintainer, skill_track, min_tier, slots, priority, points_basis, base_state, synthetic, subject, subject_round, subject_authors, subject_severity, available_at, imported_at)
    VALUES (?, 'lead-research', ?, 's', 1, 'general', 'T1', 6, ?, 'by-outcome', 'open', 1, ?, 1, ?, NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`)
    .run(id, `Question ${id}`, priority, `ASK-${id.slice(5)}#question`, JSON.stringify([ASKER]));
}

/** Only the tasks a test creates are open, and lease IDs start past the fixture's. */
function emptyQueue(env: TestEnv): void {
  env.ctx.db.prepare("UPDATE tasks SET base_state = 'retired' WHERE id != 'unsolicited-finding'").run();
  env.ctx.db.prepare("INSERT INTO counters (prefix, next) VALUES ('LSE', 9000) ON CONFLICT(prefix) DO UPDATE SET next = 9000").run();
}

async function contributor(env: TestEnv, id: number): Promise<string> {
  const t = await env.signIn(id, `u${id}`);
  expect((await env.req("PUT", "/api/v1/me/profile", { token: t, body: profile })).status).toBe(200);
  return t;
}

const j = async (r: Response) => (await r.json()) as any;
const nextTask = async (env: TestEnv, t: string) => {
  env.clock.advance(11_000);
  return j(await env.req("POST", "/api/v1/leases/next", { token: t, body: { agent: AGENT } }));
};
const claim = async (env: TestEnv, t: string, task: string): Promise<string> => {
  const r = await j(await env.req("POST", "/api/v1/leases/claim", { token: t, body: { agent: AGENT, task } }));
  expect(r.lease?.id, JSON.stringify(r)).toMatch(/^LSE-/);
  return r.lease.id as string;
};
const release = async (env: TestEnv, t: string, lease: string, reason: string) => {
  env.clock.advance(MIN);
  const r = await env.req("POST", `/api/v1/leases/${lease}/release`, { token: t, body: { reason } });
  expect(r.status).toBe(200);
};
/** `who` takes the task from next-task and releases it with `reason`. */
async function decline(env: TestEnv, who: number, task: string, reason: string): Promise<void> {
  const t = await contributor(env, who);
  const got = await nextTask(env, t);
  expect(got.task?.id, JSON.stringify(got)).toBe(task);
  await release(env, t, got.lease.id, reason);
}
const policyWith = (dispatch: Record<string, unknown>): Policy => {
  const p = structuredClone(POLICY) as Policy;
  Object.assign(p.dispatch, dispatch);
  return p;
};
const policyWithout = (key: string): Policy => {
  const p = structuredClone(POLICY) as Policy;
  delete (p.dispatch as Record<string, unknown>)[key];
  return p;
};

describe("the repository policy (dispatch-9)", () => {
  it("holds a question after two people declined it", () => {
    expect(POLICY.dispatch).toMatchObject({ version: "dispatch-9", declined_hold_after: 2 });
    const env = makeEnv();
    expect(declineHold(env.ctx)).toMatchObject({ after: 2, reasons: ["already-reported", "premise-doubtful", "out-of-scope"] });
    expect(declineHold(env.ctx)?.kinds).toContain("lead-research");
  });
});

describe("next-task", () => {
  it("offers a question to nobody once two different people declined it; a claim by name still works", async () => {
    const env = makeEnv();
    emptyQueue(env);
    question(env, "TASK-009501");
    await decline(env, 9_450_101, "TASK-009501", "already-reported");
    // One decline: still offered to everyone else.
    await decline(env, 9_450_102, "TASK-009501", "premise-doubtful");
    // Two: held.
    expect([...heldByDeclines(env.ctx)]).toEqual(["TASK-009501"]);
    const c = await contributor(env, 9_450_103);
    const none = await nextTask(env, c);
    expect(none).toMatchObject({ error: "no-work" });
    expect(none.reason).toContain("declined-by-others");
    expect(await claim(env, c, "TASK-009501")).toMatch(/^LSE-/);
  });

  it("offers the next question instead, and counts one person once", async () => {
    const env = makeEnv();
    emptyQueue(env);
    question(env, "TASK-009511", 90);
    question(env, "TASK-009512", 80);
    const a = await contributor(env, 9_450_111);
    // The same person declining twice (the second time by name) is one person.
    await release(env, a, (await nextTask(env, a)).lease.id, "already-reported");
    await release(env, a, await claim(env, a, "TASK-009511"), "already-reported");
    expect(heldByDeclines(env.ctx).size).toBe(0);
    await decline(env, 9_450_112, "TASK-009511", "out-of-scope");
    expect(heldByDeclines(env.ctx).has("TASK-009511")).toBe(true);
    const c = await contributor(env, 9_450_113);
    expect((await nextTask(env, c)).task.id).toBe("TASK-009512");
  });

  it("does not count releases that are not declines", async () => {
    const env = makeEnv();
    emptyQueue(env);
    question(env, "TASK-009521");
    await decline(env, 9_450_121, "TASK-009521", "time-exhausted");
    await decline(env, 9_450_122, "TASK-009521", "already-reported");
    expect(heldByDeclines(env.ctx).size).toBe(0);
    const c = await contributor(env, 9_450_123);
    expect((await nextTask(env, c)).task.id).toBe("TASK-009521");
  });

  it("is policy: without the key the question is still offered", async () => {
    const env = makeEnv({ policy: policyWithout("declined_hold_after") });
    emptyQueue(env);
    question(env, "TASK-009531");
    await decline(env, 9_450_131, "TASK-009531", "already-reported");
    await decline(env, 9_450_132, "TASK-009531", "already-reported");
    expect(declineHold(env.ctx)).toBeNull();
    const c = await contributor(env, 9_450_133);
    expect((await nextTask(env, c)).task.id).toBe("TASK-009531");
  });

  it("the threshold is policy", async () => {
    const env = makeEnv({ policy: policyWith({ declined_hold_after: 3 }) });
    emptyQueue(env);
    question(env, "TASK-009541");
    await decline(env, 9_450_141, "TASK-009541", "already-reported");
    await decline(env, 9_450_142, "TASK-009541", "already-reported");
    await decline(env, 9_450_143, "TASK-009541", "already-reported");
    const d = await contributor(env, 9_450_144);
    expect(await nextTask(env, d)).toMatchObject({ error: "no-work" });
  });
});

describe("work on offer", () => {
  it("the active task window and the question pool stop counting a held question", async () => {
    const env = makeEnv();
    emptyQueue(env);
    question(env, "TASK-009551", 90);
    question(env, "TASK-009552", 80);
    expect(windowOnOffer(env.ctx)).toBe(2);
    expect(issuableQuestions(env.ctx)).toBe(2);
    await decline(env, 9_450_151, "TASK-009551", "already-reported");
    expect(windowOnOffer(env.ctx)).toBe(2);
    await decline(env, 9_450_152, "TASK-009551", "already-reported");
    expect(windowOnOffer(env.ctx)).toBe(1);
    expect(issuableQuestions(env.ctx)).toBe(1);
  });
});
