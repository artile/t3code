// oxlint-disable effecttsgo/global-timers -- the desk's Promise side of T3's Effect client
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as DateTime from "effect/DateTime";

import type {
  Bridge,
  BridgeConfig,
  ChatState,
  DeskEvent,
  DeskSlashCatalog,
  DeskState,
} from "../shared/protocol.ts";
import { makeActions } from "./actions.ts";
import {
  type CardRequest,
  deskCard,
  deskWork,
  hasRequest,
  listMachines,
  pruneConfirmedKeys,
  putShells,
  readSnoozedItems,
  readStack,
  watchStack,
} from "./cards.ts";
import { makeChat } from "./chat.ts";
import { type Host, makeReach } from "./host.ts";
import { makeMachine, type MachineProblem, request, requestGuarded } from "./machine.ts";
import { makePageCache } from "./pages.ts";
import { makeProjectIconCache } from "./projectIcons.ts";
import { findThreads } from "./remote.ts";
import { makeBridgeRuntime } from "./runtime.ts";
import {
  buildDeskSlashCatalog,
  hasCompleteWorkspaceSnapshot,
  mergeRefreshedProviders,
  resolveThreadCwd,
  resolveThreadProvider,
} from "./skills.ts";
import { type EntryNames, followThread } from "./thread.ts";

/** At most five updates a second. */
const PUBLISH_MS = 200;
/** A socket that is back within this time was never news. */
const LOST_GRACE_MS = 3_000;
const FIRST_STATE_MS = 6_000;
const ASK_AGAIN_MS = 5_000;
const SKILLS_REFRESH_COOLDOWN_MS = 10_000;
const SKILLS_REFRESH_MAX_ATTEMPTS = 3;
const REMOTE_ANSWER_MS = 5_000;
const OPTIONAL_REMOTE_ANSWER_MS = 600;

const PROBLEM: Readonly<Record<MachineProblem, string>> = {
  connecting: "З'єднуюся з машиною.",
  unreachable: "Немає зв'язку з машиною. Пробую знову.",
  refused: "T3 на машині не приймає ключ доступу. Потрібен новий ключ.",
  version: "Версія T3 на машині не підходить цій сторінці.",
};

export async function startBridge(config: BridgeConfig): Promise<Bridge> {
  const runtime = makeBridgeRuntime();
  const reach = makeReach(runtime);
  const hosts = new Map<string, Host>();
  const optimusHost = () => hosts.get(config.optimus.environmentId);
  const optimusId = ThreadId.make(config.optimus.threadId);

  const requests = new Map<string, CardRequest>();
  const titles = new Map<string, string>();
  const names: EntryNames = {
    titleOf: (threadId) => {
      for (const { shells } of hosts.values()) {
        const shell = shells?.threads.find(({ id }) => id === threadId);
        if (shell !== undefined) return shell.title;
      }
      return titles.get(threadId);
    },
    cardKeyOf: (pageId) => {
      const { waiting, aside } = readStack();
      return (
        [...waiting, ...aside].find(
          ({ cardId, threadId, environmentId }) =>
            environmentId === config.optimus.environmentId &&
            cardId === pageId &&
            threadId === optimusId,
        )?.key ?? null
      );
    },
  };
  const readTitles = async (host: Host, threadIds: readonly ThreadId[]) => {
    const found = await reach.run(
      host,
      request(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, { threadIds }),
    );
    // A deleted thread has no title and never gets one.
    for (const id of threadIds) titles.set(id, found[id] ?? "Інший тред");
  };
  const chat = makeChat({ hosts, reach, optimus: config.optimus, names, readTitles });
  const loadPage = makePageCache(reach);
  const projectIcons = makeProjectIconCache(reach, () => schedule());

  function buildState(): DeskState {
    const nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe());
    const { waiting, aside, working, later } = readStack();
    const snoozed = readSnoozedItems(nowMs);
    const labelOf = (id: string) => hosts.get(id)?.machine.label ?? "";
    const iconOf = (environmentId: string, projectId: string | undefined, fallbackLabel: string) =>
      projectIcons.resolve(hosts.get(environmentId), projectId, fallbackLabel);
    let closedCardTotal = 0;
    let hasClosedCardCount = false;
    for (const host of hosts.values()) {
      const count = host.shells?.closedCardCount;
      if (count !== undefined) {
        closedCardTotal += count;
        hasClosedCardCount = true;
      }
    }
    return {
      environments: [...hosts.values()]
        .filter(
          ({ optional, problem }) =>
            !optional || problem === null || problem === "refused" || problem === "version",
        )
        .map(({ machine, problem }) => ({
          id: machine.environmentId,
          label: machine.label,
          online: problem === null,
          problem: problem === null ? null : PROBLEM[problem],
        })),
      cards: [...waiting, ...aside, ...snoozed].map((item) =>
        deskCard(
          item,
          labelOf(item.environmentId),
          requests.get(item.key),
          nowMs,
          iconOf(item.environmentId, item.thread.projectId, item.label),
        ),
      ),
      work: [
        ...working.map((row) =>
          deskWork(
            row,
            row.running ? "running" : "waiting",
            labelOf(row.environmentId),
            iconOf(row.environmentId, row.projectId, row.label),
          ),
        ),
        ...later.map((row) =>
          deskWork(
            row,
            "later",
            labelOf(row.environmentId),
            iconOf(row.environmentId, row.projectId, row.label),
          ),
        ),
      ],
      ...(hasClosedCardCount ? { closedCardCount: closedCardTotal } : {}),
    };
  }

  let skillsRefreshing = false;
  const skillsRefreshAttempts = new Map<string, number>();
  const currentOptimusThread = () =>
    optimusHost()?.shells?.threads.find(({ id }) => id === optimusId) ?? chat.thread();

  function buildSkills(): DeskSlashCatalog {
    const host = optimusHost();
    return buildDeskSlashCatalog(
      host?.config ?? null,
      currentOptimusThread(),
      host?.shells?.projects,
      {
        loading: skillsRefreshing,
      },
    );
  }

  const listeners = new Set<(event: DeskEvent) => void>();
  const makeFeed = <A extends DeskState | ChatState | DeskSlashCatalog>(
    read: () => A,
    eventOf: (value: A) => DeskEvent,
  ) => {
    let value = read();
    let text = JSON.stringify(value);
    return {
      value: () => value,
      publish: () => {
        const next = read();
        const nextText = JSON.stringify(next);
        if (nextText === text) return;
        value = next;
        text = nextText;
        for (const listener of listeners) listener(eventOf(value));
      },
    };
  };
  const stateFeed = makeFeed(buildState, (state) => ({ type: "state", state }));
  const chatFeed = makeFeed(chat.current, (state) => ({ type: "chat", chat: state }));
  const skillsFeed = makeFeed(buildSkills, (skills) => ({ type: "skills", skills }));

  const changed = new Set<Host>();
  const refresh = () => {
    for (const host of changed)
      putShells(host.machine, host.shells, host.problem === null, {
        clearWhenOffline: host.optional === true,
      });
    if (changed.size > 0) pruneConfirmedKeys();
    changed.clear();
  };
  const recentPages = new Set<string>();
  const recentThreads = new Map<
    string,
    Pick<
      NonNullable<Host["shells"]>["threads"][number],
      "modelSelection" | "runtimeMode" | "interactionMode"
    >
  >();
  const rememberStack = () => {
    const { waiting, aside } = readStack();
    for (const item of [...waiting, ...aside, ...readSnoozedItems()]) {
      actions.rememberPage(item);
      if (item.cardId !== null) {
        recentPages.add(`${item.environmentId}:${item.cardId}`);
        while (recentPages.size > 60) {
          const oldest = recentPages.values().next().value;
          if (oldest !== undefined) recentPages.delete(oldest);
        }
      }
      const tkey = `${item.environmentId}:${item.threadId}`;
      recentThreads.set(tkey, {
        modelSelection: item.thread.modelSelection,
        runtimeMode: item.thread.runtimeMode,
        interactionMode: item.thread.interactionMode,
      });
      while (recentThreads.size > 60) {
        const oldest = recentThreads.keys().next().value;
        if (oldest !== undefined) recentThreads.delete(oldest);
      }
    }
  };
  let publishTimer: NodeJS.Timeout | undefined;
  let publishedAt = 0;
  const publish = () => {
    clearTimeout(publishTimer);
    publishedAt = performance.now();
    refresh();
    rememberStack();
    readMissing();
    stateFeed.publish();
    chatFeed.publish();
    skillsFeed.publish();
    // Its own changes to the stack are in what it just sent.
    publishTimer = undefined;
  };
  const schedule = () => {
    publishTimer ??= setTimeout(publish, Math.max(0, publishedAt + PUBLISH_MS - performance.now()));
  };

  const actions = makeActions({
    hosts,
    reach,
    optimus: config.optimus,
    refresh,
    onChange: schedule,
    optimusThread: currentOptimusThread,
    recentThread: (environmentId, threadId) => recentThreads.get(`${environmentId}:${threadId}`),
  });

  const asked = new Set<string>();
  const ask = (key: string, reading: () => Promise<void>, cooldownMs = ASK_AGAIN_MS) => {
    if (asked.has(key)) return;
    asked.add(key);
    reading()
      .then(schedule, () => undefined)
      .finally(() => setTimeout(() => asked.delete(key), cooldownMs).unref());
  };
  /** What the shells leave out: every question of a request, whole plans, titles of old threads. */
  function readMissing() {
    const { waiting, aside } = readStack();
    const items = [...waiting, ...aside];
    const keys = new Set(items.map(({ key }) => key));
    for (const key of requests.keys()) if (!keys.has(key)) requests.delete(key);
    for (const item of items) {
      const host = hosts.get(item.environmentId);
      if (!hasRequest(item) || requests.has(item.key) || host?.problem !== null) continue;
      ask(item.key, async () => {
        requests.set(item.key, await actions.loadRequest(host, item));
      });
    }
    const host = optimusHost();
    if (host === undefined || host.problem !== null) return;
    const threadIds = chat.unnamedSenders();
    if (threadIds.length > 0) ask(threadIds.join(), () => readTitles(host, threadIds));

    const thread = currentOptimusThread();
    const provider = resolveThreadProvider(host.config, thread);
    const cwd = resolveThreadCwd(thread, host.shells?.projects);
    if (provider !== undefined && cwd !== null && !hasCompleteWorkspaceSnapshot(provider, cwd)) {
      const refreshKey = `skills:${provider.instanceId}:${cwd}`;
      const attempts = skillsRefreshAttempts.get(refreshKey) ?? 0;
      if (attempts < SKILLS_REFRESH_MAX_ATTEMPTS && !asked.has(refreshKey)) {
        skillsRefreshAttempts.set(refreshKey, attempts + 1);
        skillsRefreshing = true;
        ask(
          refreshKey,
          async () => {
            try {
              const refreshed = await reach.run(
                host,
                requestGuarded(WS_METHODS.serverRefreshProviders, {
                  instanceId: provider.instanceId,
                  cwd,
                  workspaceSnapshotsOnDemand: true,
                }),
              );
              if (host.config !== null) {
                host.config = {
                  ...host.config,
                  providers: mergeRefreshedProviders(host.config.providers, refreshed.providers),
                };
              }
            } catch {
              // Cooldown + attempt cap govern retries; clear loading via finally + schedule.
            } finally {
              skillsRefreshing = false;
            }
          },
          SKILLS_REFRESH_COOLDOWN_MS,
        );
      }
    }
  }

  const searchable = (host: Host) => config.includeLocalThreads || host !== optimusHost();
  const notAnswering = (host: Host | undefined) =>
    new Error(`${host?.machine.label ?? "The machine"} does not answer.`);
  /** The voice takes a failure for "the machine does not answer", and a list for the truth. */
  const inTime = <A>(
    host: Host | undefined,
    reading: Promise<A>,
    ms = REMOTE_ANSWER_MS,
  ): Promise<A> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(notAnswering(host)), ms);
    });
    return Promise.race([reading, late]).finally(() => clearTimeout(timer));
  };
  async function answersNow(host: Host) {
    if (host.problem !== null) throw notAnswering(host);
    await inTime(
      host,
      reach.run(host, request(WS_METHODS.serverProbe, {})),
      host.optional ? OPTIONAL_REMOTE_ANSWER_MS : REMOTE_ANSWER_MS,
    );
  }

  const lostTimers = new Map<Host, NodeJS.Timeout>();
  const setProblem = (host: Host, problem: MachineProblem | null) => {
    const change = () => {
      lostTimers.delete(host);
      if (host.problem === problem) return;
      host.problem = problem;
      if (host.optional && problem !== null) {
        host.shells = null;
        const prefix = `${host.machine.environmentId}:`;
        for (const key of recentPages) if (key.startsWith(prefix)) recentPages.delete(key);
        for (const key of recentThreads.keys())
          if (key.startsWith(prefix)) recentThreads.delete(key);
        loadPage.clearEnvironment(host.machine.environmentId);
        projectIcons.clearEnvironment(host.machine.environmentId);
      }
      changed.add(host);
      schedule();
    };
    if (problem !== null && host.problem === null) {
      if (!lostTimers.has(host)) lostTimers.set(host, setTimeout(change, LOST_GRACE_MS));
      return;
    }
    clearTimeout(lostTimers.get(host));
    change();
  };

  for (const environment of config.environments) {
    const machine = await runtime.runPromise(
      makeMachine(environment, {
        onShell: (shells) => {
          host.shells = shells;
          changed.add(host);
          schedule();
        },
        onConfig: (serverConfig) => {
          host.config = serverConfig;
          if (environment.id === config.optimus.environmentId) skillsRefreshAttempts.clear();
          schedule();
        },
        onProblem: (problem) => setProblem(host, problem),
        ...(environment.id === config.optimus.environmentId
          ? {
              beside: (session) =>
                followThread(session, optimusId, (next) => {
                  chat.follow(next);
                  schedule();
                }),
            }
          : {}),
      }),
    );
    const host: Host = {
      machine,
      optional: environment.optional === true,
      shells: null,
      config: null,
      problem: "connecting",
    };
    hosts.set(environment.id, host);
  }
  listMachines([...hosts.values()].map(({ machine }) => machine));
  // Promises fall due and snoozes end with time alone.
  const unwatch = watchStack(schedule);
  for (const { machine } of hosts.values()) runtime.runFork(machine.run);

  const deadline = performance.now() + FIRST_STATE_MS;
  const isReady = () =>
    chat.isLoaded() &&
    [...hosts.values()].every(({ optional, problem }) => optional || problem === null);
  while (!isReady() && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50));
  publish();

  return {
    state: stateFeed.value,
    chat: chatFeed.value,
    skills: skillsFeed.value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    chatBefore: chat.before,
    cardPage: async (environmentId, pageId) => {
      const host = hosts.get(environmentId);
      if (host === undefined || (host.optional && host.problem !== null)) return null;
      const { waiting, aside } = readStack();
      const matchesHostThread =
        pageId.endsWith("-html") &&
        (host.shells?.threads.some((t) => pageId.startsWith(`${t.id.replace(/:/g, "-")}-`)) ??
          false);
      const allowed =
        [...waiting, ...aside, ...readSnoozedItems()].some(
          (item) => item.cardId === pageId && item.environmentId === environmentId,
        ) ||
        recentPages.has(`${environmentId}:${pageId}`) ||
        matchesHostThread ||
        (environmentId === config.optimus.environmentId && chat.hasPage(pageId));
      return !allowed ? null : loadPage(host, pageId);
    },
    projectIcon: async (environmentId, projectId) => {
      const host = hosts.get(environmentId);
      if (host === undefined || (host.optional && host.problem !== null)) return null;
      return projectIcons.load(host, projectId);
    },
    answer: actions.answer,
    done: actions.done,
    updateCard: actions.updateCard,
    reopen: actions.reopen,
    send: actions.send,
    replyThread: actions.replyThread,
    uploadFile: actions.uploadFile,
    findRemoteThreads: async (words) => {
      const remote = [...hosts.values()].filter(searchable);
      const required = remote.filter((host) => !host.optional);
      const optional = remote.filter((host) => host.optional && host.problem === null);
      const optionalProbe = Promise.allSettled(optional.map((host) => answersNow(host)));
      await Promise.all(required.map((host) => answersNow(host)));
      const settled = await optionalProbe;
      const liveIds = new Set(required.map(({ machine }) => machine.environmentId));
      optional.forEach((host, index) => {
        if (settled[index]?.status === "fulfilled") liveIds.add(host.machine.environmentId);
      });
      refresh();
      return findThreads(liveIds, words);
    },
    readRemoteThread: async (environmentId, threadId, count) => {
      const host = hosts.get(environmentId);
      if (!host || !searchable(host) || host.problem !== null) throw notAnswering(host);
      return inTime(host, chat.readElsewhere(environmentId, threadId, count));
    },
    close: async () => {
      unwatch();
      clearTimeout(publishTimer);
      for (const timer of lostTimers.values()) clearTimeout(timer);
      listeners.clear();
      await runtime.dispose();
    },
  };
}
