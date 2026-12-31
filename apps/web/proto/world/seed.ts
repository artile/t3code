// The proto World's data: projects, the CosmOS console and threads. Plain values, so an agent
// adds a field here when the UI needs one (see proto/proto.md).
import type {
  CosmosConsoleConfig,
  CosmosDecisionPrompt,
  CosmosHighSignalNote,
  CosmosThreadFacts,
} from "@t3tools/contracts/cosmosConsole";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import {
  assistantItem,
  type FakeThread,
  run,
  threadWithHistory,
  userItem,
} from "../../test/fakeEnvironment";

import type { ProjectIconOverride } from "@t3tools/contracts/project";

export interface WorldProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly projectIcon?: ProjectIconOverride | null;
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

const cosmosProject = (slug: string, projectIcon?: ProjectIconOverride): WorldProject => ({
  id: ProjectId.make(`project-${slug}`),
  title: slug,
  workspaceRoot: `/root/TAO/Projects/${slug}`,
  ...(projectIcon === undefined ? {} : { projectIcon }),
});

export const MYREMOTELY = cosmosProject("myremotely", {
  kind: "lucide",
  name: "sparkles",
  color: "sky",
});
export const FRIDMAN = cosmosProject("fridman-properties", {
  kind: "lucide",
  name: "key-round",
  color: "blue",
});
export const VHR = cosmosProject("vhr", {
  kind: "lucide",
  name: "home",
  color: "violet",
});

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
  readonly decision?: CosmosDecisionPrompt;
  readonly note?: CosmosHighSignalNote;
}

export const seedThread = (seed: ThreadSeed): FakeThread => ({
  ...threadWithHistory(seed.slug, seed.turns),
  title: seed.title,
  ...(seed.project === undefined
    ? seed.decision !== undefined || seed.note !== undefined
      ? {
          cosmos: {
            role: "t3code",
            organization: "t3code",
            project: "t3code",
            runs: [],
            ...(seed.decision === undefined ? {} : { decision: seed.decision }),
            ...(seed.note === undefined ? {} : { note: seed.note }),
          },
        }
      : {}
    : {
        projectId: seed.project.id,
        cosmos: {
          role: `coop@${seed.project.title}`,
          organization: ORGANIZATION_OF[seed.project.title] ?? "cosmos",
          project: seed.project.title,
          runs: [],
          ...(seed.decision === undefined ? {} : { decision: seed.decision }),
          ...(seed.note === undefined ? {} : { note: seed.note }),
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
  /** Open operator decision prompt awaiting reply. */
  readonly decision?: CosmosDecisionPrompt;
  /** High-signal result or alert awaiting 1-click Acknowledge. */
  readonly note?: CosmosHighSignalNote;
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
      ...(seed.decision === undefined ? {} : { decision: seed.decision }),
      ...(seed.note === undefined ? {} : { note: seed.note }),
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
    waitingFor: "Підтвердження Тао: відповісти в Telegram чи дублювати у WhatsApp",
    decision: {
      id: "dec-mr-weekly-video",
      channel: "Telegram",
      author: "Eugene @ MyRemotely team",
      trigger:
        "Женя надіслав 3 Screencastify/Drive відео з правками по модулю інспекцій: помилка збереження чекліста на iPad, зсув кнопки фото в офлайні та некоректний порядок кімнат у PDF-звіті.",
      facts: [
        { label: "Чат", value: "MyRemotely team (Telegram)" },
        { label: "Тікет", value: "MR-3412 (Inspections)" },
        { label: "Статус оркестратора", value: "У роботі (3 відео розібрано)" },
        { label: "Вхідний канал", value: "Внутрішній Telegram" },
      ],
      statusLines: [
        { state: "+", text: "Розібрав 3 відео від Жені та створив задачу MR-3412" },
        { state: "+", text: "Передав контекст і посилання в Inspections Orchestrator" },
        { state: "~", text: "Чекає рішення, чи дублювати апдейт у WhatsApp" },
      ],
      details: [
        "Зазвичай клієнтська група WhatsApp отримує лише фінальний апдейт після релізу на prod.",
      ],
      proposal:
        "«Женя, прийняв! Передав усі 3 частини в Inspections (MR-3412) — щойно правки вийдуть на прод, відпишу сюди з коротким підсумком.»",
      question: "Чи продублювати статус у WhatsApp після фіксу?",
      options: [
        {
          id: "tg-only",
          label: "Ні, відповісти тільки в MyRemotely team (Telegram)",
          why: "Запит прийшов із внутрішнього Telegram-чату",
          recommended: true,
        },
        {
          id: "tg-and-wa",
          label: "Так, продублювати також у WhatsApp",
          why: "Якщо клієнтська сторона чекає апдейт у WhatsApp",
        },
      ],
      createdAt: minutesAgo(9),
    },
  },
  {
    slug: "cosmos-mr-hq",
    title: "T3-only Decisions у CosmOS",
    project: MYREMOTELY,
    chatRoom: "MyRemotely · тест",
    author: "Taras",
    post: "@aplink_aibot перемкни рішення на T3-only без HQ-блокерів",
    runs: [
      {
        status: "done",
        startedMinutesAgo: 18,
        minutes: 1,
        summary: "викотив коміт 4a541334",
        work: "Коміт 4a541334 активний: OperatorTurnVerifier приймає прямі й relayed відповіді Тао в T3 без HQ.",
      },
    ],
    reply: "Готово: рішення живуть у T3-тредах, усі 14 тестів зелені.",
    note: {
      id: "note-mr-t3-only",
      kind: "result",
      title: "Коміт 4a541334 вийшов: T3-only Decisions активні",
      body: "OperatorTurnVerifier тепер приймає прямі та relayed відповіді Тао в T3-тредах без HQ-блокерів і без Spark Ed25519 підпису.",
      facts: [
        { label: "Коміт", value: "4a541334 (main)" },
        { label: "Перевірки", value: "14 / 14 зелені" },
        { label: "Глибина relay", value: "до 3 хопів senderThreadId" },
        { label: "Статус HQ", value: "Не блокує рішення" },
      ],
      statusLines: [
        { state: "+", text: "Epic T3-only Decisions (коміт `4a541334` у `main`)" },
        { state: "+", text: "Прогнав 14 тестів `OperatorTurnVerifier` — усі зелені", indent: 1 },
        { state: "+", text: "Прибрав HQ-блокери для прямих і relayed команд Тао", indent: 1 },
        {
          state: "+",
          text: "Залишив зовнішні вебхуки fail-closed проти prompt injection",
          indent: 1,
        },
        { state: "-", text: "Перейменування HQ -> Back-Office MVP + Android Push" },
      ],
      files: [
        "packages/cosmos-core/src/conversation/direct-t3-coordinator.ts",
        "packages/cosmos-core/src/governance/outbound-propose-route.ts",
        "docs/adr/human-decisions-hq.md",
      ],
      nextActions: [
        {
          id: "deploy-backoffice",
          label: "Перейти до перейменування HQ -> Back-Office MVP",
          why: "Залишити тільки дзеркало вилок/нотаток, пуші на Pixel і базовий CRUD",
          recommended: true,
        },
        {
          id: "audit-coops",
          label: "Перевірити живий тест approval у coop VHR",
          why: "Переконатися на реальному листі, що HQ більше не питає підпис",
        },
      ],
      createdAt: minutesAgo(6),
    },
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
        status: "waiting",
        startedMinutesAgo: 4,
        summary: "підготував умови продовження 12B",
        work: "Перевірив договір 12B (до 31.01). Орендар без прострочень — підготував продовження на 12 міс. за $2 450/міс (+3%).",
      },
    ],
    waitingFor: "Підтвердження ставки продовження 12B",
    decision: {
      id: "dec-fp-lease-12b",
      channel: "WhatsApp",
      author: "Mark Fridman",
      trigger:
        "Орендар квартири 12B (David Chen) просить продовжити договір ще на 12 місяців. Поточний контракт спливає 31 січня; за останній рік — жодної прострочки платежу і нуль скарг по квартирі.",
      facts: [
        { label: "Об'єкт", value: "Apt 12B · Fridman Properties" },
        { label: "Поточна ставка", value: "$2 380 / міс" },
        { label: "Пропонована", value: "$2 450 / міс (+3%)" },
        { label: "Дедлайн", value: "31 січня (залишилось 42 дні)" },
      ],
      details: [
        "Ринкові аналоги в цьому будинку зараз здаються по $2 450–$2 550/міс.",
        "Підготовлено PDF addendum у Drive — лишається лише підтвердити суму перед відправкою.",
      ],
      proposal:
        "Надіслати David Chen оновлений addendum на 12 місяців за $2 450/міс (+3% стандартна індексація) із підписанням через DocuSign.",
      question: "Надсилаємо договір на $2 450/міс чи лишаємо поточну ставку?",
      options: [
        {
          id: "send-2450",
          label: "Надіслати продовження на $2 450/міс (+3%)",
          why: "Відповідає ринку й стандартній індексації Fridman Properties",
          recommended: true,
        },
        {
          id: "keep-current",
          label: "Залишити поточну ставку $2 380/міс без підняття",
          why: "Швидке підписання для надійного орендаря",
        },
      ],
      createdAt: minutesAgo(4),
    },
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
    waitingFor: "Підтвердження Тао: відповісти Sarah Jenkins у Gmail",
    decision: {
      id: "dec-vhr-pilot-pricing",
      channel: "Gmail",
      author: "Sarah Jenkins (VHR Ops)",
      trigger:
        "Sarah відповіла на нашу комерційну пропозицію по пілоту VHR: команда готова підписувати вже сьогодні, але просить включити ще 2 інспекторів у той самий пакет за $490/міс і запустити онбординг у понеділок о 10:00 ET.",
      facts: [
        { label: "Клієнт", value: "VHR (Pilot)" },
        { label: "Запит", value: "+2 інспектори (разом 7 місць)" },
        { label: "Ціна", value: "$490 / міс (фікс на 60 днів)" },
        { label: "Старт", value: "Понеділок, 10:00 ET" },
      ],
      details: [
        "У `clients/vhr.toml` зафіксована нижня межа пілоту $450/міс до 8 користувачів — запит повністю в межах допуску.",
        "Попередній інвойс VHR сплачено вчасно; швидкий старт відкриває апсел на 25 об'єктів у Q1.",
        "Чернетка листа збережена в Gmail-треді, чекає лише твого «ок» на відправку.",
      ],
      proposal:
        "«Sarah, включаємо 2 додаткові місця в пілот за $490/міс без зміни термінів. Стартуємо в понеділок о 10:00 ET — усі доступи та короткий чекліст надішлемо в п'ятницю до кінця дня.»",
      question: "Як відповідаємо Sarah у Gmail?",
      options: [
        {
          id: "approve-490",
          label: "Надіслати чернетку як є ($490/міс, старт у понеділок)",
          why: "Вкладається в умови пілоту VHR і закриває угоду сьогодні",
          recommended: true,
        },
        {
          id: "counter-590",
          label: "Запропонувати $590/міс за розширений склад",
          why: "Вища маржа, але може відсунути старт",
        },
        {
          id: "call-15m",
          label: "Запропонувати короткий дзвінок на 15 хв сьогодні",
          why: "Якщо треба додатково узгодити SLA підтримки",
        },
      ],
      createdAt: minutesAgo(18),
    },
    note: {
      id: "note-vhr-elevenlabs",
      kind: "alert",
      title: "Квота ElevenLabs < 10% (залишилось 4 200 символів)",
      body: "Баланс озвучки майже вичерпано — наступний запуск генерації демо-ролика або голосового апдейту впаде з 429.",
      facts: [
        { label: "Сервіс", value: "ElevenLabs API" },
        { label: "Залишок", value: "4 200 / 50 000 симв. (8.4%)" },
        { label: "Орієнтовно вистачить", value: "на 1 короткий ролик" },
        { label: "Вплив", value: "launch-video, voiceover" },
      ],
      statusLines: [
        { state: "!", text: "Квота ElevenLabs впала нижче 10% (4 200 символів)" },
        { state: "+", text: "Останні 2 рендери інтро та озвучка VHR завершилися успішно" },
      ],
      nextActions: [
        {
          id: "topup-remind",
          label: "Перевести voiceover на резервний ключ / нагадати поповнити",
          why: "Щоб наступний ролик не впав з 429",
          recommended: true,
        },
      ],
      createdAt: minutesAgo(11),
    },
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

/** 3 normal dev threads (showing that non-coop threads flow into the exact same OpenUI overlay). */
export const NORMAL_THREADS: ReadonlyArray<ThreadSeed> = [
  {
    slug: "t3-sidebar",
    title: "Sidebar: ширина колонки",
    turns: 2,
    note: {
      id: "note-t3-sidebar-done",
      kind: "result",
      title: "Фікс ширини сайдбару готовий на локальній гілці",
      body: "Прибрав горизонтальний скрол довгих назв тредів і стабілізував ресайз колонки на 1440px і 390px.",
      facts: [
        { label: "Репо", value: "t3code (dev thread)" },
        { label: "Гілка", value: "fix/sidebar-width" },
        { label: "Перевірки", value: "vp run check:changed ✓" },
        { label: "Змінено файлів", value: "3 файли" },
      ],
      statusLines: [
        { state: "+", text: "Фікс ширини та ресайзу сайдбару (`fix/sidebar-width`)" },
        { state: "+", text: "Додав `min-w-0` і `truncate` у рядках сайдбару", indent: 1 },
        { state: "+", text: "Перевірив адаптив на `1440px`, `820px` і `390px`", indent: 1 },
        {
          state: "+",
          text: "Закомітив локально (`e4a19b2`), `vp run check:changed` зелений",
          indent: 1,
        },
        { state: "~", text: "Чекає рішення про пуш і PR у `main`" },
      ],
      files: [
        "apps/web/src/components/Sidebar.tsx",
        "apps/web/src/components/sidebar/SidebarChrome.tsx",
        "apps/web/src/components/ui/sidebar.tsx",
      ],
      nextActions: [
        {
          id: "push-pr",
          label: "Запушити гілку і відкрити PR у main",
          why: "Усі локальні перевірки вже зелені",
          recommended: true,
        },
        {
          id: "run-e2e",
          label: "Прогнати Playwright browser-тест сайдбару перед пушем",
          why: "Додаткова перевірка хоткеїв і ресайзу",
        },
      ],
      createdAt: minutesAgo(3),
    },
  },
  { slug: "t3-proto", title: "Proto layer for Tao Code", turns: 3, status: "running" },
  { slug: "t3-release", title: "Nightly release notes", turns: 1, settled: true },
];

export const MAIN_PROJECT = {
  title: "t3code",
  workspaceRoot: "/root/TAO/Tools/t3code",
  projectIcon: { kind: "lucide", name: "terminal", color: "emerald" } as const,
};
