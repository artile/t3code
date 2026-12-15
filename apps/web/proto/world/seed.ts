// The proto World's data: projects, the CosmOS console and threads. Plain values, so an agent
// adds a field here when the UI needs one (see proto/proto.md).
import {
  type CosmosConsoleConfig,
  type CosmosThreadFacts,
  ProjectId,
  type OrchestrationV2Run,
  type OrchestrationV2ShellThreadStatus,
  type OrchestrationV2TurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

import {
  assistantItem,
  type FakeThread,
  run,
  threadWithHistory,
  userItem,
} from "../../test/fakeEnvironment";

export interface WorldProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface WorldData {
  /** The render project of the fake environment, renamed to a normal (non-CosmOS) project. */
  readonly mainProject: Omit<WorldProject, "id">;
  readonly projects: ReadonlyArray<WorldProject>;
  readonly cosmosConsole: CosmosConsoleConfig | undefined;
  readonly threads: ReadonlyArray<FakeThread>;
  readonly providers?: ReadonlyArray<unknown>;
  /** Every dispatched command fails with this message, like a server that refuses. */
  readonly rejectCommands?: string;
}

const cosmosProject = (slug: string): WorldProject => ({
  id: ProjectId.make(`project-${slug}`),
  title: slug,
  workspaceRoot: `/root/TAO/Projects/${slug}`,
});

export const MYREMOTELY = cosmosProject("myremotely");
export const FRIDMAN = cosmosProject("fridman-properties");
export const VHR = cosmosProject("vhr");

export const COSMOS_CONSOLE: CosmosConsoleConfig = {
  hqUrl: "https://cosmos.warmdevs.com/hq",
  decisionsUrl: "https://cosmos.warmdevs.com/hq/decisions",
  category: "CosmOS",
  organizations: [{ id: "myremotely" }, { id: "cosmos" }],
  projects: [
    { slug: "myremotely", organization: "myremotely" },
    { slug: "fridman-properties", organization: "myremotely", client: "Fridman Properties" },
    { slug: "vhr", organization: "myremotely", client: "VHR" },
  ],
  bindings: [
    { organization: "myremotely", project: "myremotely", t3Project: MYREMOTELY.id },
    { organization: "myremotely", project: "vhr", t3Project: VHR.id },
    { organization: "myremotely", project: "fridman-properties", t3Project: FRIDMAN.id },
  ],
  roles: [
    {
      address: "coop@myremotely",
      organization: "myremotely",
      project: "myremotely",
      supervises: ["coop@fridman-properties", "coop@vhr"],
    },
    {
      address: "coop@fridman-properties",
      organization: "myremotely",
      project: "fridman-properties",
    },
    { address: "coop@vhr", organization: "myremotely", project: "vhr" },
  ],
  operator: { t3User: "taras", actorId: "taras@cosmos" },
  view: { filter: { kind: "all" }, grouping: "organization-project" },
};

const ORGANIZATION_OF: Record<string, string> = {
  myremotely: "myremotely",
  vhr: "myremotely",
  "fridman-properties": "myremotely",
};

/** ISO time `minutes` before the World was built. */
export const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

export interface ThreadSeed {
  readonly slug: string;
  readonly title: string;
  readonly project?: WorldProject;
  readonly turns: number;
  readonly status?: OrchestrationV2ShellThreadStatus;
  readonly settled?: true;
}

export const seedThread = (seed: ThreadSeed): FakeThread => ({
  ...threadWithHistory(seed.slug, seed.turns),
  title: seed.title,
  ...(seed.project === undefined
    ? {}
    : {
        projectId: seed.project.id,
        cosmos: {
          role: `coop@${seed.project.title}`,
          organization: ORGANIZATION_OF[seed.project.title] ?? "cosmos",
          project: seed.project.title,
          runs: [],
        },
      }),
  ...(seed.status === undefined ? {} : { status: seed.status }),
  ...(seed.settled === undefined ? {} : { settled: seed.settled }),
});

/** One Run of a CosmOS T3 thread: what the Role did, and when. */
export interface CosmosRunSeed {
  readonly status: "running" | "waiting" | "done";
  readonly startedMinutesAgo: number;
  readonly minutes?: number;
  readonly summary: string;
  /** The Role's work, as the T3 thread shows it. */
  readonly work: string;
}

/** A CosmOS T3 thread: a Chat Post Aplink routed to the Role, its Runs and the reply. */
export interface CosmosThreadSeed {
  readonly slug: string;
  readonly title: string;
  readonly project: WorldProject;
  readonly chatRoom: string;
  readonly author: string;
  readonly post: string;
  readonly runs: ReadonlyArray<CosmosRunSeed>;
  readonly reply?: string;
  /** What the latest Run waits for, when it waits. */
  readonly waitingFor?: string;
  readonly settled?: true;
  /** The operator has not opened it since the latest Run ended. */
  readonly unread?: true;
}

const STATUS_OF = { running: "running", waiting: "waiting", done: undefined } as const;

export const seedCosmosThread = (seed: CosmosThreadSeed): FakeThread => {
  const id = ThreadId.make(seed.slug);
  const first = seed.runs[0]!;
  const postAt = minutesAgo(first.startedMinutesAgo + 1);
  const runs: OrchestrationV2Run[] = [];
  const items: OrchestrationV2TurnItem[] = [];
  const facts: CosmosThreadFacts["runs"][number][] = [];
  seed.runs.forEach((entry, index) => {
    const runId = RunId.make(`${seed.slug}-run-${index}`);
    const userId = `${seed.slug}-in-${index}`;
    runs.push(run(id, runId, index + 1, userId));
    items.push(
      userItem(
        id,
        runId,
        userId,
        items.length,
        index === 0
          ? `Chat Post · Telegram · ${seed.chatRoom}\n${seed.author}: ${seed.post}`
          : `Aplink: продовжити Run (${entry.summary})`,
      ),
      assistantItem(id, runId, `${seed.slug}-work-${index}`, items.length + 1, entry.work),
    );
    const endedAt =
      entry.status === "done"
        ? minutesAgo(entry.startedMinutesAgo - (entry.minutes ?? 2))
        : undefined;
    facts.push({
      id: runId,
      status: entry.status,
      startedAt: minutesAgo(entry.startedMinutesAgo),
      ...(endedAt === undefined ? {} : { endedAt }),
      summary: entry.summary,
    });
  });
  const last = seed.runs.at(-1)!;
  const lastFact = facts.at(-1)!;
  const replyAt = lastFact.endedAt;
  if (seed.reply !== undefined) {
    const runId = runs.at(-1)!.id;
    items.push(
      assistantItem(
        id,
        runId,
        `${seed.slug}-reply`,
        items.length,
        `**Відповідь у Telegram · ${seed.chatRoom}**\n\n${seed.reply}`,
      ),
    );
  }
  const updatedAt = replyAt ?? lastFact.startedAt;
  const status = STATUS_OF[last.status];
  return {
    id,
    title: seed.title,
    projectId: seed.project.id,
    runs,
    items,
    updatedAt,
    // A read thread was opened after its latest change.
    lastVisitedAt: seed.unread ? postAt : new Date(Date.parse(updatedAt) + 1000).toISOString(),
    ...(status === undefined ? {} : { status }),
    ...(seed.settled === undefined ? {} : { settled: seed.settled }),
    cosmos: {
      role: `coop@${seed.project.title}`,
      organization: ORGANIZATION_OF[seed.project.title] ?? "cosmos",
      project: seed.project.title,
      chatPost: {
        channel: "telegram",
        chatRoom: seed.chatRoom,
        author: seed.author,
        text: seed.post,
        at: postAt,
      },
      runs: facts,
      ...(seed.waitingFor === undefined ? {} : { waitingFor: seed.waitingFor }),
      ...(seed.reply === undefined || replyAt === undefined
        ? {}
        : { reply: { chatRoom: seed.chatRoom, text: seed.reply, at: replyAt } }),
    },
  };
};

/** 7 CosmOS threads in mixed states (see COSMOS_THREADS) and 3 normal threads. */
export const COSMOS_THREADS: ReadonlyArray<CosmosThreadSeed> = [
  {
    slug: "cosmos-mr-telegram",
    title: "Які Client зараз у Pilot",
    project: MYREMOTELY,
    chatRoom: "MyRemotely · тест",
    author: "Taras",
    post: "@aplink_aibot які Client зараз у Pilot і що блокує кожного?",
    runs: [
      {
        status: "running",
        startedMinutesAgo: 2,
        summary: "читає Project Record і clients/*.toml",
        work: "Читаю Project Record і `clients/*.toml`. Знайшов 3 Client у Pilot: VHR, Fridman Properties, Kovalenko Dental. Перевіряю відкриті Task кожного.",
      },
    ],
  },
  {
    slug: "cosmos-mr-weekly",
    title: "Тижневий звіт Project",
    project: MYREMOTELY,
    chatRoom: "MyRemotely · команда",
    author: "Olena",
    post: "@aplink_aibot збери тижневий звіт по Project для п'ятничної зустрічі",
    runs: [
      {
        status: "done",
        startedMinutesAgo: 95,
        minutes: 6,
        summary: "зібрав Task за тиждень",
        work: "Зібрав 14 закритих Task і 5 відкритих. Чернетка звіту в Project Record.",
      },
      {
        status: "waiting",
        startedMinutesAgo: 40,
        summary: "чекає Decision card про публікацію",
        work: "Звіт готовий. Публікація в канал Client потребує Decision card — створив її в HQ і чекаю підпису.",
      },
    ],
    waitingFor: "Decision card «Публікація тижневого звіту в канал Client» — підпис оператора в HQ",
  },
  {
    slug: "cosmos-mr-hq",
    title: "Чи підписано Decision card про ціну",
    project: MYREMOTELY,
    chatRoom: "MyRemotely · тест",
    author: "Taras",
    post: "@aplink_aibot чи підписано Decision card про нову ціну Pilot?",
    runs: [
      {
        status: "done",
        startedMinutesAgo: 18,
        minutes: 1,
        summary: "перевірив HQ",
        work: "Перевірив HQ Decision deck: card «Ціна Pilot 2027» підписана вчора о 17:40.",
      },
    ],
    reply: "Так, Decision card «Ціна Pilot 2027» підписана вчора о 17:40. Нова ціна діє з 1 січня.",
    unread: true,
  },
  {
    slug: "cosmos-fp-lease",
    title: "Договір оренди 12B",
    project: FRIDMAN,
    chatRoom: "Fridman Properties · оренда",
    author: "Mark Fridman",
    post: "@aplink_aibot перевір договір оренди для квартири 12B, орендар просить продовження",
    runs: [
      {
        status: "running",
        startedMinutesAgo: 6,
        summary: "читає договір і листування",
        work: "Читаю договір 12B (PDF у Drive) і листування з орендарем. Строк закінчується 31.01.",
      },
    ],
  },
  {
    slug: "cosmos-fp-inbox",
    title: "Що нового у вхідних",
    project: FRIDMAN,
    chatRoom: "Fridman Properties · вхідні",
    author: "Mark Fridman",
    post: "@aplink_aibot що нового у вхідних за сьогодні?",
    runs: [
      {
        status: "done",
        startedMinutesAgo: 55,
        minutes: 2,
        summary: "переглянув 9 листів",
        work: "Переглянув 9 нових листів: 2 рахунки, 1 запит на ремонт (4A), решта розсилки.",
      },
    ],
    reply: "Сьогодні 9 листів: 2 рахунки (вода, охорона), запит на ремонт у 4A. Решта — розсилки.",
    unread: true,
  },
  {
    slug: "cosmos-vhr-pilot",
    title: "Графік змін на тиждень",
    project: VHR,
    chatRoom: "VHR · Pilot",
    author: "Iryna",
    post: "@aplink_aibot склади графік змін на наступний тиждень",
    runs: [
      {
        status: "waiting",
        startedMinutesAgo: 25,
        summary: "чекає відповіді Iryna",
        work: "Склав чернетку графіка. Двоє людей мають відпустку в середу — запитав у чаті, кого поставити.",
      },
    ],
    waitingFor: "відповіді Iryna в Telegram · VHR · Pilot: кого поставити на середу",
  },
  {
    slug: "cosmos-vhr-done",
    title: "Онбординг нового Client",
    project: VHR,
    chatRoom: "VHR · Pilot",
    author: "Iryna",
    post: "@aplink_aibot що потрібно для онбордингу нового відділу?",
    runs: [
      {
        status: "done",
        startedMinutesAgo: 300,
        minutes: 4,
        summary: "надіслав чекліст",
        work: "Зібрав чекліст онбордингу з Project Record.",
      },
    ],
    reply:
      "Чекліст: 1) список людей, 2) доступи до WhatsApp групи, 3) графік змін. Деталі в Drive.",
    settled: true,
  },
];

/** 3 normal threads; CosmOS threads come from COSMOS_THREADS. */
export const NORMAL_THREADS: ReadonlyArray<ThreadSeed> = [
  { slug: "t3-sidebar", title: "Sidebar: ширина колонки", turns: 2 },
  { slug: "t3-proto", title: "Proto layer for Tao Code", turns: 3, status: "running" },
  { slug: "t3-release", title: "Nightly release notes", turns: 1, settled: true },
];

export const MAIN_PROJECT = { title: "t3code", workspaceRoot: "/root/TAO/Tools/t3code" };
