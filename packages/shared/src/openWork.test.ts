import type { CosmosOpenWorkItem } from "@t3tools/contracts/cosmosConsole";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  applyOpenWork,
  FRONT_LONG_REST_MS,
  FRONT_REST_MS,
  isQuietReportTurn,
  isWorkReport,
  nextOpenWorkStep,
  type OpenWorkFacts,
  QUIET_LIMIT_MS,
  STOPPED_GRACE_MS,
  WAKE_LIMIT_MS,
} from "./openWork.ts";

const T0 = Date.parse("2026-12-29T10:00:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const asked = (ms: number, askId: string, ownTurn = true) =>
  ({
    type: "asked",
    target: { threadId: "w", title: "Worker" },
    askId,
    at: iso(ms),
    ownTurn,
  }) as const;
const item = (over: Partial<CosmosOpenWorkItem> = {}): CosmosOpenWorkItem => ({
  threadId: "w",
  title: "Worker",
  askedAt: iso(T0),
  lastAskedAt: iso(T0),
  lastAskId: "m1",
  asks: 1,
  ...over,
});
type Sender = OpenWorkFacts["sender"];
const facts = (
  over: Partial<Omit<OpenWorkFacts, "sender" | "front">> & {
    sender?: Partial<Sender>;
    front?: Partial<OpenWorkFacts["front"]>;
  } = {},
): OpenWorkFacts => ({
  worker: { type: "stopped", since: T0 + 1_000, completed: true },
  reports: [],
  turnStartedAt: T0,
  launchNotice: { pending: false, deliveredAt: null },
  ...over,
  sender: {
    gone: false,
    busy: false,
    heardWake: false,
    movedOn: null,
    read: null,
    settledOwn: false,
    ...over.sender,
  },
  front: { hearing: false, dealt: false, ...over.front },
});
const LATER = T0 + 24 * 60 * 60_000;
const working = { type: "working", activeAt: T0 } as const;
const turn = { runId: "r" };
const stopped = { type: "stopped", since: T0, completed: true } as const;

describe("open work", () => {
  it("never leaves the list while nobody answered or dealt with it", () => {
    const woken = item({ wokenAt: iso(T0 + 1), wokenFor: "stopped", wakes: 1 });
    const silent = { ...woken, silentAt: iso(T0 + 2) };
    for (const work of [item(), woken, silent, item({ asks: 2 })])
      for (const worker of [stopped, working, { type: "asks" }, { type: "unreachable" }] as const)
        for (const reports of work.asks === 2 ? [[], [T0 + 5]] : [[]])
          for (const sender of [{ busy: true, read: turn, movedOn: turn }, { heardWake: true }, {}])
            expect(nextOpenWorkStep(work, facts({ worker, reports, sender }), LATER).type).not.toBe(
              "close",
            );
  });

  it("closes with a report, once the worker has stopped", () => {
    const reports = [T0 + 5_000];
    const step = (work: CosmosOpenWorkItem, over: Parameters<typeof facts>[0]) =>
      nextOpenWorkStep(work, facts({ reports, ...over }), LATER);
    expect(step(item(), {})).toEqual({ type: "close", by: "report" });
    // It reported and goes on: that is no late report, unless it hangs.
    const due = item({ dueAt: iso(T0 + 1) });
    const busy = { type: "working", activeAt: LATER - 1 } as const;
    expect(step(due, { worker: busy }).type).toBe("wait");
    expect(step(due, { worker: working })).toEqual({ type: "wake", reason: "late" });
    // It said that it started, and then its turn failed.
    const failed = { type: "stopped", since: T0 + 9_000, completed: false } as const;
    expect(step(item(), { worker: failed })).toEqual({ type: "wake", reason: "stopped" });
    const wake = { type: "wake", reason: "stopped" };
    // It said that it started, and asks the reader: the work is not over.
    expect(step(item(), { worker: { type: "asks" } }).type).toBe("wait");
    // It said that it started, went on for an hour, and ended without a word.
    const quiet = { type: "stopped", since: T0 + 3_600_000, completed: true } as const;
    expect(step(item(), { worker: quiet })).toEqual(wake);
    // A report from before the newest message, or before its turn, says nothing about it.
    expect(step(item({ lastAskedAt: iso(T0 + 9_000) }), {})).toEqual(wake);
    expect(step(item({ asks: 2 }), { reports: [T0 + 1, T0 + 2], turnStartedAt: T0 + 3 })).toEqual(
      wake,
    );
  });

  it("wakes the sender when the worker stopped, hung, missed its time or went away", () => {
    const step = (work: CosmosOpenWorkItem, worker: OpenWorkFacts["worker"], now: number) =>
      nextOpenWorkStep(work, facts({ worker }), now);
    const late = { type: "wake", reason: "late" };
    expect(step(item(), stopped, T0 + STOPPED_GRACE_MS - 1).type).toBe("wait");
    expect(step(item(), stopped, T0 + STOPPED_GRACE_MS)).toEqual({
      type: "wake",
      reason: "stopped",
    });
    expect(step(item(), working, T0 + QUIET_LIMIT_MS - 1).type).toBe("wait");
    expect(step(item(), working, T0 + QUIET_LIMIT_MS)).toEqual(late);
    const due = item({ dueAt: iso(T0 + 60_000) });
    expect(step(due, working, T0 + 60_000)).toEqual(late);
    expect(step(due, { type: "asks" }, T0 + 60_000)).toEqual(late);
    // After a look at late work it has its new time, however long it has been quiet.
    expect(step(item({ dueAt: iso(LATER) }), working, LATER - 1).type).toBe("wait");
    expect(step(item(), { type: "unreachable" }, T0 + QUIET_LIMIT_MS)).toEqual({
      type: "wake",
      reason: "unreachable",
    });
  });

  it("is stalled only when the woken sender did nothing about it", () => {
    const wokenAt = T0 + 600_000;
    const woken = item({ wokenAt: iso(wokenAt), wokenFor: "stopped", wakes: 1 });
    const step = (
      sender: Partial<Sender>,
      now: number,
      work = woken,
      worker: OpenWorkFacts["worker"] = stopped,
    ) => nextOpenWorkStep(work, facts({ sender, worker }), now);
    const failed = { ...stopped, completed: false };
    const heard = { heardWake: true };
    const closed = { type: "close", by: "sender", runId: "r" };
    expect(step({ ...heard, busy: true, read: turn }, LATER).type).toBe("wait");
    expect(step({ ...heard, read: turn }, wokenAt + 6)).toEqual({ ...closed, read: true });
    expect(step({ ...heard, movedOn: turn }, wokenAt + 6)).toEqual({ ...closed, read: false });
    expect(step(heard, wokenAt + 6).type).toBe("stall");
    // A look does not mend work that failed.
    expect(step({ ...heard, read: turn }, wokenAt + 6, woken, failed).type).toBe("stall");
    // It never got a turn, such as at a usage limit.
    expect(step({}, wokenAt + WAKE_LIMIT_MS - 1).type).toBe("wait");
    expect(step({}, wokenAt + WAKE_LIMIT_MS).type).toBe("stall");
    // Nobody is there to wake.
    expect(nextOpenWorkStep(item(), facts({ sender: { gone: true } }), LATER).type).toBe("stall");
  });

  it("gives late work more time, and after three wakes calls it stalled", () => {
    const wokenAt = T0 + 600_000;
    const step = (wakes: number, worker: OpenWorkFacts["worker"], read = true, now = LATER) =>
      nextOpenWorkStep(
        item({ wokenAt: iso(wokenAt), wokenFor: "stopped", wakes }),
        facts({ worker, sender: { heardWake: true, read: read ? turn : null } }),
        now,
      ).type;
    expect(step(1, working)).toBe("extend");
    expect(step(1, working, false)).toBe("extend");
    expect(step(3, working)).toBe("stall");
    expect(step(3, working, true, wokenAt + 1)).toBe("wait");
    expect(step(3, { type: "unreachable" })).toBe("stall");
    // "Go on" after each stop starts no new count.
    const ledger = applyOpenWork({ items: [item({ wakes: 3 })], workers: [] }, asked(T0 + 1, "m2"));
    expect(nextOpenWorkStep(ledger.items[0]!, facts(), LATER).type).toBe("stall");
  });

  it("takes stalled work to the front thread until somebody deals with it", () => {
    const silentAt = T0 + 600_000;
    let work = item({ wokenAt: iso(T0), wakes: 1, silentAt: iso(silentAt) });
    const step = (now: number, over: Parameters<typeof facts>[0] = {}) =>
      nextOpenWorkStep(work, facts(over), now).type;
    const tried = (at: number, messageId?: string) => {
      work = applyOpenWork(
        { items: [work], workers: [] },
        {
          type: "front-tried",
          key: ":w",
          askId: "m1",
          at: iso(at),
          ...(messageId === undefined ? {} : { messageId }),
        },
      ).items[0]!;
    };
    expect(step(silentAt)).toBe("wake-front");
    // Out of reach: it is tried again each hour, and that is no wake.
    for (let round = 0; round < 5; round += 1) tried(silentAt);
    expect(work.frontWakes).toBeUndefined();
    expect(step(silentAt + FRONT_REST_MS - 1)).toBe("wait");
    expect(step(silentAt + FRONT_REST_MS)).toBe("wake-front");
    tried(silentAt, "f1");
    expect(step(silentAt + FRONT_REST_MS, { front: { hearing: true } })).toBe("wait");
    tried(silentAt, "f2");
    tried(silentAt, "f3");
    expect(step(silentAt + FRONT_LONG_REST_MS - 1)).toBe("wait");
    expect(step(silentAt + FRONT_LONG_REST_MS)).toBe("wake-front");
    // The reader has its question, or somebody is at it.
    expect(step(LATER * 2, { worker: { type: "asks" } })).toBe("wait");
    expect(step(LATER * 2, { sender: { busy: true } })).toBe("wait");
    expect(nextOpenWorkStep(work, facts({ front: { dealt: true } }), silentAt)).toEqual({
      type: "close",
      by: "front",
    });
    // The machine stays away, and the sender found another way.
    const away = { worker: { type: "unreachable" }, sender: { movedOn: turn } } as const;
    expect(step(silentAt, away)).toBe("close");
    // It runs again, so it is stalled no more, and its next stop does not start a new count.
    const runs = { type: "working", activeAt: silentAt + 1 } as const;
    expect(step(silentAt + 2, { worker: runs })).toBe("extend");
    const again = applyOpenWork(
      { items: [work], workers: [] },
      { type: "extended", key: ":w", askId: "m1", dueAt: iso(LATER) },
    ).items[0]!;
    expect(again.silentAt).toBeUndefined();
    expect(again.frontWakes).toBe(3);
  });

  it("takes T3's notice of the ended turn for the wake, and no notice of an earlier turn", () => {
    const step = (launchNotice: OpenWorkFacts["launchNotice"], since = T0) =>
      nextOpenWorkStep(item(), facts({ launchNotice, worker: { ...stopped, since } }), LATER);
    expect(step({ pending: true, deliveredAt: null }).type).toBe("wait");
    const deliveredAt = T0 + 7_000;
    expect(step({ pending: false, deliveredAt })).toEqual({ type: "woken", at: deliveredAt });
    expect(step({ pending: false, deliveredAt }, deliveredAt + 1)).toEqual({
      type: "wake",
      reason: "stopped",
    });
  });

  it("keeps an item that a newer message opened again", () => {
    let ledger = applyOpenWork(undefined, asked(T0, "m1"));
    ledger = applyOpenWork(ledger, {
      type: "woke",
      key: ":w",
      askId: "m1",
      at: iso(T0 + 1),
      reason: "stopped",
      messageId: "wake",
    });
    ledger = applyOpenWork(ledger, asked(T0 + 2, "m2"));
    ledger = applyOpenWork(ledger, asked(T0 + 3, "m3", false));
    const before = item({ lastAskedAt: iso(T0 + 2), lastAskId: "m2", asks: 2, wakes: 1 });
    expect(ledger.items).toEqual([
      item({ lastAskedAt: iso(T0 + 3), lastAskId: "m3", asks: 2, wakes: 1, before }),
    ]);
    const stale = { type: "closed", key: ":w", askId: "m2", at: iso(T0 + 4) } as const;
    expect(applyOpenWork(ledger, stale)).toBe(ledger);
    const closed = applyOpenWork(ledger, { ...stale, askId: "m3" });
    expect(closed).toEqual({ items: [], workers: [":w"], clearedAt: iso(T0 + 4) });
    // The same message is heard again after a restart.
    expect(applyOpenWork(ledger, asked(T0 + 3, "m3", false))).toBe(ledger);
  });

  it("lets a message that wants no report leave the work as it was", () => {
    // Its wake counts on: else the next one would be taken for the same again, and not sent.
    const first = applyOpenWork(applyOpenWork(undefined, asked(T0, "m1")), {
      type: "woke",
      key: ":w",
      askId: "m1",
      at: iso(T0),
      reason: "stopped",
      messageId: "wake",
    });
    const second = applyOpenWork(first, asked(T0 + 1, "m2", false));
    const unasked = (askId: string) =>
      ({ type: "unasked", key: ":w", askId, at: iso(T0 + 2) }) as const;
    expect(applyOpenWork(second, unasked("m2")).items).toEqual(first.items);
    expect(applyOpenWork(first, unasked("m1")).items).toEqual([]);
  });

  it("shows the turn that ended the last of the work, and one that T3 had to ask for", () => {
    const other = { threadId: "v", title: "Other" };
    const both = applyOpenWork(applyOpenWork(undefined, asked(T0, "m1")), {
      ...asked(T0, "n1"),
      target: other,
    });
    const close = (key: string, askId: string, runId: string, isResult?: true) =>
      ({
        type: "closed",
        key,
        askId,
        at: iso(T0 + 9),
        runId,
        ...(isResult && { isResult }),
      }) as const;
    const one = applyOpenWork(both, close(":w", "m1", "r1"));
    const none = applyOpenWork(one, close(":v", "n1", "r2"));
    expect(one.resultRuns).toBeUndefined();
    expect(isQuietReportTurn("r1", "Noted.", none)).toBe(true);
    expect(isQuietReportTurn("r2", "Noted.", none)).toBe(false);
    expect(isQuietReportTurn("r1", "Merge it?", none)).toBe(false);
    expect(applyOpenWork(both, close(":w", "m1", "r1", true)).resultRuns).toEqual(["r1"]);
  });

  it("knows a report from a message of the reader or of who gave the work", () => {
    const workers = new Set([":w", "env:r"]);
    const from = (message: object) =>
      isWorkReport(
        { createdBy: "agent", ...message } as Parameters<typeof isWorkReport>[0],
        workers,
      );
    expect(from({ senderThreadId: "w" })).toBe(true);
    expect(from({ linkedSender: { environmentId: "env", threadId: "r" } })).toBe(true);
    expect(from({ notification: { source: { kind: "system", launchedThreadId: "x" } } })).toBe(
      true,
    );
    expect(from({ senderThreadId: "boss" })).toBe(false);
    expect(from({ createdBy: "user", senderThreadId: "w" })).toBe(false);
  });
});
