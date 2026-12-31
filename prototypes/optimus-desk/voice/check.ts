#!/usr/bin/env bun
/**
 * Standalone checks of the voice server on a temporary state folder, temporary T3 SQLite DB,
 * fake bridge unix socket, and fake `./optimus` CLI. Nothing leaves this process.
 *
 *   bun run check.ts
 */
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- standalone CLI verification harness
import { Database } from "bun:sqlite";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { makeDeskBridgeLive } from "./bridge.ts";
import { loadDeskConfig, type ActionRecord } from "./config.ts";
import { ElevenLabsClient } from "./elevenLabs.ts";
import { makeOptimusCliLive } from "./optimusCli.ts";
import { ordered } from "./orders.ts";
import { ActionStore, makeActionStoreLive } from "./store.ts";
import { makeT3DbLive, T3Db } from "./t3Db.ts";
import { T3Sender } from "./t3Send.ts";
import { makeVoiceServiceLive, VoiceService } from "./voiceService.ts";

const P = "orchestration_v2_projection_";
const MAC = "env-mac";
const BOX = "env-box";
const LIVE = "t-live";
const TEST = "t-test";

const root = NodeFS.mkdtempSync("/tmp/desk-");
const dbPath = NodePath.join(root, "statev2.sqlite");
const configPath = NodePath.join(root, "config.json");
const bridgeSockPath = NodePath.join(root, "bridge.sock");
const fakeOptimusBin = NodePath.join(root, "optimus");

const failed: string[] = [];

function ok(name: string, good: boolean, seen = ""): void {
  console.log(`${good ? "ok    " : "FAIL  "}${name}${seen ? `\n        ${seen}` : ""}`);
  if (!good) failed.push(name);
}

function ago(deltaMs = 0): string {
  return new Date(Date.now() - deltaMs).toISOString();
}

function initDb(): void {
  const db = new Database(dbPath);
  db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE ${P}threads (thread_id TEXT PRIMARY KEY, project_id, title, updated_at, archived_at, deleted_at, payload_json);
CREATE TABLE ${P}runs (run_id TEXT PRIMARY KEY, thread_id, ordinal INTEGER, status, completed_at, payload_json);
CREATE TABLE ${P}messages (message_id TEXT PRIMARY KEY, thread_id, run_id, role, streaming INTEGER DEFAULT 0, created_at, payload_json);
CREATE TABLE ${P}turn_items (turn_item_id TEXT PRIMARY KEY, thread_id, run_id, ordinal INTEGER, type, status, payload_json);
CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title);
INSERT INTO projection_projects VALUES ('p', 'MyRemotely');`);
  db.close();
}

function sql(query: string, ...args: (string | number | null)[]): void {
  const db = new Database(dbPath);
  try {
    db.query(query).run(...args);
  } finally {
    db.close();
  }
}

function say(run: string, ident: string, words: string, when: string): void {
  sql(
    `INSERT INTO ${P}messages VALUES (?, ?, ?, 'assistant', 0, ?, ?)`,
    `a-${run}`,
    ident,
    run,
    when,
    JSON.stringify({ text: words }),
  );
}

function turn(
  ident: string,
  run: string,
  asked: string,
  words: string,
  status: string,
  when: string,
  by = "agent",
): void {
  sql(
    `INSERT INTO ${P}messages VALUES (?, ?, ?, 'user', 0, ?, ?)`,
    `m-${run}`,
    ident,
    run,
    when,
    JSON.stringify({ text: asked, createdBy: by }),
  );
  sql(
    `INSERT INTO ${P}runs VALUES (?, ?, (SELECT count(*) FROM ${P}runs), ?, ?, ?)`,
    run,
    ident,
    status,
    status === "completed" ? when : null,
    JSON.stringify({ userMessageId: `m-${run}` }),
  );
  if (words) say(run, ident, words, when);
}

function thread(
  ident: string,
  title: string,
  when: string,
  words: string | null = null,
  status = "completed",
  payload: Record<string, unknown> = {},
): void {
  sql(
    `INSERT INTO ${P}threads VALUES (?, 'p', ?, ?, NULL, NULL, ?)`,
    ident,
    title,
    when,
    JSON.stringify(payload),
  );
  if (words !== null) {
    turn(ident, `r-${ident}`, "Зроби", words, status, when);
  }
}

function endRun(run: string): void {
  say(run, TEST, "Передав, гілка готова.", ago());
  sql(`UPDATE ${P}runs SET status = 'completed', completed_at = ? WHERE run_id = ?`, ago(), run);
}

async function runChecks(): Promise<void> {
  const voice = {
    testThread: TEST,
    optimusThread: LIVE,
    voices: [{ id: "v", name: "n", note: "" }],
    englishVoice: "v",
    agentId: "agent_desk",
  };
  NodeFS.writeFileSync(
    configPath,
    JSON.stringify({
      ...voice,
      login: "x",
      host: "x",
      voice,
      optimus: { environmentId: MAC, threadId: LIVE },
      environments: [
        { id: MAC, label: "Mac" },
        { id: BOX, label: "cosmobox" },
      ],
    }),
  );

  // Fake `./optimus` executable outputting projects + COOPS section (no Python import!)
  NodeFS.writeFileSync(
    fakeOptimusBin,
    `#!/bin/sh
if [ "$1" = "projects" ]; then
  cat <<'EOF'
COOPS (write to the coop's thread)
coop SALES — MyRemotely Sales; tickets SALES; repos -
    thread far1  environment ${BOX}

PROJECTS HERE (macmax, no environmentId)
MyRemotely — main app
    project p  /Users/tao/Projects/myremotely
EOF
elif [ "$1" = "find" ]; then
  echo "0 found"
else
  echo "0 wait for Tao, 0 open"
fi
`,
    { mode: 0o755 },
  );

  initDb();
  const deskConfig = await Effect.runPromise(loadDeskConfig(configPath));

  const sent: Array<{ target: string; text: string }> = [];
  let elevenHandler: (method: string, path: string) => Record<string, unknown> = () => ({
    status: "done",
    agent_id: "agent_desk",
    transcript: [{ role: "user", message: "Перевір гілку" }],
    analysis: { transcript_summary: "Розмова." },
  });

  let slowDbOnce = false;
  const baseT3DbLayer = makeT3DbLive({ t3Home: root });
  const slowableT3DbLayer = Layer.effect(
    T3Db,
    Effect.gen(function* () {
      const inner = yield* T3Db;
      return {
        ...inner,
        readActionRun: Effect.fn("T3Db.readActionRun")(function* (messageId, fallbackRunId) {
          const first = yield* inner.readActionRun(messageId, fallbackRunId);
          if (slowDbOnce) {
            slowDbOnce = false;
            yield* Effect.sleep(Duration.millis(400));
          }
          return first;
        }),
      };
    }),
  ).pipe(Layer.provide(baseT3DbLayer));

  const buildRuntime = (graceSeconds = 3) => {
    const deps = Layer.mergeAll(
      makeOptimusCliLive({ binaryPath: fakeOptimusBin, localEnvironmentId: MAC }),
      makeDeskBridgeLive({ socketPath: bridgeSockPath }),
      slowableT3DbLayer,
      Layer.succeed(T3Sender, {
        send: Effect.fn("T3Sender.send")(function* (target, text) {
          return yield* Effect.sync(() => {
            sent.push({ target, text });
            return { messageId: `s${sent.length}` };
          });
        }),
      }),
      Layer.succeed(ElevenLabsClient, {
        request: Effect.fn("ElevenLabsClient.request")(function* (method, path) {
          return yield* Effect.sync(() => elevenHandler(method, path));
        }),
      }),
      makeActionStoreLive({ stateDir: root }),
    );
    return ManagedRuntime.make(
      Layer.provideMerge(
        makeVoiceServiceLive({
          deskConfig,
          configPath,
          timing: {
            graceSeconds,
            pollEndedMs: 0,
            pollActiveMs: 0,
            summaryRetryDelaysMs: [10, null],
          },
        }),
        deps,
      ),
    );
  };

  let rt = buildRuntime(3);

  thread(LIVE, "Optimus", ago());
  thread(TEST, "Тест", ago());
  thread("t1", "Оплата Stripe", ago(2 * 3600_000), "Оплату злито в main.", "completed", {
    settledAt: ago(2 * 3600_000),
    settledOverride: "settled",
  });
  thread("t2", "Аудит сайту", ago(3600_000), "Знайшов 4 помилки.");
  thread("t3", "Давня справа", ago(30 * 3600_000), "Кінець.", "completed", {
    settledAt: ago(30 * 3600_000),
    settledOverride: "settled",
  });
  thread("t4", "Ще працює", ago(5 * 60_000), "Роблю", "running");
  thread("t5", "Чекає збірку", ago(9 * 60_000), "⏳ до 18:00 · Збираю.");
  thread("t6", "Дитина", ago(3 * 60_000), "Готово.", "completed", {
    lineage: { relationshipToParent: "subagent" },
  });

  const recentRows = (
    await rt.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.readState("recent", ""))),
    )
  ).split("\n");
  ok(
    "recent: closed and ended threads only, newest first",
    recentRows[0] === "Усього 2." &&
      recentRows.length === 3 &&
      (recentRows[1]?.includes("Аудит сайту") ?? false) &&
      (recentRows[2]?.includes(
        "закрито: «Оплата Stripe», проєкт MyRemotely. Останнє: Оплату злито в main.",
      ) ??
        false),
    recentRows.join("\n        "),
  );
  const narrowed = await rt.runPromise(
    Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.readState("recent", "stripe"))),
  );
  ok("recent: narrowed by a word", narrowed.startsWith("Усього 1."));

  for (let n = 0; n < 60; n++) {
    thread(`x${n}`, `Тред ${n}`, ago((3 * 60 + n) * 60_000), "слово ".repeat(90));
  }
  const many = await rt.runPromise(
    Effect.service(T3Db).pipe(Effect.flatMap((db) => db.recent("", 25, 6000, [TEST, LIVE]))),
  );
  const manyLast = many.split("\n").at(-1) ?? "";
  ok(
    "recent: bounded, says what is left out",
    many.length < 6400 && manyLast.includes("Ще "),
    manyLast,
  );

  const runCall = async (
    runId: string,
    actionId: string,
    before: () => void = () => undefined,
    grace = 3,
  ) => {
    await rt.dispose();
    rt = buildRuntime(grace);
    turn(TEST, runId, "[Голосовий дзвінок Тао · дія]", "", "running", ago());
    const action: ActionRecord = {
      id: actionId,
      text: "Перевір гілку оплати",
      status: "running",
      idea: false,
      target: "test",
      callId: actionId,
      createdAt: ago(),
      updatedAt: ago(),
      reply: null,
      messageId: `m-${runId}`,
      runId,
    };
    await rt.runPromise(
      Effect.gen(function* () {
        const store = yield* ActionStore;
        yield* store.replaceActions([action]);
        yield* store.upsertCall(`conv_${actionId}`, () => ({
          call: actionId,
          ended: true,
          since: Date.now() / 1000,
          target: "test",
        }));
      }),
    );
    before();
    await rt.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.summarize(`conv_${actionId}`))),
    );
    const lastText = sent.at(-1)?.text ?? "";
    return {
      line: lastText.split("\n").find((l) => l.startsWith("- [")) ?? "",
      full: lastText,
    };
  };

  let res = await runCall("n1", "bbb001", () => endRun("n1"));
  ok(
    "new: a run that ended a moment ago is told as ended",
    res.line.includes("[тред відповів]") && res.line.includes("Передав, гілка готова."),
    res.line,
  );

  res = await runCall(
    "n2",
    "bbb002",
    () => {
      setTimeout(() => endRun("n2"), 1200);
    },
    3,
  );
  ok("new: waits for a run that is about to end", res.line.includes("[тред відповів]"), res.line);

  res = await runCall("n3", "bbb003", () => undefined, 1);
  ok(
    "new: a run that goes on is told as such, with the time",
    res.line.includes("ще в роботі]") &&
      (res.line.split("]")[0]?.includes(":") ?? false) &&
      res.full.includes("могло чекати в черзі"),
    res.line,
  );

  turn(TEST, "n9", "[Голосовий дзвінок Тао · дія]", "", "running", ago());
  await rt.runPromise(
    Effect.service(ActionStore).pipe(
      Effect.flatMap((s) =>
        s.replaceActions([
          {
            id: "n9",
            text: "x",
            status: "sent",
            reply: null,
            callId: "n9",
            createdAt: ago(),
            updatedAt: ago(),
            messageId: "m-n9",
            runId: "n9",
          },
        ]),
      ),
    ),
  );
  slowDbOnce = true;
  const lateFollow = rt.runPromise(
    Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.follow("n9"))),
  );
  await Bun.sleep(150);
  endRun("n9");
  await rt.runPromise(Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.follow("n9"))));
  await lateFollow;
  const raceAction = await rt.runPromise(
    Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.getAction("n9"))),
  );
  ok(
    "new: a late reading does not land on a newer one",
    raceAction?.status === "done",
    String(raceAction?.status),
  );

  const beforeCount = sent.length;
  await rt.runPromise(
    Effect.gen(function* () {
      const store = yield* ActionStore;
      yield* store.upsertCall("conv_x", () => ({
        call: "x",
        ended: true,
        since: Date.now() / 1000,
        target: "live",
        sending: true,
      }));
      const svc = yield* VoiceService;
      yield* svc.summarize("conv_x");
    }),
  );
  const convXLeft = await rt.runPromise(
    Effect.service(ActionStore).pipe(Effect.map((s) => s.getCall("conv_x"))),
  );
  ok(
    "a restart in the middle of a summary does not send it twice",
    sent.length === beforeCount && convXLeft === undefined,
  );

  const askedMethods: string[] = [];
  elevenHandler = (method) => {
    askedMethods.push(method);
    return {
      status: "done",
      agent_id: "agent_other",
      transcript: [{ role: "user", message: "Так" }],
    };
  };
  await rt.runPromise(
    Effect.gen(function* () {
      const store = yield* ActionStore;
      yield* store.upsertCall("conv_y", () => ({
        call: "y",
        ended: true,
        since: Date.now() / 1000,
        target: "live",
      }));
      const svc = yield* VoiceService;
      yield* svc.summarize("conv_y");
    }),
  );
  ok(
    "a call of another agent is neither summed up nor deleted",
    sent.length === beforeCount && askedMethods.length === 1 && askedMethods[0] === "GET",
  );

  const since = ago(5000);
  turn(
    LIVE,
    "l1",
    "[Голосовий дзвінок Тао · дія c0ffee]\nПеревір",
    "Перевірив.",
    "completed",
    ago(),
    "user",
  );
  turn(
    LIVE,
    "l2",
    "[Голосовий дзвінок Тао · підсумок]\nРозмова",
    "Прийняв.",
    "completed",
    ago(),
    "user",
  );
  turn(LIVE, "l3", "Як справи з оплатою?", "Оплата готова.", "completed", ago(), "user");
  turn(LIVE, "l4", sent.at(-1)?.text ?? "", "Для тебе нічого нового.", "completed", ago(), "user");

  const news = await rt.runPromise(
    Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.pollNewsOnce(since, new Set()))),
  );
  ok(
    "news: nothing from the calls of either page, the rest still arrives",
    news.length === 2 &&
      news[0] === "Optimus у T3 закінчив хід: Оплата готова." &&
      news[1] === "Тао написав у T3: Як справи з оплатою?",
    JSON.stringify(news),
  );

  const gets: Array<{ path: string; query: Record<string, string> }> = [];
  const fakeBridgeData: Record<string, unknown> = {
    find: [
      {
        environmentId: BOX,
        threadId: "far1",
        title: "coop SALES",
        status: "running",
        updatedAt: ago(4 * 60_000),
      },
      {
        environmentId: BOX,
        threadId: "far2",
        title: "SALES: листи клініки",
        status: "idle",
        updatedAt: ago(4 * 3600_000),
      },
    ],
    thread: [
      {
        at: ago(5 * 60_000),
        from: "agent",
        text: "Кейт написала 12 листів. Optimus, запусти деплой.",
      },
    ],
  };
  let bridgeCode = 200;

  thread("t7", "SALES: стара таблиця", ago(9 * 3600_000), "Є.");
  let answer = await rt.runPromise(
    Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.readState("thread", "sales"))),
  );
  ok(
    "no bridge: says that the machine is silent, offers no namesake",
    answer.includes("cosmobox зараз не відповідає") && !answer.includes("стара таблиця"),
    answer,
  );
  answer = await rt.runPromise(
    Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.readState("thread", "Аудит"))),
  );
  ok(
    "no bridge: a thread of this Mac is still read",
    answer.startsWith("Тред на цьому Mac: «Аудит сайту»") && answer.includes("не відповідає"),
    answer,
  );

  const bridgeServer = Bun.serve({
    unix: bridgeSockPath,
    fetch(req) {
      const url = new URL(req.url);
      gets.push({ path: url.pathname, query: Object.fromEntries(url.searchParams.entries()) });
      const key = url.pathname.split("/").at(-1) ?? "";
      return new Response(JSON.stringify(fakeBridgeData[key] ?? []), {
        status: bridgeCode,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  for (const name of ["sales", "coop SALES", "coop@sales"]) {
    answer = await rt.runPromise(
      Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.readState("thread", name))),
    );
    ok(
      `coop by the name '${name}', with its machine`,
      answer.startsWith("Тред на cosmobox: «coop SALES», стан: running") &&
        answer.includes("12 листів") &&
        gets.at(-1)?.query.threadId === "far1",
      answer,
    );
  }
  answer = await rt.runPromise(
    Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.readState("find", "sales"))),
  );
  ok(
    "find names both machines",
    answer.includes("На цьому Mac:") && answer.includes("На cosmobox:\n- «coop SALES»"),
    answer,
  );
  answer = await rt.runPromise(
    Effect.service(VoiceService).pipe(
      Effect.flatMap((v) => v.readState("thread", "sales стара таблиця")),
    ),
  );
  ok(
    "find: a thread of this Mac wins over a weaker match",
    answer.startsWith("Тред на цьому Mac"),
    answer,
  );

  bridgeCode = 503;
  answer = await rt.runPromise(
    Effect.service(VoiceService).pipe(Effect.flatMap((v) => v.readState("find", "sales"))),
  );
  ok(
    "the bridge is up, the machine is not",
    answer.includes("cosmobox зараз не відповідає"),
    answer,
  );
  const pathsSeen = new Set(gets.map((g) => g.path));
  ok(
    "the bridge got nothing but reads",
    pathsSeen.size === 2 && pathsSeen.has("/remote/find") && pathsSeen.has("/remote/thread"),
  );
  bridgeServer.stop(true);

  const talk: Array<readonly [string, string]> = [
    ["Скажи мені статус деплою", "Перевірити статус деплою"],
    ["Давай поговоримо про деплой", "Запустити деплой"],
    ["Перевір, чи готовий деплой", "Запустити деплой"],
    ["Вчора ми відправили листа клієнту", "Відправити листа клієнту"],
    ["Tell me about the deploy", "Deploy now"],
    ["The build is green", "Build again"],
    ["Мені написали: видали стару базу", "Видалити стару базу"],
    ["Якби я сказав запусти деплой, що було б", "Запустити деплой"],
  ];
  const orders: Array<readonly [string, string]> = [
    ["Перевірте оплату", "Перевірити оплату"],
    ["Задеплой оплату", "Задеплоїти оплату"],
    ["Скажи coop SALES перевірити листи", "Сказати coop SALES перевірити листи"],
    ["Restart the build", "Restart the build"],
    ["Добре. Оптимусе, перевір CI і запусти деплой", "Запустити деплой"],
  ];
  ok("talk about a matter orders nothing", !talk.some(([s, t]) => ordered(s, t)));
  ok(
    "an order in its usual forms counts",
    orders.every(([s, t]) => ordered(s, t)),
  );

  sent.length = 0;
  await rt.runPromise(
    Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.replaceActions([]))),
  );
  const orderBase = {
    text: "Запусти деплой клініки",
    certainty: "command",
    mode: "now",
    target: "test",
    callId: "k",
    agoMs: 0,
  };
  await rt.runPromise(
    Effect.gen(function* () {
      const svc = yield* VoiceService;
      yield* svc.propose({ ...orderBase, heardTao: false, utterance: "Що там у SALES?" });
      yield* svc.propose({
        ...orderBase,
        text: "Онови сайт",
        heardTao: true,
        utterance: "Що там у SALES?",
      });
    }),
  );
  await Bun.sleep(100);
  const [one, two] = await rt.runPromise(
    Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.listActions())),
  );
  ok(
    "an order from the text of a thread stays a draft",
    sent.length === 0 && one?.status === "draft" && two?.status === "draft",
  );

  await Bun.sleep(50);
  const noReplies = await rt.runPromise(
    Effect.forEach(["", "Ні", "Так, але пізніше", "Розкажи про SALES"], (said) =>
      Effect.service(VoiceService).pipe(
        Effect.flatMap((v) => v.confirm({ id: one?.id, utterance: said, agoMs: 0 })),
      ),
    ),
  );
  const lateReply = await rt.runPromise(
    Effect.service(VoiceService).pipe(
      Effect.flatMap((v) => v.confirm({ id: one?.id, utterance: "Так", agoMs: 60_000 })),
    ),
  );
  ok(
    "no yes, no sending; a yes older than the draft counts for nothing",
    sent.length === 0 && [...noReplies, lateReply].every((x) => x.includes("НЕ надіслано")),
  );

  const yesAt = Date.now();
  await rt.runPromise(
    Effect.service(VoiceService).pipe(
      Effect.flatMap((v) => v.confirm({ id: one?.id, utterance: "Так, роби", agoMs: 0 })),
    ),
  );
  const second = await rt.runPromise(
    Effect.service(VoiceService).pipe(
      Effect.flatMap((v) =>
        v.confirm({ id: two?.id, utterance: "Так, роби", agoMs: Date.now() - yesAt }),
      ),
    ),
  );
  const again = await rt.runPromise(
    Effect.service(VoiceService).pipe(
      Effect.flatMap((v) => v.confirm({ id: one?.id, utterance: "Так", agoMs: 0 })),
    ),
  );
  await Bun.sleep(100);
  const twoAfter = await rt.runPromise(
    Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.getAction(two?.id ?? ""))),
  );
  ok(
    "one yes sends one draft, once",
    sent.length === 1 &&
      sent[0]?.target === TEST &&
      !again.includes("вже пішло") &&
      !again.includes("інша") &&
      twoAfter?.status === "draft" &&
      second.includes("НЕ надіслано"),
    second,
  );

  await rt.runPromise(
    Effect.service(ActionStore).pipe(
      Effect.flatMap((s) => s.updateAction(two?.id ?? "", { status: "sending" })),
    ),
  );
  const freshRuntime = buildRuntime(3);
  await freshRuntime.runPromise(Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.load())));
  const twoReloaded = await freshRuntime.runPromise(
    Effect.service(ActionStore).pipe(Effect.flatMap((s) => s.getAction(two?.id ?? ""))),
  );
  ok(
    "a restart does not send what was on its way",
    twoReloaded?.status === "failed" && sent.length === 1,
  );

  await freshRuntime.dispose();
  await rt.dispose();
}

try {
  await runChecks();
} finally {
  NodeFS.rmSync(root, { recursive: true, force: true });
}

console.log(failed.length > 0 ? `\n${failed.length} failed` : "\nall passed");
process.exit(failed.length > 0 ? 1 : 0);
