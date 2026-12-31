import {
  readCardEdits,
  editCard,
  replayCardEdits,
  confirmCardEdits,
  withCardEdits,
  splitCardQueue,
} from "@t3tools/client-runtime/card-edits";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { FRONT_THREAD_PIN_ORDER_KEY } from "@t3tools/shared/pinOrderKey";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";

import { cardBucketOf, selectNextCard } from "@t3tools/shared/cardPriority";
import { signsForOtherCard } from "@t3tools/shared/cardSignature";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  doneCardKeysAtom,
  dispatchedDecisionKeysAtom,
  markCardDone,
  markDecisionDispatched,
} from "./cosmosDecisions";
import {
  buildCardStack,
  buildClosedStackItems,
  cardJumpIndex,
  cardKey,
  closedOverflowCountAtom,
  collapsedGroupId,
  collapsedStackGroupsAtom,
  computeClosedCardsCount,
  currentCardItem,
  expandCollapsedStackGroup,
  expandCollapsedStackScope,
  extractCardSignature,
  findOptimusThread,
  findRemotelyClosedCards,
  findUnreportedCards,
  formatRevisedDecisionMessage,
  groupStackItems,
  isStackGroupCollapsed,
  newerVersionOf,
  pruneConfirmedLocalKeys,
  recentClosedRecordsAtom,
  recordClosedCard,
  selectClosedThreadCards,
  selectThreadCard,
  type StackItem,
  stackGroupKey,
  settlesThread,
  shouldHoldFrontCard,
  snoozesThread,
  toggleCollapsedStackGroup,
  verifiedClosedCardsForThread,
  visibleGroupItems,
  withCurrentCard,
  withHeldCard,
  withReopenedCards,
} from "./cardStack";

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const shell = (id: string, source: object, facts: object = {}) =>
  ({
    environmentId: "local",
    id,
    title: `Thread ${id}`,
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T10:00:00.000Z",
    archivedAt: null,
    lineage: {},
    latestRun: null,
    runtime: null,
    source,
    ...facts,
  }) as unknown as EnvironmentThreadShell;
const note = (id: string, createdAt: string, kind: "result" | "alert" = "result") =>
  shell(id, { pendingNote: { id: `${id}-html`, kind, title: id, body: id, createdAt } });
const question = (id: string, createdAt: string) =>
  shell(id, {
    pendingDecision: { id: `${id}-html`, trigger: id, question: id, options: [], createdAt },
  });

const threads = [
  note("late", "2026-12-28T11:00:00.000Z"),
  note("early", "2026-12-28T09:00:00.000Z"),
  note("alert", "2026-12-28T11:30:00.000Z", "alert"),
  question("ask", "2026-12-28T11:45:00.000Z"),
];
const NONE = new Set<string>();
const ids = (items: readonly StackItem[]) => items.map((item) => item.threadId);

describe("buildCardStack", () => {
  it("puts questions first, then alerts, then results, each oldest first", () => {
    const { waiting } = buildCardStack(threads, NONE, NONE, NOW);

    expect(ids(waiting)).toEqual(["ask", "alert", "early", "late"]);
    expect(waiting[0]?.cardId).toBe("ask-html");
  });

  const several = shell("many", {
    // What an older client reads; a list of cards takes its place.
    pendingNote: {
      id: "m0-html",
      kind: "result",
      title: "m0",
      body: "m0",
      createdAt: "2026-12-28T09:30:00.000Z",
    },
    waitingCards: (["result", "decision", "urgent", "decision"] as const).map((kind, index) => ({
      id: `m${index}-html`,
      kind,
      title: `m${index}`,
      createdAt: `2026-12-28T09:3${index}:00.000Z`,
    })),
  });
  const titles = (items: readonly StackItem[]) => items.map((item) => item.summary);

  it("groups a thread only inside its bucket and separates results", () => {
    const { waiting } = buildCardStack([...threads, several], NONE, NONE, NOW);

    expect(titles(waiting)).toEqual(["m2", "m1", "m3", "ask", "alert", "early", "m0", "late"]);
  });

  it("takes an answered card or one put aside out of its thread, and leaves the others", () => {
    const stack = buildCardStack(
      [several],
      new Set(["local:many:m1-html"]),
      new Set(["local:many:m2-html"]),
      NOW,
    );

    expect(titles(stack.waiting)).toEqual(["m3", "m0"]);
    expect(titles(stack.aside)).toEqual(["m1"]);
  });

  it("ranks by effective tier, keeps FIFO siblings and returns to a seen head before results", () => {
    const page = (id: string, kind: string, tier: string, extra = {}) => ({
      id: id + "-html",
      kind,
      tier,
      title: id,
      createdAt: "2026-12-28T09:0" + id + ":00.000Z",
      ...extra,
    });
    const { waiting } = buildCardStack(
      [
        shell("same", {
          waitingCards: [
            page("1", "result", "client"),
            page("6", "decision", "client"),
            page("5", "blocker", "personal", {
              tierOverride: "client",
              cardId: "CRD-5",
              ticketId: "COSM-907",
            }),
          ],
        }),
        shell("other", {
          waitingCards: [
            page("0", "decision", "client"),
            page("4", "alert", "personal"),
            page("2", "decision", "product"),
            page("3", "decision", "internal"),
          ],
        }),
        shell("head", { waitingCards: [page("9", "urgent", "internal", { seenAt: 10 })] }),
        shell("fifo", {
          waitingCards: [page("8", "decision", "product"), page("7", "decision", "product")],
        }),
      ],
      NONE,
      NONE,
      NOW,
    );
    expect(titles(waiting)).toEqual(["9", "5", "6", "0", "2", "7", "8", "3", "4", "1"]);
    expect(waiting.map(cardBucketOf)).toEqual([0, 1, 1, 1, 2, 2, 2, 3, 4, 5]);
    expect(waiting[1]).toMatchObject({
      cardId: "5-html",
      hubCardId: "CRD-5",
      ticketId: "COSM-907",
      tier: "personal",
      tierOverride: "client",
    });
    expect(groupStackItems(waiting, stackGroupKey).map((g) => titles(g.items))).toEqual([
      ["9"],
      ["5", "6"],
      ["0"],
      ["2"],
      ["7", "8"],
      ["3"],
      ["4"],
      ["1"],
    ]);
    expect(selectNextCard(waiting, waiting[1])).toBe(waiting[2]);
    expect(waiting[0]?.seenAt).toBe(10);
    expect(selectNextCard(waiting.toSpliced(1, 1), waiting[2])).toBe(waiting[0]);
    expect(selectNextCard(waiting.slice(0, 1), waiting[0])).toBeUndefined();
  });

  it("keeps offline edits until each field is confirmed and accepts later remote changes", () => {
    const { waiting } = buildCardStack(threads, NONE, NONE, NOW);
    const card = { ...waiting[1]!, status: "open" as const, tier: "personal" as const };
    const local = editCard(editCard(new Map(), card.key, { status: "aside" }), card.key, {
      tierOverride: "client",
    });
    const edits = readCardEdits(JSON.stringify([...local]));
    const saved = withCardEdits(card, edits);
    expect(splitCardQueue([saved], NONE).aside).toEqual([saved]);
    const confirmed = confirmCardEdits(edits, [{ ...card, status: "aside" }]);
    const replayed: unknown[] = [];
    replayCardEdits([{ ...card, status: "aside" }], confirmed, NONE, (_, change) =>
      replayed.push(change),
    );
    expect(replayed).toEqual([{ tierOverride: "client" }]);
    const returned = withCardEdits(card, confirmed);
    expect(splitCardQueue([waiting[0]!, returned], NONE).waiting[0]).toBe(returned);
    const synced = confirmCardEdits(confirmed, [returned]);
    expect(synced.size).toBe(0);
    expect(cardBucketOf(withCardEdits(card, synced))).toBe(4);
  });

  it("folds away what the reader put aside and drops what was answered", () => {
    const stack = buildCardStack(
      threads,
      new Set(["local:early:early-html", "local:ask:ask-html"]),
      new Set(["local:late:late-html"]),
      NOW,
    );

    expect(ids(stack.waiting)).toEqual(["alert"]);
    expect(ids(stack.aside)).toEqual(["ask", "early"]);
  });
});

describe("a promise to come back", () => {
  const promising = (source: object = {}) =>
    shell("p", {
      waitingCards: [],
      promise: {
        text: "7 напрямів",
        createdAt: "2026-12-28T11:00:00.000Z",
        dueAt: "2026-12-28T11:15:00.000Z",
      },
      ...source,
    });
  const before = Date.parse("2026-12-28T11:14:00.000Z");

  it("is work to come until it falls due and after, and never a card", () => {
    const early = buildCardStack([promising()], NONE, NONE, before);
    const late = buildCardStack([promising()], NONE, NONE, NOW);
    const timing = { type: "back", at: "2026-12-28T11:15:00.000Z" };

    for (const stack of [early, late]) {
      expect(stack.waiting).toEqual([]);
      expect(stack.later).toMatchObject([{ text: "7 напрямів", timing }]);
    }
  });
});

describe("work that a thread sent to other threads", () => {
  const work = (title: string, over: object = {}) => ({
    threadId: title,
    title,
    askedAt: "2026-12-28T09:00:00.000Z",
    lastAskedAt: "2026-12-28T09:00:00.000Z",
    ...over,
  });

  const boss = (openWorkItems: object[], source: object = {}, over: object = {}) =>
    buildCardStack(
      [shell("boss", { waitingCards: [], openWorkItems, ...source }, over)],
      NONE,
      NONE,
      NOW,
    );

  it("names who the thread waits for and when T3 looks at it", () => {
    const { later, waiting } = boss([
      work("a", { dueAt: "2026-12-28T12:30:00.000Z" }),
      ...["b", "c", "d", "e"].map((title) =>
        work(title, { lastAskedAt: "2026-12-28T11:50:00.000Z" }),
      ),
    ]);
    expect(later).toMatchObject([
      {
        text: "Чекає звіту: a, b, c і ще 2",
        timing: { type: "check", at: "2026-12-28T12:30:00.000Z" },
      },
    ]);
    expect(waiting).toEqual([]);
  });

  it("stays in the list when it is stalled, also in a settled thread, and makes no card", () => {
    const stalled = work("coop", {
      silentAt: "2026-12-28T11:00:00.000Z",
      frontTriedAt: "2026-12-28T11:30:00.000Z",
      frontWakes: 1,
    });
    for (const over of [{}, { settledOverride: "settled" }]) {
      const { later, waiting } = boss([work("a"), stalled], {}, over);
      expect(later).toMatchObject([
        {
          text: "Застрягло: coop · Чекає звіту: a",
          timing: { type: "stalled", retryAt: "2026-12-28T12:30:00.000Z" },
        },
      ]);
      expect(waiting).toEqual([]);
    }
  });
});

describe("threads that need nothing from the reader", () => {
  const promise = {
    text: "7 напрямів",
    createdAt: "2026-12-28T11:50:00.000Z",
    dueAt: "2026-12-28T12:15:00.000Z",
  };
  const at = (status: string) => ({ runtime: { status, activeRunId: null } });
  const read = (threads: readonly EnvironmentThreadShell[], delegated = NONE) => {
    const { working, later } = buildCardStack(threads, NONE, NONE, NOW, delegated);
    return {
      working: working.map(({ threadId, text }) => [threadId, text]),
      later: later.map(({ threadId, text }) => [threadId, text]),
    };
  };

  it("are at work when T3 says so, with or without a promise, also when snoozed", () => {
    expect(
      read([
        shell("plain", {}, at("running")),
        shell("said", { promise }, at("running")),
        shell("asleep", { snoozedUntil: "9999-12-31T23:59:59.000Z" }, at("starting")),
        shell("done", {}, at("completed")),
      ]),
    ).toEqual({
      working: [
        ["asleep", null],
        ["plain", null],
        ["said", "7 напрямів"],
      ],
      later: [],
    });
  });

  it("wait at work while T3 follows them, and come back later when only a promise says so", () => {
    const waits = (description: string) => ({
      pendingBackgroundTasks: [{ taskId: "task", kind: "command", description }],
    });
    expect(
      read([
        shell("a", { promise }),
        shell("b", waits("Тести на CI"), at("idle")),
        shell("c", waits("cd /x && make"), at("idle")),
        shell("run", {}, at("running")),
        shell("d", {}, { ...at("running"), connectionPhase: "offline" }),
      ]),
    ).toEqual({
      working: [
        ["run", null],
        ["b", "Команда у фоні: Тести на CI"],
        ["c", "Команда у фоні"],
        ["d", "Немає зв'язку з машиною"],
      ],
      later: [["a", "7 напрямів"]],
    });
  });

  it("leaves a delegated thread to its parent", () => {
    const child = shell("child", {}, at("running"));

    expect(
      read(
        [child],
        new Set([threadKey({ environmentId: child.environmentId, threadId: child.id })]),
      ).working,
    ).toEqual([]);
  });
});

describe("an answer to a card", () => {
  const after = "2026-12-28T11:30:00.000Z";
  const card = (times: object) =>
    shell("t", {
      pendingNote: {
        id: "t-html",
        kind: "result",
        title: "t",
        body: "t",
        createdAt: "2026-12-28T11:00:00.000Z",
      },
      ...times,
    });

  it("is only what the reader wrote, not another agent's message", () => {
    const agent = card({ latestUserMessageAt: after, latestUserAuthoredMessageAt: null });
    const reader = card({ latestUserMessageAt: after, latestUserAuthoredMessageAt: after });

    expect(ids(buildCardStack([agent], NONE, NONE, NOW).waiting)).toEqual(["t"]);
    expect(buildCardStack([reader], NONE, NONE, NOW).waiting).toEqual([]);
  });
});

describe("a snoozed thread", () => {
  const snoozed = (names: readonly string[]) =>
    shell("z", {
      snoozedUntil: "9999-12-31T23:59:59.000Z",
      waitingCards: names.map((name) => ({
        id: `${name}-html`,
        kind: "decision",
        title: name,
        createdAt: "2026-12-28T09:30:00.000Z",
      })),
    });
  const aside = new Set(["local:z:a-html"]);

  it("keeps the card that put it to sleep in the list, and shows a new one", () => {
    const stack = buildCardStack([snoozed(["a", "new"])], aside, NONE, NOW);

    expect(stack.aside.map((item) => item.summary)).toEqual(["a"]);
    expect(stack.waiting.map((item) => item.summary)).toEqual(["new"]);
  });

  it("stays out of the way when the reader snoozed it from the sidebar", () => {
    const { waiting, aside: put } = buildCardStack([snoozed(["b"])], aside, NONE, NOW);

    expect([...waiting, ...put]).toEqual([]);
  });
});

describe("snoozesThread", () => {
  const page = {
    id: "a-html",
    kind: "decision",
    title: "a",
    createdAt: "2026-12-28T09:30:00.000Z",
  };
  it.each([
    ["the last card of an idle thread", { waitingCards: [page] }, {}, true],
    [
      "a card with others beside it",
      { waitingCards: [page, { ...page, id: "b-html" }] },
      {},
      false,
    ],
    [
      "the last card while the agent works",
      { waitingCards: [page], activeRunId: "run-1" },
      {},
      false,
    ],
    [
      "the last card of the locked front thread",
      { waitingCards: [page] },
      { pinnedAt: NOW, pinOrderKey: FRONT_THREAD_PIN_ORDER_KEY },
      false,
    ],
  ] as const)("for %s", (_name, source, facts, expected) => {
    const stack = buildCardStack([shell("t", source, facts)], NONE, NONE, NOW);

    expect(snoozesThread(stack.waiting[0]!, stack)).toBe(expected);
  });
});

describe("settlesThread", () => {
  const cards = (names: readonly string[], source: object = {}, facts: object = {}) =>
    shell(
      "t",
      {
        ...source,
        waitingCards: names.map((name) => ({
          id: `${name}-html`,
          kind: "decision",
          title: name,
          createdAt: "2026-12-28T09:30:00.000Z",
        })),
      },
      facts,
    );

  it.each([
    ["the last card of an idle thread", cards(["a"]), NONE, true],
    ["a card with others beside it", cards(["a", "b"]), NONE, false],
    [
      "a card whose last neighbour is put aside",
      cards(["a", "b"]),
      new Set(["local:t:b-html"]),
      false,
    ],
    ["the last card while the agent works", cards(["a"], { activeRunId: "run-1" }), NONE, false],
    [
      "the last card of the locked front thread",
      cards(["a"], {}, { pinnedAt: NOW, pinOrderKey: FRONT_THREAD_PIN_ORDER_KEY }),
      NONE,
      false,
    ],
  ])("for %s", (_name, thread, aside, expected) => {
    const stack = buildCardStack([thread, ...threads], aside, NONE, NOW);
    const card = stack.waiting.find((item) => item.summary === "a")!;

    expect(settlesThread(card, stack)).toBe(expected);
  });
});

describe("findOptimusThread", () => {
  const thread = (
    id: string,
    projectId: string,
    title: string,
    archivedAt: string | null = null,
    pinOrderKey: string | null = null,
  ) => ({ ...shell(id, {}), projectId, title, archivedAt, pinOrderKey }) as EnvironmentThreadShell;
  const projects = [
    { id: "op", title: "Optimus" },
    { id: "op-box", title: "CosmOS · Optimus" },
    { id: "web", title: "web-app" },
  ];

  it("is his live thread in his project, not a namesake elsewhere", () => {
    const threads = [
      thread("namesake", "web", "Optimus"),
      thread("old", "op", "Optimus", "2026-12-28T10:00:00.000Z"),
      thread("worker", "op", "Manager"),
      thread("his", "op", "Optimus"),
    ];

    expect(findOptimusThread(threads, projects)?.id).toBe("his");
    expect(findOptimusThread(threads.slice(0, 3), projects)).toBeNull();
  });

  it("prefers the server-pinned front-thread over an older unpinned Mac Optimus thread", () => {
    const threads = [
      thread("mac-old", "op", "Optimus", null, ""),
      thread("box-front", "op-box", "Optimus", null, "!"),
    ];

    expect(findOptimusThread(threads, projects)?.id).toBe("box-front");
  });

  it("falls back to a CosmOS · Optimus project when no front-thread pin key is set", () => {
    const threads = [
      thread("old-front", "op", "Optimus", "2026-12-29T22:00:00.000Z", "!"),
      thread("box-optimus", "op-box", "Optimus"),
    ];

    expect(findOptimusThread(threads, projects)?.id).toBe("box-optimus");
  });
});

describe("selectThreadCard", () => {
  const row = (item: object) => ({ item }) as unknown as ThreadStructureVisibleTurnItem;
  const page = row({
    type: "dynamic_tool",
    status: "completed",
    toolName: "mcp__t3-code__html_render",
    updatedAt: DateTime.makeUnsafe("2026-12-28T10:00:00.000Z"),
    output: JSON.stringify({ htmlRender: { attachmentId: "p-html", title: "Card", height: 200 } }),
  });
  const message = (createdBy: "user" | "agent", text = "") =>
    row({ type: "user_message", messageId: "message", createdBy, text });
  const reply = row({ type: "assistant_message" });

  it("keeps a card unanswered when only another agent wrote after it", () => {
    expect(selectThreadCard([message("user"), page, reply, message("agent"), reply])).toMatchObject(
      {
        cardId: "p-html",
        answered: false,
      },
    );
  });

  it("counts an answer that came through cosmohub", () => {
    expect(selectThreadCard([page, message("agent", "✓ Так\n\n— зі сторінки p")])?.answered).toBe(
      true,
    );
  });

  it("knows the reader answered, and finds none in a thread without a page", () => {
    expect(selectThreadCard([page, reply, message("user")])?.answered).toBe(true);
    expect(selectThreadCard([message("user"), reply])).toBeNull();
  });
});

describe("withCurrentCard", () => {
  const listed = buildCardStack(threads, NONE, NONE, NOW);
  const cardOf = (id: string) =>
    currentCardItem(shell(id, {}), {
      cardId: `${id}-html`,
      title: id,
      createdAt: "2026-12-28T11:50:00.000Z",
      answered: false,
    });

  it("puts the open thread's unlisted card first, or under the ones put aside", () => {
    const here = cardOf("here");

    expect(ids(withCurrentCard(listed, here, false, NONE).waiting)[0]).toBe("here");
    expect(ids(withCurrentCard(listed, here, false, new Set([here.key])).aside)).toEqual(["here"]);
    expect(withCurrentCard(listed, cardOf("early"), false, NONE)).toBe(listed);
  });

  it("trusts a server that lists cards one by one", () => {
    const thread = shell("many", {
      waitingCards: [
        { id: "q-html", kind: "decision", title: "q", createdAt: "2026-12-28T09:30:00.000Z" },
      ],
    });
    const stack = buildCardStack([thread], NONE, NONE, NOW);
    const last = (cardId: string) =>
      currentCardItem(thread, {
        cardId,
        title: "last",
        createdAt: "2026-12-28T11:50:00.000Z",
        answered: true,
      });

    expect(withCurrentCard(stack, last("q-html"), true, NONE)).toBe(stack);
    expect(withCurrentCard(stack, last("other-html"), false, NONE)).toBe(stack);

    // An authoritative empty waitingCards list (card closed/answered on another device) is trusted too.
    const emptyThread = shell("emptied", { waitingCards: [] });
    const emptyStack = buildCardStack([emptyThread], NONE, NONE, NOW);
    const staleCurrent = currentCardItem(emptyThread, {
      cardId: "closed-remotely-html",
      title: "Closed elsewhere",
      createdAt: "2026-12-28T11:50:00.000Z",
      answered: false,
    });
    expect(withCurrentCard(emptyStack, staleCurrent, false, NONE)).toBe(emptyStack);
  });

  it("drops a card the reader answered in the chat, also while the server still lists it", () => {
    expect(withCurrentCard(listed, cardOf("here"), true, NONE)).toEqual(listed);
    expect(ids(withCurrentCard(listed, cardOf("early"), true, NONE).waiting)).toEqual([
      "ask",
      "alert",
      "late",
    ]);
  });
});

describe("a thread that waits for the reader without a page", () => {
  const listed = (id: string, source: object, rest: object = {}) =>
    ({
      ...shell(id, { status: "completed", waitingCards: [], ...source }),
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
      runtime: null,
      latestRun: { runId: "run", status: "completed", completedAt: "2026-12-28T11:00:00.000Z" },
      lastVisitedAt: "2026-12-28T10:00:00.000Z",
      ...rest,
    }) as unknown as EnvironmentThreadShell;
  const failedRun = { runId: "run", status: "failed", completedAt: "2026-12-28T11:00:00.000Z" };
  const titles = (thread: EnvironmentThreadShell, answered = NONE) =>
    buildCardStack([thread], NONE, answered, NOW).waiting.map((item) => item.summary);

  it("gets a card when its run failed, unless routed to front-thread or closed by the reader", () => {
    const failed = listed(
      "f",
      { status: "failed" },
      { latestRun: failedRun, runtime: { status: "failed", lastError: "Socket closed" } },
    );
    const routed = listed(
      "r",
      { status: "failed", errorRoutedToFront: true },
      { latestRun: failedRun, runtime: { status: "failed", lastError: "Session missing" } },
    );
    const routedLimit = listed(
      "rl",
      { status: "failed", errorRoutedToFront: true },
      {
        latestRun: failedRun,
        runtime: { status: "failed", lastError: "Limit", lastErrorClass: "usage_limit" },
      },
    );

    expect(titles(failed)).toEqual(["Робота зупинилася через помилку"]);
    expect(titles(failed, new Set(["local:f:failed:run"]))).toEqual([]);
    expect(titles(routed)).toEqual([]);
    expect(titles(routedLimit)).toEqual([]);
  });

  it("gets a card at a usage limit, unless T3 goes on by itself", () => {
    const limited = (limitRecovery: object | null) =>
      listed(
        "l",
        { status: "failed", limitRecovery },
        {
          latestRun: failedRun,
          runtime: { status: "failed", lastError: "Limit", lastErrorClass: "usage_limit" },
        },
      );

    expect(titles(limited(null))).toEqual(["Ліміт вичерпано"]);
    expect(titles(limited({ autoResume: true }))).toEqual([]);
  });

  it("gets a card for a sign-in and for what its subagent asks", () => {
    const task = { taskId: "t", kind: "command", needsUserAction: true, description: "Увійди" };
    const signIn = listed("s", {}, { hasPendingUserInput: true, pendingBackgroundTasks: [task] });
    const child = listed("c", {}, { pendingSubagentRequest: "approval" });

    expect(titles(signIn)).toEqual(["Потрібна твоя дія: Увійди"]);
    expect(titles(child)).toEqual(["Субагент просить дозвіл"]);
  });

  it("gets none as a subagent, a settled thread or one that failed long ago", () => {
    const failed = { latestRun: failedRun, runtime: { status: "failed", lastError: null } };
    const lineage = { rootThreadId: "r", parentThreadId: "r", relationshipToParent: "subagent" };

    const child = (source: object) => listed("a", source, { ...failed, lineage });
    const page = {
      id: "p-html",
      kind: "result",
      title: "p",
      createdAt: "2026-12-28T11:00:00.000Z",
    };
    expect(titles(child({ waitingCards: [page] }))).toEqual([]);
    // Once the reader writes there, it is a conversation like any other.
    const wrote = { latestUserAuthoredMessageAt: DateTime.makeUnsafe("2026-12-28T10:00:00.000Z") };
    expect(titles(child(wrote))).toEqual(["Робота зупинилася через помилку"]);
    expect(titles(listed("b", { settledOverride: "settled" }, failed))).toEqual([]);
    expect(
      titles(
        listed(
          "d",
          {},
          { ...failed, latestRun: { ...failedRun, completedAt: "2026-12-01T11:00:00.000Z" } },
        ),
      ),
    ).toEqual([]);
  });

  describe("a plain answer to the reader", () => {
    const at = (time: string) => DateTime.makeUnsafe(`2026-12-28T${time}.000Z`);
    const answered = (source: object = {}, rest: object = {}) =>
      buildCardStack(
        [
          listed(
            "q",
            {
              latestUserAuthoredMessageAt: at("10:50:00"),
              latestRunRequestedAt: at("10:50:01"),
              latestVisibleMessage: { text: "Так, працює." },
              ...source,
            },
            rest,
          ),
        ],
        NONE,
        NONE,
        NOW,
      );

    it("is listed apart, and is no card", () => {
      expect(answered().answers.map(({ text }) => text)).toEqual(["Так, працює."]);
      expect(answered().waiting).toEqual([]);
    });

    it("is not listed once read, for another agent's message, or after a card or a promise", () => {
      const later = { lastVisitedAt: "2026-12-28T11:30:00.000Z" };
      const promise = {
        text: "CI",
        createdAt: "2026-12-28T11:59:00Z",
        dueAt: "2026-12-28T13:00:00Z",
      };

      expect(answered({}, later).answers).toEqual([]);
      expect(answered({ latestRunRequestedAt: at("10:58:00") }).answers).toEqual([]);
      expect(answered({ latestVisibleMessage: { text: "↑" } }).answers).toEqual([]);
      expect(answered({ promise }).answers).toEqual([]);
    });
  });
});

describe("a card the reader is on while it leaves the stack", () => {
  const stackOf = (id: string, title: string, kind = "decision") =>
    buildCardStack(
      [
        ...threads,
        shell("t", {
          waitingCards: [
            { id: `${id}-html`, name: "plan", kind, title, createdAt: "2026-12-28T11:50:00.000Z" },
          ],
        }),
      ],
      NONE,
      NONE,
      NOW,
    );
  const held = stackOf("v1", "Which way?").waiting.find((item) => item.name === "plan")!;

  it("stays next to its thread's cards, once", () => {
    const later = stackOf("v2", "Which way?");
    const { waiting } = withHeldCard(later, held);
    expect(waiting.map((item) => item.key)).toEqual([
      "local:ask:ask-html",
      "local:t:v1-html",
      "local:t:v2-html",
      ...later.waiting.slice(2).map((item) => item.key),
    ]);
    expect(withHeldCard(later, later.waiting[1]!)).toBe(later);
  });

  it("shares its answer with a newer version only when that asks the same", () => {
    const newer = (title: string, kind?: string) =>
      newerVersionOf(held, stackOf("v2", title, kind).waiting)?.asksTheSame;
    expect(newer("Which way?")).toBe(true);
    expect(newer("Delete it?")).toBe(false);
    expect(newer("Which way?", "result")).toBe(false);
    expect(newerVersionOf(held, buildCardStack(threads, NONE, NONE, NOW).waiting)).toBeNull();
  });
});

describe("a result card only closes when explicitly marked done", () => {
  const card = (id: string, kind: string) => ({
    id: `${id}-html`,
    kind,
    title: id,
    createdAt: `2026-12-28T10:0${id.length}:00.000Z`,
  });
  const thread = shell("t", {
    waitingCards: [card("a", "result"), card("bb", "alert"), card("ccc", "decision")],
  });
  const key = (id: string) => `local:t:${id}-html`;

  it("stays in waiting until explicitly dismissed or answered", () => {
    const stack = buildCardStack([thread], NONE, NONE, NOW);
    expect(stack.waiting.map((item) => item.summary)).toEqual(["ccc", "bb", "a"]);

    const afterDone = buildCardStack([thread], NONE, new Set([key("a")]), NOW);
    expect(afterDone.waiting.map((item) => item.summary)).toEqual(["ccc", "bb"]);
  });

  it("reports only explicitly dismissed cards to the server", () => {
    expect(findUnreportedCards([thread], NONE, NONE)).toEqual([]);
    expect(findUnreportedCards([thread], NONE, new Set([key("a"), key("bb")]))).toEqual([
      {
        environmentId: "local",
        threadId: "t",
        visitedAt: "2026-12-28T10:02:00.000Z",
        cardIds: ["a-html", "bb-html"],
      },
    ]);
  });

  it("can be listed in closed cards (including linked environments) and reopened back into waiting", () => {
    const record = {
      key: key("a"),
      cardId: "a-html",
      environmentId: thread.environmentId,
      threadId: thread.id,
      label: thread.title,
      summary: "a",
      kind: "result" as const,
      createdAt: "2026-12-28T10:01:00.000Z",
      closedAt: "2026-12-28T11:00:00.000Z",
      reason: "dismissed" as const,
    };
    const remoteThread = shell("remote-t", { waitingCards: [] }, { environmentId: "cosmobox" });
    const remoteRecord = {
      key: "cosmobox:remote-t:gate-html",
      cardId: "gate-html",
      environmentId: remoteThread.environmentId,
      threadId: remoteThread.id,
      label: remoteThread.title,
      summary: "Deploy to prod?",
      kind: "decision" as const,
      name: "link-approval--a1b2c3",
      createdAt: "2026-12-28T10:30:00.000Z",
      closedAt: "2026-12-28T11:05:00.000Z",
      reason: "answered" as const,
      answerText: "✓ Так\nКоментар: після CI",
      signature: "— зі сторінки link-approval--a1b2c3",
    };
    const closedThread = shell("t", { waitingCards: [card("ccc", "decision")] });
    const stack = buildCardStack([closedThread, remoteThread], NONE, NONE, NOW);
    const activeKeys = new Set(stack.waiting.map((item) => item.key));

    const closed = buildClosedStackItems(
      [record, remoteRecord],
      [],
      [closedThread, remoteThread],
      activeKeys,
    );
    expect(
      closed.map((entry) => [entry.item.environmentId, entry.item.summary, entry.reason]),
    ).toEqual([
      ["cosmobox", "Deploy to prod?", "answered"],
      ["local", "a", "dismissed"],
    ]);

    const reopened = withReopenedCards(stack, [record], [closedThread], NONE, NONE);
    expect(reopened.waiting.map((item) => item.summary)).toEqual(["ccc", "a"]);
  });
});

describe("closed card decision revision (PolicyGate contract)", () => {
  it("extracts exact signature including --<code> and formats superseding message with single verbatim footer", () => {
    const sig = extractCardSignature("✓ Так\nКоментар: ок\n\n— зі сторінки link-approval--ab12cd");
    expect(sig).toEqual({
      signature: "— зі сторінки link-approval--ab12cd",
      name: "link-approval--ab12cd",
      body: "✓ Так\nКоментар: ок",
    });

    const msg = formatRevisedDecisionMessage({
      cardTitle: "Дозвіл на запуск",
      cardName: "link-approval--ab12cd",
      previousReason: "answered",
      previousAnswer: "✓ Так\nКоментар: ок\n\n— зі сторінки link-approval--ab12cd",
      newAnswerText: "✓ Ні\nКоментар: скасуй\n\n— зі сторінки link-approval--ab12cd",
    });

    expect(msg).toContain(
      "Зміна рішення щодо закритої картки «Дозвіл на запуск» (link-approval--ab12cd)",
    );
    expect(msg).toContain("Нове рішення:\n✓ Ні\nКоментар: скасуй");
    expect(msg).toContain("Попереднє рішення:\n✓ Так\nКоментар: ок");
    expect(msg).toContain("що вже виконано");
    expect(msg.endsWith("\n\n— зі сторінки link-approval--ab12cd")).toBe(true);
    // Exactly one footer signature line so PolicyGate/answeredPageNames matches cleanly.
    expect(msg.match(/^[ \t]*— зі сторінки \S+[ \t]*$/gm)).toEqual([
      "— зі сторінки link-approval--ab12cd",
    ]);
  });

  it("extracts answered and dismissed cards from a loaded thread timeline", () => {
    const row = (item: object) => ({ item }) as unknown as ThreadStructureVisibleTurnItem;
    const t = shell("t", {}, { environmentId: "cosmobox" });
    const rows = [
      row({
        type: "dynamic_tool",
        status: "completed",
        toolName: "mcp__t3-code__html_render",
        updatedAt: DateTime.makeUnsafe("2026-12-28T10:00:00.000Z"),
        output: JSON.stringify({
          htmlRender: {
            attachmentId: "q-html",
            title: "Approve?",
            height: 200,
            card: { name: "gate--1122", asks: "decision" },
          },
        }),
      }),
      row({
        type: "user_message",
        createdBy: "user",
        updatedAt: DateTime.makeUnsafe("2026-12-28T10:05:00.000Z"),
        text: "✓ Так\n\n— зі сторінки gate--1122",
      }),
      row({
        type: "dynamic_tool",
        status: "completed",
        toolName: "mcp__t3-code__html_render",
        updatedAt: DateTime.makeUnsafe("2026-12-28T10:10:00.000Z"),
        output: JSON.stringify({
          htmlRender: { attachmentId: "r-html", title: "Done report", height: 200 },
        }),
      }),
    ];

    const records = selectClosedThreadCards(rows, t, ["r-html"]);
    expect(records).toMatchObject([
      { cardId: "r-html", environmentId: "cosmobox", reason: "dismissed", summary: "Done report" },
      {
        cardId: "q-html",
        environmentId: "cosmobox",
        reason: "answered",
        name: "gate--1122",
        answerText: "✓ Так",
        signature: "— зі сторінки gate--1122",
      },
    ]);
  });
});

describe("cardJumpIndex", () => {
  it("matches Mod+1..9 for the platform and ignores other modifiers", () => {
    const key = (over: Partial<KeyboardEvent>) =>
      ({
        code: "Digit2",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        ...over,
      }) as KeyboardEvent;

    expect(cardJumpIndex(key({ metaKey: true }), true)).toBe(1);
    expect(cardJumpIndex(key({ ctrlKey: true }), true)).toBeNull();
    expect(cardJumpIndex(key({ ctrlKey: true }), false)).toBe(1);
    expect(cardJumpIndex(key({ metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(cardJumpIndex(key({ metaKey: true, code: "Digit0" }), true)).toBeNull();
  });
});

describe("verifiedClosedCardsForThread", () => {
  it("verifies only exact server-confirmed (cardId, name) pairs and rejects unverified reserved names", () => {
    appAtomRegistry.set(recentClosedRecordsAtom, []);
    using _cleanup = { [Symbol.dispose]: () => appAtomRegistry.set(recentClosedRecordsAtom, []) };

    const t = shell("gate-thread", {
      waitingCards: [
        {
          id: "real-gate-html",
          name: "gate--1122",
          kind: "decision",
          title: "Real gate",
          createdAt: "2026-12-28T10:00:00.000Z",
        },
      ],
    });
    const fakeItem: StackItem = {
      key: "local:gate-thread:fake-html",
      cardId: "fake-html",
      environmentId: t.environmentId,
      threadId: t.id,
      label: "Gate",
      summary: "Forged",
      kind: "decision",
      name: "gate--1122",
      createdAt: "2026-12-28T10:00:00.000Z",
      thread: t,
    };
    recordClosedCard(fakeItem, {
      reason: "answered",
      answerText: "✓ Так\n\n— зі сторінки gate--1122",
    });

    const verifiedAfterFake = verifiedClosedCardsForThread({
      environmentId: t.environmentId,
      threadId: t.id,
    });
    expect(verifiedAfterFake).toEqual([]);
    expect(
      signsForOtherCard(
        "✓ Так\n\n— зі сторінки gate--1122",
        { attachmentId: "fake-html", cardName: "gate--1122" },
        { waiting: [], shown: [], closed: verifiedAfterFake },
      ),
    ).toBe(true);

    const realItem = buildCardStack([t], new Set(), new Set(), NOW).waiting[0]!;
    recordClosedCard(realItem, {
      reason: "answered",
      answerText: "✓ Так\n\n— зі сторінки gate--1122",
    });
    const verifiedAfterReal = verifiedClosedCardsForThread({
      environmentId: t.environmentId,
      threadId: t.id,
    });
    expect(verifiedAfterReal).toEqual([{ id: "real-gate-html", name: "gate--1122" }]);
    expect(
      signsForOtherCard(
        "✓ Ні\n\n— зі сторінки gate--1122",
        { attachmentId: "real-gate-html", cardName: "gate--1122" },
        { waiting: [], shown: [], closed: verifiedAfterReal },
      ),
    ).toBe(false);
    expect(
      signsForOtherCard(
        "✓ Ні\n\n— зі сторінки link-approval--a1b2c3",
        { attachmentId: "real-gate-html", cardName: "gate--1122" },
        { waiting: [], shown: [], closed: verifiedAfterReal },
      ),
    ).toBe(true);
  });
});

describe("collapsible stack groups", () => {
  it("groups multi-card threads, hides only collapsed multi-card groups, and scopes expand-all per tab", () => {
    appAtomRegistry.set(collapsedStackGroupsAtom, new Set());
    using _cleanup = {
      [Symbol.dispose]: () => appAtomRegistry.set(collapsedStackGroupsAtom, new Set()),
    };

    const mal = shell("mal", {
      waitingCards: [
        { id: "m1-html", kind: "blocker", title: "MAL 1", createdAt: "2026-12-28T09:00:00.000Z" },
        { id: "m2-html", kind: "decision", title: "MAL 2", createdAt: "2026-12-28T09:01:00.000Z" },
      ],
    });
    const solo = shell("solo", {
      waitingCards: [
        { id: "s1-html", kind: "decision", title: "Solo 1", createdAt: "2026-12-28T09:02:00.000Z" },
      ],
    });
    const { waiting } = buildCardStack([mal, solo], NONE, NONE, NOW);
    const groups = groupStackItems(waiting, stackGroupKey);
    expect(groups.map((g) => [g.groupKey, g.items.length])).toEqual([
      ["3:local:mal", 2],
      ["3:local:solo", 1],
    ]);

    const malWaitingId = collapsedGroupId("waiting", "3:local:mal");
    const soloWaitingId = collapsedGroupId("waiting", "3:local:solo");
    const malClosedId = collapsedGroupId("closed", "3:local:mal");

    toggleCollapsedStackGroup(malWaitingId);
    toggleCollapsedStackGroup(soloWaitingId);
    toggleCollapsedStackGroup(malClosedId);

    const collapsed = appAtomRegistry.get(collapsedStackGroupsAtom);
    expect(isStackGroupCollapsed("waiting", groups[0]!, collapsed)).toBe(true);
    // Single-card threads have no collapsible header and stay visible even if previously collapsed.
    expect(isStackGroupCollapsed("waiting", groups[1]!, collapsed)).toBe(false);
    expect(visibleGroupItems(groups, "waiting", collapsed).map((i) => i.summary)).toEqual([
      "Solo 1",
    ]);

    expandCollapsedStackScope("waiting");
    expect(appAtomRegistry.get(collapsedStackGroupsAtom).has(malWaitingId)).toBe(false);
    expect(appAtomRegistry.get(collapsedStackGroupsAtom).has(malClosedId)).toBe(true);

    expandCollapsedStackGroup(malClosedId);
    expect(appAtomRegistry.get(collapsedStackGroupsAtom).has(malClosedId)).toBe(false);
  });
});

describe("remote card close synchronization", () => {
  it("holds the front card only when the reader has unsent local input on this device", () => {
    const t = shell("opt", {
      waitingCards: [
        {
          id: "share-html",
          name: "share-target",
          kind: "decision",
          title: "Додати Web Share Target?",
          createdAt: "2026-12-28T11:50:00.000Z",
        },
      ],
    });
    const item = buildCardStack([t], NONE, NONE, NOW).waiting[0]!;

    expect(
      shouldHoldFrontCard({
        front: item,
        shownKey: item.key,
        answeredKeys: NONE,
        doneKeys: NONE,
        hasLocalInput: false,
      }),
    ).toBe(false);
    expect(
      shouldHoldFrontCard({
        front: item,
        shownKey: item.key,
        answeredKeys: NONE,
        doneKeys: NONE,
        hasLocalInput: true,
      }),
    ).toBe(true);
    expect(
      shouldHoldFrontCard({
        front: item,
        shownKey: item.key,
        answeredKeys: new Set([item.key]),
        doneKeys: NONE,
        hasLocalInput: true,
      }),
    ).toBe(false);
  });

  it("detects cards answered or dismissed on another device and ignores snoozed, replaced, local, or offline cards", () => {
    const answeredBefore = shell("ans", {
      latestUserAuthoredMessageAt: "2026-12-28T11:00:00.000Z",
      waitingCards: [
        {
          id: "ans-html",
          name: "ans-card",
          kind: "decision",
          title: "Answered on phone",
          createdAt: "2026-12-28T11:50:00.000Z",
        },
      ],
    });
    const dismissedBefore = shell("dis", {
      latestUserAuthoredMessageAt: "2026-12-28T11:00:00.000Z",
      waitingCards: [
        {
          id: "dis-html",
          name: "dis-card",
          kind: "result",
          title: "Dismissed on phone",
          createdAt: "2026-12-28T11:51:00.000Z",
        },
      ],
    });
    const snoozedBefore = shell("snz", {
      waitingCards: [
        {
          id: "snz-html",
          name: "snz-card",
          kind: "decision",
          title: "Snoozed elsewhere",
          createdAt: "2026-12-28T11:52:00.000Z",
        },
      ],
    });
    const replacedBefore = shell("rep", {
      waitingCards: [
        {
          id: "rep-v1-html",
          name: "plan",
          kind: "decision",
          title: "Old plan",
          createdAt: "2026-12-28T11:53:00.000Z",
        },
      ],
    });
    const offlineBefore = shell("off", {
      waitingCards: [
        {
          id: "off-html",
          name: "off-card",
          kind: "decision",
          title: "Disconnected env",
          createdAt: "2026-12-28T11:54:00.000Z",
        },
      ],
    });

    const initial = buildCardStack(
      [answeredBefore, dismissedBefore, snoozedBefore, replacedBefore, offlineBefore],
      NONE,
      NONE,
      NOW,
    );
    const previousItems = new Map(initial.waiting.map((item) => [item.key, item] as const));

    const answeredAfter = shell("ans", {
      latestUserAuthoredMessageAt: "2026-12-28T11:59:00.000Z",
      waitingCards: [],
    });
    const dismissedAfter = shell("dis", {
      latestUserAuthoredMessageAt: "2026-12-28T11:00:00.000Z",
      waitingCards: [],
    });
    const snoozedAfter = shell("snz", {
      snoozedUntil: "9999-12-31T23:59:59.000Z",
      waitingCards: snoozedBefore.source.waitingCards,
    });
    const replacedAfter = shell("rep", {
      waitingCards: [
        {
          id: "rep-v2-html",
          name: "plan",
          kind: "decision",
          title: "New plan",
          createdAt: "2026-12-28T11:58:00.000Z",
        },
      ],
    });

    const nextThreads = [answeredAfter, dismissedAfter, snoozedAfter, replacedAfter];
    const nextStack = buildCardStack(nextThreads, NONE, NONE, NOW);
    const closed = findRemotelyClosedCards({
      previousItems,
      currentItems: [...nextStack.waiting, ...nextStack.aside],
      threads: nextThreads,
      answeredKeys: NONE,
      doneKeys: NONE,
      recordedKeys: NONE,
      nowIso: "2026-12-28T12:00:00.000Z",
    });

    expect(
      closed.map((entry) => ({
        cardId: entry.item.cardId,
        reason: entry.reason,
        closedAt: entry.closedAt,
      })),
    ).toEqual([
      { cardId: "ans-html", reason: "answered", closedAt: "2026-12-28T11:59:00.000Z" },
      { cardId: "dis-html", reason: "dismissed", closedAt: "2026-12-28T12:00:00.000Z" },
    ]);
  });

  it("prefers closed records with an answer preview over synthetic remote-closed records", () => {
    const t = shell("merge", { waitingCards: [] });
    const key = "local:merge:m-html";
    const items = buildClosedStackItems(
      [
        {
          key,
          cardId: "m-html",
          environmentId: t.environmentId,
          threadId: t.id,
          label: "merge",
          summary: "Question",
          kind: "decision",
          createdAt: "2026-12-28T11:50:00.000Z",
          closedAt: "2026-12-28T12:00:05.000Z",
          reason: "answered",
        },
        {
          key,
          cardId: "m-html",
          environmentId: t.environmentId,
          threadId: t.id,
          label: "merge",
          summary: "Question",
          kind: "decision",
          createdAt: "2026-12-28T11:50:00.000Z",
          closedAt: "2026-12-28T12:00:00.000Z",
          reason: "answered",
          answerText: "✓ Додати в T3 Answer",
          signature: "— зі сторінки share-target",
        },
      ],
      [],
      [t],
      NONE,
    );

    expect(items).toHaveLength(1);
    expect(items[0]?.answerText).toBe("✓ Додати в T3 Answer");
  });

  it("prunes local done/dispatched keys once the server drops the page card so reopened cards reappear", () => {
    const doneKey = "local:sync:done-html";
    const answeredKey = "local:sync:ans-html";
    const inFlightKey = "local:sync:flight-html";
    const plainKey = "local:sync:failed:run-1";
    appAtomRegistry.set(doneCardKeysAtom, new Set());
    appAtomRegistry.set(dispatchedDecisionKeysAtom, new Set());
    using _cleanup = {
      [Symbol.dispose]: () => {
        appAtomRegistry.set(doneCardKeysAtom, new Set());
        appAtomRegistry.set(dispatchedDecisionKeysAtom, new Set());
      },
    };

    markCardDone(doneKey);
    markCardDone(plainKey);
    markDecisionDispatched(answeredKey);
    markDecisionDispatched(inFlightKey);

    const serverConfirmedGone = shell("sync", { waitingCards: [] });
    pruneConfirmedLocalKeys([serverConfirmedGone], new Set([inFlightKey]));

    // Confirmed page cards are pruned; unconfirmed in-flight answers and non-page alerts stay.
    expect(appAtomRegistry.get(doneCardKeysAtom).has(doneKey)).toBe(false);
    expect(appAtomRegistry.get(doneCardKeysAtom).has(plainKey)).toBe(true);
    expect(appAtomRegistry.get(dispatchedDecisionKeysAtom).has(answeredKey)).toBe(false);
    expect(appAtomRegistry.get(dispatchedDecisionKeysAtom).has(inFlightKey)).toBe(true);

    // If another device later reopens done-html on the server, buildCardStack surfaces it again.
    const reopened = shell("sync", {
      waitingCards: [
        {
          id: "done-html",
          name: "done-card",
          kind: "decision",
          title: "Reopened card",
          createdAt: "2026-12-28T11:50:00.000Z",
        },
      ],
    });
    const stack = buildCardStack(
      [reopened],
      NONE,
      new Set([
        ...appAtomRegistry.get(doneCardKeysAtom),
        ...appAtomRegistry.get(dispatchedDecisionKeysAtom),
      ]),
      NOW,
    );
    expect(stack.waiting.map((item) => item.key)).toEqual([doneKey]);
  });

  it("shows authoritative closed count past 80 and updates immediately on optimistic close/reopen", () => {
    const t = shell("counter", {
      waitingCards: [
        {
          id: "open-html",
          name: "open-card",
          kind: "result",
          title: "Open card",
          createdAt: "2026-12-28T11:55:00.000Z",
        },
      ],
    });
    const openKey = cardKey(t.environmentId, t.id, "open-html");
    const cappedRecords = Array.from({ length: 80 }, (_, index) => ({
      key: cardKey(t.environmentId, t.id, `closed-${index}-html`),
      cardId: `closed-${index}-html`,
      environmentId: t.environmentId,
      threadId: t.id,
      label: "counter",
      summary: `Closed ${index}`,
      kind: "result" as const,
      createdAt: "2026-12-28T10:00:00.000Z",
      closedAt: `2026-12-28T11:${String(Math.floor(index / 2)).padStart(2, "0")}:${String((index % 2) * 30).padStart(2, "0")}.000Z`,
      reason: "dismissed" as const,
    }));
    const closedItems = buildClosedStackItems(cappedRecords, [], [t], new Set([openKey]));
    expect(closedItems).toHaveLength(80);

    // Server reports 125 closed cards (>80 capped list): counter shows 125.
    expect(
      computeClosedCardsCount({
        serverClosedCardCount: 125,
        closedItems,
        threads: [t],
        answeredKeys: NONE,
        doneKeys: NONE,
        reopenedRecords: [],
        activeKeys: new Set([openKey]),
        sessionClosedPlain: [],
        localOverflowCount: 0,
      }),
    ).toBe(125);

    // Optimistic close of open-html increments immediately to 126 before server responds.
    expect(
      computeClosedCardsCount({
        serverClosedCardCount: 125,
        closedItems,
        threads: [t],
        answeredKeys: NONE,
        doneKeys: new Set([openKey]),
        reopenedRecords: [],
        activeKeys: NONE,
        sessionClosedPlain: [],
        localOverflowCount: 0,
      }),
    ).toBe(126);

    // Once server confirms removal from waitingCards and bumps closedCardCount to 126, no double count.
    const confirmedThread = shell("counter", { waitingCards: [] });
    expect(
      computeClosedCardsCount({
        serverClosedCardCount: 126,
        closedItems,
        threads: [confirmedThread],
        answeredKeys: NONE,
        doneKeys: new Set([openKey]),
        reopenedRecords: [],
        activeKeys: NONE,
        sessionClosedPlain: [],
        localOverflowCount: 0,
      }),
    ).toBe(126);

    // Reopening a card decrements immediately to 125 before server responds.
    expect(
      computeClosedCardsCount({
        serverClosedCardCount: 126,
        closedItems: closedItems.slice(1),
        threads: [confirmedThread],
        answeredKeys: NONE,
        doneKeys: NONE,
        reopenedRecords: [cappedRecords[0]!],
        activeKeys: new Set([cappedRecords[0]!.key]),
        sessionClosedPlain: [],
        localOverflowCount: 0,
      }),
    ).toBe(125);

    // Fallback without server count tracks evicted records past 80 instead of capping at 80.
    appAtomRegistry.set(recentClosedRecordsAtom, cappedRecords);
    appAtomRegistry.set(closedOverflowCountAtom, 0);
    using _cleanup = {
      [Symbol.dispose]: () => {
        appAtomRegistry.set(recentClosedRecordsAtom, []);
        appAtomRegistry.set(closedOverflowCountAtom, 0);
      },
    };
    const nextItem = buildCardStack([t], NONE, NONE, NOW).waiting[0]!;
    recordClosedCard(nextItem, { reason: "dismissed" });
    expect(appAtomRegistry.get(recentClosedRecordsAtom)).toHaveLength(80);
    expect(appAtomRegistry.get(closedOverflowCountAtom)).toBe(1);
    const afterEvictItems = buildClosedStackItems(
      appAtomRegistry.get(recentClosedRecordsAtom),
      [],
      [t],
      NONE,
    );
    expect(
      computeClosedCardsCount({
        serverClosedCardCount: null,
        closedItems: afterEvictItems,
        threads: [t],
        answeredKeys: NONE,
        doneKeys: NONE,
        reopenedRecords: [],
        activeKeys: NONE,
        sessionClosedPlain: [],
        localOverflowCount: appAtomRegistry.get(closedOverflowCountAtom),
      }),
    ).toBe(81);
  });

  it("produces 0 cards and 0 plain answers for a quiet t3_finish_turn(to: none) run, and only 1 real card for to: user", () => {
    const finishedNone = shell(
      "coop-mr-654",
      {
        status: "completed",
        latestRunQuiet: true,
        latestRunRequestedAt: DateTime.makeUnsafe("2026-12-28T11:40:00.000Z"),
        latestUserAuthoredMessageAt: DateTime.makeUnsafe("2026-12-28T11:40:00.000Z"),
        waitingCards: [],
        latestVisibleMessage: {
          id: "m-654",
          role: "assistant",
          text: "Я запустив окремого воркера на SEO-фікси.",
          updatedAt: DateTime.makeUnsafe("2026-12-28T11:42:00.000Z"),
        },
      },
      {
        latestRun: {
          runId: "run-654",
          status: "completed",
          completedAt: "2026-12-28T11:42:00.000Z",
        },
        lastVisitedAt: "2026-12-28T11:00:00.000Z",
      },
    );
    const finishedUser = shell(
      "coop-mr-user",
      {
        status: "completed",
        latestRunQuiet: false,
        latestRunStartedAt: DateTime.makeUnsafe("2026-12-28T11:45:00.000Z"),
        waitingCards: [
          {
            id: "real-card-html",
            kind: "result",
            title: "Готово",
            createdAt: "2026-12-28T11:46:00.000Z",
          },
        ],
        latestVisibleMessage: {
          id: "m-user",
          role: "assistant",
          text: "Trailing summary after card",
          updatedAt: DateTime.makeUnsafe("2026-12-28T11:46:05.000Z"),
        },
      },
      {
        hasActionableProposedPlan: true,
        latestRun: {
          runId: "run-user",
          status: "completed",
          completedAt: "2026-12-28T11:46:05.000Z",
        },
      },
    );

    const stack = buildCardStack([finishedNone, finishedUser], NONE, NONE, NOW);
    expect(stack.waiting.map((item) => item.key)).toEqual(["local:coop-mr-user:real-card-html"]);
    expect(stack.aside).toEqual([]);
    expect(stack.answers).toEqual([]);
  });
});
