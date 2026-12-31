// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- a plain Node program, with no Effect runtime
/** Rich data with no T3 behind it, for the page and for tests of the server. */
import {
  cardBucketOf,
  extractTicketId,
  sortCardsCanonical,
} from "../../../../packages/shared/src/cardPriority.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  type ActionResult,
  type Bridge,
  type ChatEntry,
  type ChatState,
  type DeskCard,
  type DeskEvent,
  type DeskProjectIconSpec,
  type DeskSlashCatalog,
  type DeskState,
  type ProjectIconAsset,
  projectIconPath,
  type ReopenCardInput,
} from "../shared/protocol.ts";

const MAC = "e7431f1f-45fb-4985-891f-d97d152fa9c1";
const BOX = "92e69d66-cdae-4e47-a04d-77514ecbcc79";
const OPTIMUS = "mcp:4afe8bbb-ee3e-4b59-903d-56cb91c929eb";
const LABELS: Record<string, string> = { [MAC]: "Mac", [BOX]: "cosmobox" };

const FAKE_SVG_ICONS: Readonly<Record<string, string>> = {
  cosmos:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><ellipse cx="32" cy="32" rx="27.5" ry="10.5" transform="rotate(-28 32 32)" stroke="#FF6B00" stroke-width="6"/><circle cx="32" cy="32" r="16" fill="#FF6B00"/></svg>',
  optimus:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="#E11D48"><path fill-rule="evenodd" d="M20 10.5Q50 0.5 80 10.5L76.5 19.5L50 30.5L23.5 19.5ZM39 14.5Q50 11 61 14.5L50 21.5Z"/><path d="M6 8L17 8L20.5 21.5L38.5 29L41.5 46.5L22.5 46.5L11.5 37ZM94 8L83 8L79.5 21.5L61.5 29L58.5 46.5L77.5 46.5L88.5 37Z"/><path d="M42 30.5L50 34.5L58 30.5L55.2 46.5L54.6 73L45.4 73L44.8 46.5Z"/><path d="M12 41.5L19 47L20.5 54.5L31 61L31 89.5L14.5 82.5Z"/><path d="M88 41.5L81 47L79.5 54.5L69 61L69 89.5L85.5 82.5Z"/><path d="M33.5 60.5L42.5 54L42.5 75.5L57.5 75.5L57.5 54L66.5 60.5L66.5 90.5L60.5 93.2L58 80L42 80L39.5 93.2L33.5 90.5Z"/><path d="M43.8 83L56.2 83L58.2 95L41.8 95Z"/></svg>',
  myremotely:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#0F172A"/><path d="M15 44V20h7l10 14 10-14h7v24h-7V31l-10 13-10-13v13h-7Z" fill="#38BDF8"/></svg>',
};

const fakeImageIcon = (env: string, id: keyof typeof FAKE_SVG_ICONS): DeskProjectIconSpec => ({
  kind: "image",
  src: projectIconPath(env, id, "fake1"),
});
const run = NodeUtil.promisify(NodeChildProcess.execFile);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Arguments of `oui quick`, so that the fake cards are pages of the kind real agents publish. */
const PAGES: Record<string, { readonly title: string; readonly args: readonly string[] }> = {
  "fake-merge-html": {
    title: "Злити оплату підписки?",
    args: [
      "--ask",
      "Зливати зараз?",
      "-b",
      "Усі перевірки зелені. Клієнт чекає з ранку.",
      "-d",
      "Що змінилось|Картка списується один раз, навіть якщо людина натисне двічі. Старі підписки не змінюються.",
      "-d",
      "Ризик|Міграція бази триває 40 секунд. Відкотити можна однією командою.",
      "-n",
      "*Зливай|Перевірки зелені, відкат готовий",
      "-n",
      "Зачекай до вечора|Менше людей на сайті",
      "-n",
      "Покажи мені різницю",
    ],
  },
  "fake-disk-html": {
    title: "На cosmobox лишилось 4 % диска",
    args: [
      "--err",
      "Збірки стануть за годину",
      "-b",
      "Кеш Docker займає 312 ГБ. Без місця зупиняться всі збірки.",
      "--ask",
      "Почистити кеш Docker?",
      "--urgent",
      "-n",
      "*Почисти старше 7 днів|Звільнить близько 240 ГБ",
      "-n",
      "Нічого не чіпай",
    ],
  },
  "fake-names-html": {
    title: "Назва для нової сторінки",
    args: [
      "--ask",
      "Яку назву ставимо?",
      "-b",
      "Назва стоїть у меню і в листах клієнтам.",
      "-n",
      "*Мої помічники|Коротко і зрозуміло",
      "-n",
      "Команда|Плутають зі списком людей",
      "-n",
      "Агенти|Слово для програмістів",
      "-n",
      "Свій варіант",
    ],
  },
  "fake-report-html": {
    title: "Витрати моделей за грудень",
    args: [
      "--ok",
      "Витрати впали на 18 %",
      "-b",
      "Найбільше дав перехід перевірок на дешевшу модель.",
      "--table",
      "За проєктами|Проєкт|Листопад|Грудень\nMyRemotely|$412|$338\nCosmOS|$296|$241\nT3 Code|$120|$101",
      "-d",
      "Що далі|У січні те саме зробимо з нічними звітами.",
      "-s",
      "+ Перевірки коду\n> Нічні звіти\n- Дослідження",
      "-n",
      "*Роби нічні звіти|Ще мінус $30 на місяць",
    ],
  },
  "fake-worktree-html": {
    title: "Гілка готова до перевірки",
    args: [
      "--info",
      "Екран розкладу працює на телефоні",
      "-b",
      "Перевірено на Pixel 6 і на iPad.",
      "-d",
      "Не зроблено|Темна тема для друку. Скажи, якщо вона потрібна.",
    ],
  },
};

const plainPage = (title: string) =>
  `<!doctype html><meta charset="utf-8"><body style="font:16px system-ui;padding:16px"><h1>${title}</h1><button id="b">Так</button><script>
const say=(m)=>parent.postMessage(m,"*");
b.onclick=()=>say({jsonrpc:"2.0",id:1,method:"ui/message",params:{role:"user",content:[{type:"text",text:"✓ Так\\n— зі сторінки fake"}]}});
new ResizeObserver(()=>say({jsonrpc:"2.0",method:"ui/notifications/size-changed",params:{height:document.documentElement.scrollHeight}})).observe(document.body);
</script>`;

async function drawPages(): Promise<Map<string, string>> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desk-fake-"));
  const { injectHtmlRenderBootstrap } =
    await import("../../../../packages/shared/src/htmlRender.ts");
  const drawn = await Promise.all(
    Object.entries(PAGES).map(async ([id, page]) => {
      const file = NodePath.join(dir, `${id}.html`);
      const html = await run("oui", ["quick", file, "-t", page.title, ...page.args], {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
      })
        .then(() => NodeFSP.readFile(file, "utf8"))
        .catch((error: unknown) => {
          console.error(`fake page ${id}: oui failed, a plain one is used`, String(error));
          return plainPage(page.title);
        });
      return [id, injectHtmlRenderBootstrap(html)] as const;
    }),
  );
  await NodeFSP.rm(dir, { recursive: true, force: true });
  return new Map(drawn);
}

function card(
  environmentId: string,
  thread: string,
  threadTitle: string,
  minutes: number,
  rest: Pick<
    DeskCard,
    "kind" | "title" | "pageId" | "plain" | "label" | "canSnooze" | "model" | "projectIcon"
  >,
): DeskCard {
  return {
    key: `${environmentId}:${thread}:${rest.pageId ?? "ask-1"}`,
    environmentId,
    environmentLabel: LABELS[environmentId]!,
    threadId: thread,
    threadTitle,
    createdAt: ago(minutes),
    ...rest,
    cardId: `CRD-${minutes}`,
    ticketId: extractTicketId(threadTitle),
    tier: "internal",
    bucket: cardBucketOf(rest),
    status: "open",
    canSnooze: rest.canSnooze ?? true,
  };
}
const page = (pageId: string) => ({ pageId, title: PAGES[pageId]!.title, plain: null });

const firstCards = (): DeskCard[] => [
  card(BOX, "mcp:fake-disk", "Нагляд за cosmobox", 4, {
    ...page("fake-disk-html"),
    kind: "urgent",
    label: "CosmOS",
    model: "claude-opus-5-6",
    projectIcon: fakeImageIcon(BOX, "cosmos"),
  }),
  card(MAC, "mcp:fake-merge", "MR-2160 Оплата підписки", 26, {
    ...page("fake-merge-html"),
    kind: "blocker",
    label: "MyRemotely",
    model: "gpt-6.3-astra",
    projectIcon: fakeImageIcon(MAC, "myremotely"),
  }),
  card(BOX, "mcp:fake-plain", "Міграція черги листів", 41, {
    kind: "decision",
    label: "CosmOS",
    model: "gemini-4-neon",
    projectIcon: { kind: "lucide", name: "home", color: "violet" },
    title: "Агент питає про чергу листів",
    pageId: null,
    plain: {
      body: "Стара черга ще має **214 листів**. Нова вже приймає листи.\n\n- Старі листи можна перенести за 3 хвилини.\n- Під час переносу листи не йдуть.",
      questions: [
        {
          id: "move",
          text: "Що робити зі старими листами?",
          multiple: false,
          freeText: true,
          options: [
            { id: "now", label: "Перенеси зараз", hint: "Пауза 3 хвилини", recommended: true },
            { id: "night", label: "Перенеси вночі", hint: "О 03:00" },
            { id: "drop", label: "Видали їх" },
          ],
        },
        {
          id: "tell",
          text: "Кому написати після переносу?",
          multiple: true,
          freeText: false,
          options: [
            { id: "me", label: "Мені" },
            { id: "support", label: "Підтримці" },
            { id: "client", label: "Клієнту" },
          ],
        },
      ],
    },
  }),
  card(MAC, "mcp:fake-permission", "Прибирання старих гілок", 52, {
    kind: "decision",
    label: "T3 Code",
    model: "gpt-6.3-astra",
    title: "Дозвіл на команду",
    canSnooze: false,
    pageId: null,
    plain: {
      body: "Агент хоче виконати команду:\n\n```sh\ngit push origin --delete old/calendar-prototype\n```",
      questions: [
        {
          id: "permission",
          text: "Дозволити?",
          multiple: false,
          freeText: false,
          options: [
            { id: "allow", label: "Дозволити раз", recommended: true },
            { id: "always", label: "Дозволяти в цьому треді" },
            { id: "deny", label: "Відхилити" },
          ],
        },
      ],
    },
  }),
  card(MAC, "mcp:fake-names", "Нова сторінка помічників", 75, {
    ...page("fake-names-html"),
    kind: "decision",
    label: "MyRemotely",
    model: "claude-sonnet-5-6",
    projectIcon: fakeImageIcon(MAC, "myremotely"),
  }),
  card(BOX, "mcp:fake-failed", "Нічна збірка айпада", 130, {
    kind: "alert",
    label: "CosmOS",
    model: "deepseek-v4-flash",
    projectIcon: fakeImageIcon(BOX, "cosmos"),
    title: "Хід зупинився",
    pageId: null,
    plain: {
      body: "Провайдер не відповів 3 рази поспіль.\n\n`429 rate limit, try again at 18:40`",
      questions: [],
    },
  }),
  card(MAC, "mcp:fake-report", "Витрати на моделі", 190, {
    ...page("fake-report-html"),
    kind: "result",
    label: "Нагляд",
    model: "gemini-4-neon",
  }),
  card(BOX, "mcp:fake-worktree", "Розклад на телефоні", 260, {
    ...page("fake-worktree-html"),
    kind: "result",
    label: "MyRemotely",
    model: "claude-opus-5-6",
  }),
];

const TALK: readonly (readonly [ChatEntry["from"], string, string?])[] = [
  ["tao", "Що там зранку? Коротко."],
  [
    "optimus",
    "Чотири задачі закрито, дві чекають на тебе.\n\n| Проєкт | Стан |\n| --- | --- |\n| MyRemotely | оплата готова до злиття |\n| CosmOS | черга листів чекає на рішення |\n| T3 Code | тихо |",
  ],
  [
    "agent",
    "Збірка для айпада впала на підписі. Ключ прострочений, новий уже в сховищі. Перезапускаю.",
    "Нічна збірка айпада",
  ],
  [
    "optimus",
    "Збірка айпада впала через старий ключ. Агент уже перезапустив її, від тебе нічого не треба.",
  ],
  ["tao", "Добре. А хто веде оплату?"],
  [
    "optimus",
    "Тред «MR-2160 Оплата підписки» на Mac. Лишилось:\n\n1. Твоє «так» на злиття.\n2. Міграція бази, 40 секунд.\n3. Перевірка на тестовій картці.\n\nКоманда відкату: `pnpm db:rollback 0141`.",
  ],
  ["tao", "Нехай перевірить ще, що старі підписки не чіпає"],
  ["optimus", "Передав. Повернуся з відповіддю."],
  [
    "agent",
    "Старі підписки не змінюються: 1 204 записи до міграції, 1 204 після, суми ті самі.\n\n```sql\nselect count(*), sum(amount) from subscriptions where created_at < '2026-12-01';\n```",
    "MR-2160 Оплата підписки",
  ],
];

function longTalk(): ChatEntry[] {
  const entries: ChatEntry[] = [];
  for (let day = 5; day >= 0; day--) {
    TALK.forEach(([from, text, name], index) => {
      entries.push({
        id: `fake-${day}-${index}`,
        at: ago(day * 1440 + (TALK.length - index) * 11),
        from,
        ...(name === undefined ? {} : { name }),
        text,
        pages: [],
        streaming: false,
      });
    });
  }
  entries.push({
    id: "fake-last",
    at: ago(3),
    from: "optimus",
    text: "Перевірка пройшла. Ось картка: скажи, чи зливати. Поруч звіт про витрати.",
    pages: [
      { ...pick("fake-merge-html"), cardKey: `${MAC}:mcp:fake-merge:fake-merge-html` },
      { ...pick("fake-report-html"), cardKey: null },
    ],
    streaming: false,
  });
  return entries;
}
const pick = (pageId: string) => ({ pageId, title: PAGES[pageId]!.title });

const PAGE_SIZE = 20;
const REPLY =
  "Почув. Передаю в роботу і повернуся з результатом.\n\n- Спершу подивлюся, хто вже веде цю справу.\n- Якщо ніхто, відкрию новий тред.";

const FAKE_SKILLS: DeskSlashCatalog = {
  slashCommands: [
    { name: "compact", description: "Стиснути контекст розмови" },
    { name: "clear", description: "Почати чисту сесію" },
    { name: "ff", description: "Виконати задачу до кінця без зупинок", hint: "<задача>" },
    { name: "no-mistakes", description: "Прогнати перевірки, рев'ю та закомітити" },
    { name: "grill-me", description: "Провести інтерв'ю для узгодження дизайну" },
  ],
  skills: [
    {
      name: "full-force",
      displayName: "Full Force",
      shortDescription: "Виконати задачу автономно від коду до пушу",
      scope: "personal",
    },
    {
      name: "no-mistakes",
      displayName: "No Mistakes",
      shortDescription: "Перевірка змін: рев'ю, тести, лінт, PR і CI",
      scope: "personal",
    },
    {
      name: "grill-me",
      displayName: "Grill Me",
      shortDescription: "Жорстке опитування перед рішенням або планом",
      scope: "personal",
    },
    {
      name: "todoer",
      displayName: "Todoer",
      shortDescription: "Робота з тікетами, епіками та фронтьєром",
      scope: "personal",
    },
    {
      name: "deep-research",
      displayName: "Deep Research",
      shortDescription: "Глибоке дослідження з перевіркою цитат",
      scope: "personal",
    },
    {
      name: "browser-use",
      displayName: "Browser Use",
      shortDescription: "Автоматизація браузера Ardia",
      scope: "personal",
    },
  ],
};

export async function startFakeBridge(): Promise<Bridge> {
  const pages = await drawPages();
  const listeners = new Set<(event: DeskEvent) => void>();
  const timers = new Set<NodeJS.Timeout>();
  const answered = new Map<string, ActionResult>();
  let cards = sortCardsCanonical(firstCards());
  const closed = new Map<string, DeskCard>();
  let talk = longTalk();
  let running = true;
  let activity: string | null = "Читає тред «Міграція черги листів»";

  const state = (): DeskState => ({
    environments: [
      { id: MAC, label: "Mac", online: true, problem: null },
      { id: BOX, label: "cosmobox", online: true, problem: null },
    ],
    cards,
    work: [
      {
        key: `${MAC}:mcp:fake-w1:work`,
        environmentId: MAC,
        threadId: "mcp:fake-w1",
        environmentLabel: "Mac",
        label: "MyRemotely",
        threadTitle: "MR-3498: fallback onNoAnswer при втраті AI до bridge",
        model: "claude-opus-5-6",
        projectIcon: fakeImageIcon(MAC, "myremotely"),
        text: "3 перевірки екрана входу в роботі, повернуся з одним висновком.",
        since: ago(12),
        state: "running",
      },
      {
        key: `${BOX}:mcp:fake-w2:work`,
        environmentId: BOX,
        threadId: "mcp:fake-w2",
        environmentLabel: "cosmobox",
        label: "CosmOS",
        threadTitle: "Збірка для iPad",
        model: "gemini-4-neon",
        projectIcon: fakeImageIcon(BOX, "cosmos"),
        text: "Чекаю на збірку для айпада.",
        since: ago(34),
        state: "waiting",
      },
      {
        key: `${BOX}:mcp:fake-w3:work`,
        environmentId: BOX,
        threadId: "mcp:fake-w3",
        environmentLabel: "cosmobox",
        label: "Optimus",
        threadTitle: "Optimus",
        model: "gemini-4-neon",
        projectIcon: fakeImageIcon(BOX, "optimus"),
        text: null,
        since: ago(240),
        state: "later",
      },
      {
        key: `${BOX}:mcp:fake-w4:work`,
        environmentId: BOX,
        threadId: "mcp:fake-w4",
        environmentLabel: "cosmobox",
        label: "coop FP",
        threadTitle: "coop FP",
        model: "claude-opus-5-6",
        projectIcon: { kind: "lucide", name: "key-round", color: "blue" },
        text: null,
        since: ago(16),
        state: "later",
      },
    ],
    demoClosed: [
      {
        key: `${MAC}:mcp:fake-closed-ans:fake-merge-html`,
        environmentId: MAC,
        environmentLabel: "Mac",
        threadId: "mcp:fake-closed-ans",
        threadTitle: "MR-2160 Оплата підписки",
        label: "MyRemotely",
        model: "claude-opus-5-6",
        projectIcon: fakeImageIcon(MAC, "myremotely"),
        title: "Злити оплату підписки?",
        kind: "blocker",
        cardId: "CRD-18",
        ticketId: "MR-2160",
        tier: "client",
        bucket: 1,
        createdAt: ago(42),
        pageId: "fake-merge-html",
        sentText: "✓ Зливай\nКоментар: перевір метрики оплат через 15 хв і відпишись",
        closedAt: ago(18),
        action: "answered",
        canReopen: false,
      },
      {
        key: `${BOX}:mcp:fake-closed-done:fake-report-html`,
        environmentId: BOX,
        environmentLabel: "cosmobox",
        threadId: "mcp:fake-closed-done",
        threadTitle: "Витрати на моделі",
        label: "CosmOS",
        model: "gemini-4-neon",
        projectIcon: fakeImageIcon(BOX, "cosmos"),
        title: "Витрати моделей за грудень",
        kind: "result",
        cardId: "CRD-95",
        tier: "internal",
        bucket: 4,
        createdAt: ago(140),
        pageId: "fake-report-html",
        closedAt: ago(95),
        action: "done",
        canReopen: true,
      },
    ],
  });
  const chatFrom = (from: number): ChatState => ({
    threadId: OPTIMUS,
    environmentId: MAC,
    running,
    activity,
    entries: talk.slice(Math.max(0, from)),
    earlier: from > 0 ? String(from) : null,
  });
  const chat = () => chatFrom(talk.length - PAGE_SIZE);
  const emit = (event: DeskEvent) => listeners.forEach((listener) => listener(event));
  const emitState = () => emit({ type: "state", state: state() });
  const emitChat = () => emit({ type: "chat", chat: chat() });
  const later = (ms: number, act: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      act();
    }, ms);
    timers.add(timer);
  };
  const once = (requestId: string, act: () => ActionResult): Promise<ActionResult> => {
    const known = answered.get(requestId);
    const result = known ?? act();
    answered.set(requestId, result);
    return Promise.resolve(result);
  };
  const close = (key: string): ActionResult => {
    const existing = cards.find((entry) => entry.key === key);
    if (existing === undefined)
      return { ok: false, reason: "gone", message: "Цю картку вже закрито." };
    closed.set(key, existing);
    cards = cards.filter((entry) => entry.key !== key);
    emitState();
    return { ok: true };
  };
  const reopen = (input: ReopenCardInput): ActionResult => {
    const key = `${input.environmentId}:${input.threadId}:${input.cardId}`;
    if (cards.some((entry) => entry.key === key)) return { ok: true };
    const restored = closed.get(key);
    if (restored === undefined)
      return { ok: false, reason: "gone", message: "Картку не знайдено." };
    closed.delete(key);
    cards = sortCardsCanonical([...cards, restored]);
    emitState();
    return { ok: true };
  };
  const reply = () => {
    const id = `fake-reply-${talk.length}`;
    const words = REPLY.split(/(?<= )/u);
    const write = (count: number) => {
      const streaming = count < words.length;
      const entry: ChatEntry = {
        id,
        at: new Date().toISOString(),
        from: "optimus",
        text: words.slice(0, count).join(""),
        pages: [],
        streaming,
      };
      talk = [...talk.filter((other) => other.id !== id), entry];
      running = streaming;
      activity = streaming ? "Пише відповідь" : null;
      emitChat();
      if (streaming) later(120, () => write(count + 1));
    };
    write(1);
  };

  return {
    state,
    chat,
    skills: () => FAKE_SKILLS,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    chatBefore: (cursor) => {
      const end = Math.min(talk.length, Math.max(0, Number(cursor) || 0));
      const from = Math.max(0, end - PAGE_SIZE);
      return Promise.resolve({ ...chatFrom(from), entries: talk.slice(from, end) });
    },
    cardPage: (_environmentId, pageId) => Promise.resolve(pages.get(pageId) ?? null),
    projectIcon: (_environmentId, projectId): Promise<ProjectIconAsset | null> => {
      const svg = FAKE_SVG_ICONS[projectId];
      if (!svg) return Promise.resolve(null);
      return Promise.resolve({
        bytes: Buffer.from(svg, "utf8"),
        contentType: "image/svg+xml; charset=utf-8",
      });
    },
    answer: (input) => once(input.requestId, () => close(input.key)),
    done: (key) => Promise.resolve(close(key)),
    updateCard: async (key, update) => {
      const card = cards.find((c) => c.key === key) ?? closed.get(key);
      if (!card) return { ok: false, reason: "gone", message: "Картку не знайдено." };
      const next = { ...card };
      if ("tierOverride" in update) next.tierOverride = update.tierOverride ?? undefined;
      else if (update.action === "seen") next.seenAt = Date.now();
      else if (update.action === "snooze") {
        const wakeMs = Date.parse(update.snoozedUntil);
        if (Number.isNaN(wakeMs) || wakeMs <= Date.now()) {
          return {
            ok: false,
            reason: "refused",
            message: "Обраний час уже минув. Обери інший час.",
          };
        }
        next.status = "aside";
        next.snoozedUntil = update.snoozedUntil;
        const delayMs = wakeMs - Date.now();
        if (delayMs > 0 && delayMs < 24 * 60 * 60 * 1_000) {
          later(delayMs, () => {
            cards = sortCardsCanonical(
              cards.map((entry) =>
                entry.key === key && entry.snoozedUntil === update.snoozedUntil
                  ? { ...entry, status: "open", snoozedUntil: null }
                  : entry,
              ),
            );
            emitState();
          });
        }
      } else if (update.action === "unsnooze") {
        next.status = "open";
        next.snoozedUntil = null;
      } else {
        next.status = update.action === "aside" ? "aside" : "open";
        if (update.action !== "aside") next.snoozedUntil = null;
      }
      next.bucket = cardBucketOf(next);
      closed.delete(key);
      cards = sortCardsCanonical([...cards.filter((c) => c.key !== key), next]);
      emitState();
      return { ok: true };
    },
    reopen: (input) => Promise.resolve(reopen(input)),
    send: (input) =>
      once(input.requestId, () => {
        const files = input.attachments?.length ?? 0;
        const hasFile = input.attachments?.some((item) => item.type === "file") ?? false;
        const text = [
          input.text.trim() ||
            (files > 0 ? (hasFile ? "Дивись вкладення." : "Дивись зображення.") : ""),
          ...(files > 0 ? [`_Вкладень: ${files}_`] : []),
        ]
          .filter(Boolean)
          .join("\n\n");
        talk = [
          ...talk,
          {
            id: input.requestId,
            at: new Date().toISOString(),
            from: "tao",
            text,
            pages: [],
            streaming: false,
          },
        ];
        running = true;
        activity = "Думає";
        emitChat();
        later(1200, reply);
        return { ok: true };
      }),
    replyThread: (input) => once(input.requestId, () => ({ ok: true })),
    uploadFile: async (input) => {
      let received = 0;
      for await (const chunk of input.body) {
        received += chunk.byteLength;
      }
      if (received !== input.sizeBytes) {
        return {
          ok: false,
          reason: "refused",
          message: `Отримано ${received} байт замість ${input.sizeBytes}.`,
        };
      }
      const extMatch = /\.([a-z0-9]{1,10})$/i.exec(input.name);
      const suffix = extMatch ? `-${extMatch[1]!.toLowerCase()}` : "-bin";
      return {
        ok: true,
        attachment: {
          type: "file",
          id: `pending-${NodeCrypto.randomUUID()}${suffix}`,
          name: input.name,
          mimeType: input.mimeType,
          sizeBytes: received,
        },
      };
    },
    findRemoteThreads: (words) =>
      Promise.resolve(
        [
          { threadId: "mcp:fake-plain", title: "Міграція черги листів", status: "waiting" },
          { threadId: "mcp:fake-disk", title: "Нагляд за cosmobox", status: "idle" },
        ]
          .filter(({ title }) =>
            words
              .toLowerCase()
              .split(/\s+/u)
              .some((word) => title.toLowerCase().includes(word)),
          )
          .map((thread) => ({ environmentId: BOX, updatedAt: ago(41), ...thread })),
      ),
    readRemoteThread: (_environmentId, _threadId, count) =>
      Promise.resolve(
        TALK.slice(-count).map(([from, text], index) => ({ at: ago(50 - index), from, text })),
      ),
    close: () => {
      timers.forEach((timer) => clearTimeout(timer));
      listeners.clear();
      return Promise.resolve();
    },
  };
}
