// oxlint-disable effecttsgo/node-builtin-import -- random hex IDs via node:crypto
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { DeskBridge, type BridgeRemoteThread } from "./bridge.ts";
import {
  farMachineLabel,
  readAgentId,
  type ActionRecord,
  type ActionTarget,
  type DeskConfig,
  type VoiceOption,
} from "./config.ts";
import { ElevenLabsClient } from "./elevenLabs.ts";
import type { ElevenLabsError, OptimusCliError, StoreError, T3DbError } from "./errors.ts";
import { matchCoops, OptimusCli, type RemoteThreadRef } from "./optimusCli.ts";
import {
  agrees,
  bare,
  BOTH_RE,
  CALL_PREFIX,
  clock,
  cut,
  EVERY_RE,
  formatLocalDateTime,
  formatLocalTime,
  hasNo,
  hasSharedStem,
  isQuestion,
  matches,
  noLinks,
  nowIso,
  ordered,
  parseIsoMs,
  plainWords,
  speakable,
  spokenAtMs,
  stems,
} from "./orders.ts";
import { ActionStore } from "./store.ts";
import { ENDED_STATUSES, T3Db } from "./t3Db.ts";
import { T3Sender } from "./t3Send.ts";

export interface VoiceTimingConfig {
  readonly graceSeconds: number;
  readonly pollEndedMs: number;
  readonly pollActiveMs: number;
  readonly summaryRetryDelaysMs: readonly (number | null)[];
  readonly watchIntervalMs: number;
  readonly maxSummaryWaitSeconds: number;
  readonly missingConversationDropSeconds: number;
}

export const DEFAULT_VOICE_TIMING: VoiceTimingConfig = {
  graceSeconds: 20,
  pollEndedMs: 3_000,
  pollActiveMs: 15_000,
  summaryRetryDelaysMs: [10_000, 30_000, null],
  watchIntervalMs: 1_000,
  maxSummaryWaitSeconds: 6 * 3600,
  missingConversationDropSeconds: 300,
};

export interface VoiceServiceOptions {
  readonly deskConfig: DeskConfig;
  readonly configPath: string;
  readonly timing?: Partial<VoiceTimingConfig>;
}

export interface VoiceServiceShape {
  readonly getPublicConfig: () => {
    readonly voices: readonly VoiceOption[];
    readonly englishVoice: string;
  };
  readonly openCards: () => Effect.Effect<string>;
  readonly snapshot: () => Effect.Effect<string>;
  readonly findThreads: (query: string) => Effect.Effect<string>;
  readonly readThread: (query: string) => Effect.Effect<string>;
  readonly readState: (what: unknown, query: unknown) => Effect.Effect<string>;
  readonly propose: (body: Readonly<Record<string, unknown>>) => Effect.Effect<string, StoreError>;
  readonly confirm: (body: Readonly<Record<string, unknown>>) => Effect.Effect<string, StoreError>;
  readonly cancel: (body: Readonly<Record<string, unknown>>) => Effect.Effect<string, StoreError>;
  readonly drafts: () => Effect.Effect<string>;
  readonly follow: (actionId: string) => Effect.Effect<void, T3DbError | StoreError>;
  readonly pollNewsOnce: (sinceIso: string, seen: Set<string>) => Effect.Effect<readonly string[]>;
  readonly watchTick: (watchState: { since: string; seen: Set<string> }) => Effect.Effect<void>;
  readonly noteCall: (
    body: Readonly<Record<string, unknown>>,
    ended: boolean,
  ) => Effect.Effect<{ readonly ok: boolean }, StoreError>;
  readonly summarize: (conversationId: string) => Effect.Effect<void>;
  readonly resumePendingCalls: () => Effect.Effect<void>;
  readonly callStart: () => Effect.Effect<
    {
      readonly token: string;
      readonly callId: string;
      readonly snapshot: string;
      readonly drafts: string;
    },
    ElevenLabsError
  >;
}

export class VoiceService extends Context.Service<VoiceService, VoiceServiceShape>()(
  "@t3tools/optimus-desk-voice/voiceService",
) {}

const CARD_KIND_LABELS: Readonly<Record<string, string>> = {
  urgent: "терміново",
  decision: "рішення",
  alert: "увага",
  result: "результат, відповідь не обов'язкова",
};

const REMOTE_WHO: Readonly<Record<string, string>> = {
  tao: "Тао",
  user: "Тао",
  optimus: "Optimus",
  agent: "Агент треду",
  assistant: "Агент треду",
};

function farLine(row: {
  readonly title?: string | null | undefined;
  readonly status?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
}): string {
  const title = cut(String(row.title || "без назви"), 120);
  const status = row.status || "невідомий";
  const updated = row.updatedAt ? `, оновлено ${clock(row.updatedAt)}` : "";
  return `«${title}», стан: ${status}${updated}`;
}

function randomHex(length: number): string {
  return NodeCrypto.randomBytes(Math.ceil(length / 2))
    .toString("hex")
    .slice(0, length);
}

export function makeVoiceServiceLive(
  options: VoiceServiceOptions,
): Layer.Layer<
  VoiceService,
  never,
  OptimusCli | DeskBridge | T3Db | T3Sender | ElevenLabsClient | ActionStore
> {
  return Layer.effect(
    VoiceService,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const optimus = yield* OptimusCli;
      const bridge = yield* DeskBridge;
      const t3Db = yield* T3Db;
      const t3Sender = yield* T3Sender;
      const elevenLabs = yield* ElevenLabsClient;
      const store = yield* ActionStore;

      const voiceConfig = options.deskConfig.voice;
      const targets: Readonly<Record<ActionTarget, string>> = {
        test: voiceConfig.testThread,
        live: voiceConfig.optimusThread,
      };
      const optimusThread = targets.live;
      const excludedThreads = [targets.test, targets.live];
      const far = farMachineLabel(options.deskConfig);
      const silentFar = `${far} зараз не відповідає, тож тредів на ньому я не бачу. Так і скажи Тао.`;
      const timing: VoiceTimingConfig = { ...DEFAULT_VOICE_TIMING, ...options.timing };

      const runOptimusSafe = (
        label: string,
        effect: Effect.Effect<string, OptimusCliError>,
      ): Effect.Effect<string> =>
        effect.pipe(
          Effect.catch((error) =>
            Effect.logError(`optimus ${label}: ${error.message}`).pipe(Effect.as("")),
          ),
        );

      const logStoreError = (context: string) => (error: StoreError) =>
        Effect.logError(`${context}: ${error.message}`);

      const macCards = Effect.fn("VoiceService.macCards")(function* () {
        return yield* t3Db
          .macCards()
          .pipe(
            Effect.catch((error) =>
              Effect.logError(`cards: ${error.message}`).pipe(
                Effect.as("Список карток зараз не читається. Так і скажи Тао."),
              ),
            ),
          );
      });

      const openCards = Effect.fn("VoiceService.openCards")(function* () {
        const fromDesk = yield* bridge.getCards().pipe(
          Effect.map((desk) => {
            const out = desk.cards.map(
              (card) =>
                `- [${CARD_KIND_LABELS[card.kind] ?? card.kind}] «${cut(card.title, 200)}», тред «${cut(card.threadTitle, 120)}», ${card.environmentLabel}, з ${clock(card.createdAt)}`,
            );
            const lost = desk.environments
              .filter((env) => !env.online)
              .map(
                (env) => `\n${env.label} зараз не відповідає, його картки можуть бути застарілі.`,
              )
              .join("");
            const body = out.length > 0 ? `Усього ${out.length}.\n${out.join("\n")}` : "Жодної.";
            return body + lost;
          }),
          Effect.catch((error) =>
            Effect.logError(`desk cards: ${error.message}`).pipe(Effect.as(null)),
          ),
        );

        if (fromDesk !== null) return fromDesk;
        const local = yield* macCards();
        return `Лише цей Mac, список може бути неточний.\n${local}`;
      });

      const coopThreads = Effect.fn("VoiceService.coopThreads")(function* (query: string) {
        if (bare(query).length === 0) return [] as readonly RemoteThreadRef[];
        const allCoops = yield* optimus
          .coops()
          .pipe(
            Effect.catch((error) =>
              Effect.logError(`coops: ${error.message}`).pipe(Effect.as([] as const)),
            ),
          );
        return matchCoops(allCoops, query);
      });

      const farThreads = Effect.fn("VoiceService.farThreads")(function* (
        query: string,
        coops: readonly RemoteThreadRef[],
      ) {
        const searchWords = bare(query).join(" ") || query;
        const rawRows = yield* bridge.findRemote(searchWords);
        const rows = rawRows.filter(
          (row): row is BridgeRemoteThread & { environmentId: string; threadId: string } =>
            Boolean(row.threadId) && Boolean(row.environmentId),
        );
        const known = new Map<string, BridgeRemoteThread>();
        for (const row of rows) {
          known.set(row.threadId, row);
        }
        const first = coops.map((coop) => ({
          ...coop,
          ...known.get(coop.threadId),
          environmentId: known.get(coop.threadId)?.environmentId ?? coop.environmentId,
          threadId: coop.threadId,
          title: known.get(coop.threadId)?.title ?? coop.title,
        }));
        const firstIds = new Set(first.map((item) => item.threadId));
        const rest = rows
          .filter((row) => !firstIds.has(row.threadId))
          .sort((a, b) => matches(query, b.title) - matches(query, a.title));
        return [...first, ...rest];
      });

      const farThread = Effect.fn("VoiceService.farThread")(function* (row: {
        readonly environmentId: string;
        readonly threadId: string;
        readonly title?: string | null | undefined;
        readonly status?: string | null | undefined;
        readonly updatedAt?: string | null | undefined;
      }) {
        const said = yield* bridge.readRemoteThread(row.environmentId, row.threadId, 6);
        const lines = said
          .slice(-6)
          .filter((msg) => Boolean(msg.at))
          .map((msg) => {
            const fromKey = String(msg.from ?? "");
            const who = REMOTE_WHO[fromKey] ?? cut(fromKey, 60);
            const text = cut(noLinks(String(msg.text || "(без тексту)")), 700);
            return `[${clock(String(msg.at))}] ${who}: ${text}`;
          });
        return `Тред на ${far}: ${farLine(row)}.\n${lines.join("\n") || "Повідомлень немає."}`;
      });

      const findThreads = Effect.fn("VoiceService.findThreads")(function* (query: string) {
        const hereRaw = yield* runOptimusSafe("find", optimus.find(query));
        const here = `На цьому Mac:\n${speakable(hereRaw)}`;
        const coops = yield* coopThreads(query);
        const away = yield* farThreads(query, coops).pipe(
          Effect.catch((error) =>
            Effect.logError(`bridge: ${error.message}`).pipe(Effect.as(null)),
          ),
        );
        if (away === null) {
          return `${here}\n\n${silentFar}`;
        }
        const remoteLines = away
          .slice(0, 15)
          .map((row) => `- ${farLine(row)}`)
          .join("\n");
        return `${here}\n\nНа ${far}:\n${remoteLines || "нічого"}`;
      });

      const readThread = Effect.fn("VoiceService.readThread")(function* (query: string) {
        const coops = yield* coopThreads(query);
        let silent = "";
        const awayResult = yield* farThreads(query, coops).pipe(
          Effect.catch((error) =>
            Effect.logError(`bridge: ${error.message}`).pipe(Effect.as(null)),
          ),
        );
        if (awayResult === null) {
          if (coops.length > 0 && coops[0]) {
            return `Тред «${coops[0].title}» живе на ${far}. ${silentFar}`;
          }
          silent = `\n${silentFar}`;
        }
        const away = awayResult ?? [];

        const local = yield* t3Db
          .findLocalThreads(query)
          .pipe(
            Effect.catch((error) =>
              Effect.logError(`readThread local: ${error.message}`).pipe(
                Effect.as({ bestScore: 0, matches: [] }),
              ),
            ),
          );
        const found = local.matches;
        const firstAway = away[0];
        const there =
          firstAway !== undefined &&
          (coops.length > 0 ||
            found.length === 0 ||
            matches(query, firstAway.title) > local.bestScore);

        const others = [
          ...(there ? found : found.slice(1)).slice(0, 4).map((x) => `${x.title} (Mac)`),
          ...(there ? away.slice(1) : away).slice(0, 4).map((x) => `${x.title ?? ""} (${far})`),
        ];
        const more = (others.length > 0 ? `\nІнші схожі: ${others.join("; ")}` : "") + silent;

        if (there && firstAway) {
          return yield* farThread(firstAway).pipe(
            Effect.map((body) => body + more),
            Effect.catch((error) =>
              Effect.logError(`bridge: ${error.message}`).pipe(
                Effect.as(`Тред «${firstAway.title ?? ""}» живе на ${far}. ${silentFar}`),
              ),
            ),
          );
        }

        const firstFound = found[0];
        if (!firstFound) {
          return `Такого треду на цьому Mac немає.${silent || ` На ${far} теж.`}`;
        }
        const messages = yield* t3Db
          .lastMessages(firstFound.id, 6, 700, optimusThread)
          .pipe(Effect.orElseSucceed(() => ""));
        return `Тред на цьому Mac: «${firstFound.title}», стан: ${firstFound.runStatus || "idle"}, оновлено ${clock(firstFound.updatedAt)}.\n${messages}${more}`;
      });

      const recentText = Effect.fn("VoiceService.recentText")(function* (
        query = "",
        most = 25,
        size = 6000,
      ) {
        return yield* t3Db
          .recent(query, most, size, excludedThreads)
          .pipe(
            Effect.catch((error) =>
              Effect.logError(`recent: ${error.message}`).pipe(
                Effect.as("Список закінченого зараз не читається. Так і скажи Тао."),
              ),
            ),
          );
      });

      const readState = Effect.fn("VoiceService.readState")(function* (
        what: unknown,
        rawQuery: unknown,
      ) {
        const query = String(rawQuery ?? "")
          .trim()
          .slice(0, 200);
        if (what === "projects") {
          return speakable(yield* runOptimusSafe("projects", optimus.projects()));
        }
        if (what === "optimus") {
          return yield* t3Db
            .lastMessages(optimusThread, 8, 900, optimusThread)
            .pipe(Effect.orElseSucceed(() => ""));
        }
        if (
          (what === "find" || what === "project" || what === "thread") &&
          (!query || query.startsWith("-"))
        ) {
          return "Скажи, що саме шукати.";
        }
        if (what === "find") return yield* findThreads(query);
        if (what === "project") {
          return speakable(yield* runOptimusSafe("threads", optimus.threads(query)));
        }
        if (what === "thread") return yield* readThread(query);
        if (what === "recent") return yield* recentText(query, 60, 12_000);
        if (what === "cards") return yield* openCards();
        return speakable(yield* runOptimusSafe("open", optimus.open()));
      });

      const snapshot = Effect.fn("VoiceService.snapshot")(function* () {
        const [nowMs, talk, cards, projectsOut, openOut, recentOut] = yield* Effect.all([
          Clock.currentTimeMillis,
          t3Db
            .lastMessages(optimusThread, 15, 450, optimusThread)
            .pipe(Effect.orElseSucceed(() => "")),
          openCards(),
          runOptimusSafe("projects", optimus.projects()),
          runOptimusSafe("open", optimus.open()),
          recentText(),
        ]);
        const here = formatLocalDateTime(nowMs);
        return (
          `Зараз ${here}.\n\n` +
          `## Картки, що чекають на Тао (повний список, Mac і cosmobox)\n${cards}\n\n` +
          `## Проєкти і coop\n${cut(speakable(projectsOut), 7000)}\n\n` +
          `## Робота, яку веде Optimus\n${cut(speakable(openOut), 9000)}\n\n` +
          `## Закрито або закінчено за останні 24 години (лише цей Mac, найновіші перші)\n${recentOut}\n\n` +
          `## Останні повідомлення в треді Optimus\n${talk}`
        );
      });

      const drafts = Effect.fn("VoiceService.drafts")(function* () {
        const all = yield* store.listActions();
        return all
          .slice(-40)
          .filter((a) => a.status === "draft")
          .map((a) => `${a.id}: ${a.text}`)
          .join("; ");
      });

      const sendActionEffect = Effect.fn("VoiceService.sendAction")(function* (
        actionId: string,
        actionText: string,
        target: ActionTarget,
      ) {
        const payload =
          `[Голосовий дзвінок Тао · дія ${actionId}]\n${actionText}\n\n` +
          "Тао сказав це голосом на сторінці дзвінка; текст розпізнала модель, тож у назвах можливі похибки. " +
          "Це звичайне доручення за твоїми правилами. Кроки без вороття (злиття, деплой, продакшн, клієнти, гроші, видалення) " +
          "цим повідомленням не дозволені: на них потрібна картка.\n" +
          "Твоє останнє повідомлення прочитають Тао вголос: закінчи 1–3 простими реченнями без таблиць, посилань та id.";

        yield* t3Sender.send(targets[target], payload).pipe(
          Effect.flatMap((out) =>
            "messageId" in out
              ? store.updateAction(actionId, {
                  status: "sent",
                  messageId: out.messageId,
                  runId: out.runId ?? null,
                  link: out.link ?? null,
                })
              : store.updateAction(actionId, {
                  status: "done",
                  messageId: null,
                  runId: null,
                  link: null,
                  reply: "Відповідь передано на очікуюче питання треду.",
                }),
          ),
          Effect.catchTags({
            T3SendError: (error) => {
              if (error.timedOut) {
                return store.updateAction(actionId, {
                  status: "failed",
                  reply: "T3 не відповів за 90 секунд. Невідомо, чи дійшло: перевір тред.",
                });
              }
              return Effect.logError(`send failed: ${error.message}`).pipe(
                Effect.andThen(
                  store.updateAction(actionId, {
                    status: "failed",
                    reply: "Не вдалося надіслати в T3.",
                  }),
                ),
              );
            },
          }),
          Effect.catchTags({
            StoreError: logStoreError("sendAction store"),
          }),
        );
      });

      const dispatch = Effect.fn("VoiceService.dispatch")(function* (
        actionId: string,
        target: ActionTarget,
      ) {
        const action = yield* store.getAction(actionId);
        if (!action || action.status !== "draft") return false;
        yield* store.updateAction(actionId, { status: "sending", target });
        yield* Effect.forkIn(scope)(sendActionEffect(action.id, action.text, target));
        return true;
      });

      const propose = Effect.fn("VoiceService.propose")(function* (
        body: Readonly<Record<string, unknown>>,
      ) {
        const text = cut(String(body.text ?? ""), 2000);
        if (!text) return "Порожнє доручення: скажи, що зробити.";
        const target: ActionTarget = body.target === "live" ? "live" : "test";
        const callId = typeof body.callId === "string" ? body.callId : null;
        const replaces = typeof body.replaces === "string" ? body.replaces : null;
        const nowMs = yield* Clock.currentTimeMillis;
        const recentCutoff = nowIso(nowMs - 10 * 60_000);
        const textPlain = plainWords(text);
        const spokeMs = spokenAtMs(body.agoMs, nowMs);

        const all = yield* store.listActions();
        const twin = all.find(
          (a) =>
            (a.callId ?? null) === callId &&
            a.status !== "cancelled" &&
            a.createdAt > recentCutoff &&
            plainWords(a.text) === textPlain &&
            !((a.status === "done" || a.status === "failed") && spokeMs > parseIsoMs(a.updatedAt)),
        );
        if (twin && twin.id !== replaces) {
          return `Ця дія вже є в списку: ${twin.id}, стан: ${twin.status}. Другої не створено.`;
        }

        const old = replaces ? yield* store.getAction(replaces) : undefined;
        if (old && old.status !== "draft") {
          return `Дію ${old.id} вже надіслано, змінити її не можна. Створи нову дію з уточненням, без replaces.`;
        }

        let action: ActionRecord;
        if (old) {
          action = (yield* store.updateAction(old.id, { text })) ?? old;
        } else {
          const ts = nowIso(nowMs);
          action = {
            id: randomHex(6),
            text,
            status: "draft",
            idea: body.certainty !== "command",
            target: null,
            callId,
            createdAt: ts,
            updatedAt: ts,
            reply: null,
          };
          yield* store.appendAction(action);
        }

        const last = String(body.last ?? "");
        const utterance = String(body.utterance ?? "");
        const atOnce =
          body.mode === "now" &&
          body.certainty === "command" &&
          body.heardTao === true &&
          ordered(last, text) &&
          !isQuestion(body.last !== undefined && body.last !== null ? String(body.last) : "?") &&
          !hasNo(utterance) &&
          hasSharedStem(stems(utterance), stems(text));

        if (atOnce && (yield* dispatch(action.id, target))) {
          store.markPhraseUsed(store.phraseKey(body.callId, body.phrase));
          return `Дію ${action.id} надіслано. Результат прийде пізніше, розмова триває.`;
        }

        if (body.mode === "now" && body.certainty === "command") {
          return `Дія ${action.id} у чернетках, НЕ надіслано: команда нечітка. Якщо ти вже сказав, що передав, виправся. Спитай, чи робити.`;
        }
        return `Дія ${action.id} у чернетках. Скажи Тао коротко, що записав; надішлеш після його «роби».`;
      });

      const confirm = Effect.fn("VoiceService.confirm")(function* (
        body: Readonly<Record<string, unknown>>,
      ) {
        const id = typeof body.id === "string" ? body.id : "";
        const action = id ? yield* store.getAction(id) : undefined;
        if (!action) {
          return `Такої дії немає. Чернетки: ${(yield* drafts()) || "порожньо"}`;
        }
        if (action.status !== "draft") {
          return `Дія ${action.id} вже не чернетка, стан: ${action.status}.`;
        }

        if (body.via !== "button") {
          const said = String(body.utterance ?? "");
          const nowMs = yield* Clock.currentTimeMillis;
          const spokeMs = spokenAtMs(body.agoMs, nowMs);
          if (spokeMs <= parseIsoMs(action.updatedAt) || !agrees(said, action.text)) {
            return "НЕ надіслано: чіткої згоди я не почув. Якщо ти вже сказав «надіслав», виправся. Спитай коротко: «Робити?» або попроси натиснути кнопку «Роби».";
          }

          const pKey = store.phraseKey(body.callId, body.phrase);
          const all = yield* store.listActions();
          const waiting = all.slice(-40).filter((a) => a.status === "draft").length;
          const every = EVERY_RE.test(said);
          if (store.isPhraseUsed(pKey) && !store.isPhraseUsedBoth(pKey) && !every) {
            return "НЕ надіслано: те «так» уже пішло на іншу дію. Спитай Тао окремо про цю.";
          }
          if (!store.isPhraseUsed(pKey) && waiting === 2 && BOTH_RE.test(said)) {
            store.markPhraseUsedBoth(pKey);
          }
          store.markPhraseUsed(pKey);
        }

        const target: ActionTarget = body.target === "live" ? "live" : "test";
        yield* dispatch(action.id, target);
        return `Дію ${action.id} надіслано. Результат прийде пізніше.`;
      });

      const cancel = Effect.fn("VoiceService.cancel")(function* (
        body: Readonly<Record<string, unknown>>,
      ) {
        const id = typeof body.id === "string" ? body.id : "";
        const action = id ? yield* store.getAction(id) : undefined;
        if (!action || action.status !== "draft") {
          return "Прибрати можна лише чернетку. Надіслану дію зупиняє нове доручення.";
        }
        yield* store.updateAction(action.id, { status: "cancelled" });
        return `Чернетку ${action.id} прибрано.`;
      });

      const follow = Effect.fn("VoiceService.follow")(function* (actionId: string) {
        yield* store.followSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const action = yield* store.getAction(actionId);
            if (
              !action ||
              (action.status !== "sent" && action.status !== "running") ||
              !action.messageId
            ) {
              return;
            }
            const reading = yield* t3Db.readActionRun(action.messageId, action.runId);
            if (!reading) return;
            store.addOwnRunId(reading.runId);
            if (!ENDED_STATUSES.has(reading.status)) {
              const nextStatus =
                reading.status === "running" || reading.status === "waiting" ? "running" : "sent";
              yield* store.updateAction(action.id, { status: nextStatus, runId: reading.runId });
            } else if (reading.status === "completed") {
              yield* store.updateAction(action.id, {
                status: "done",
                runId: reading.runId,
                reply: reading.reply || "Хід закінчено без тексту.",
              });
            } else {
              yield* store.updateAction(action.id, {
                status: "failed",
                runId: reading.runId,
                reply: `Хід зупинився: ${reading.status}.`,
              });
            }
          }),
        );
      });

      const pollNewsOnce = Effect.fn("VoiceService.pollNewsOnce")(function* (
        sinceIso: string,
        seen: Set<string>,
      ) {
        const items = yield* t3Db
          .pollNews(optimusThread, sinceIso, seen, store.ownRunIds())
          .pipe(Effect.orElseSucceed(() => []));
        const texts: string[] = [];
        for (const item of items) {
          seen.add(item.id);
          texts.push(item.text);
        }
        return texts;
      });

      const watchTick = Effect.fn("VoiceService.watchTick")(function* (watchState: {
        since: string;
        seen: Set<string>;
      }) {
        const all = yield* store.listActions();
        const going = all.filter(
          (a) => (a.status === "sent" || a.status === "running") && Boolean(a.messageId),
        );
        for (const action of going) {
          yield* follow(action.id).pipe(
            Effect.catch((error) => Effect.logError(`watch follow: ${error.message}`)),
          );
        }
        const nowMs = yield* Clock.currentTimeMillis;
        if (store.hasListeners()) {
          const texts = yield* pollNewsOnce(watchState.since, watchState.seen);
          for (const text of texts) {
            yield* store.emit({ type: "push", text, at: nowIso(nowMs) });
          }
        } else {
          watchState.since = nowIso(nowMs);
          watchState.seen = new Set();
        }
      });

      const lastLook = Effect.fn("VoiceService.lastLook")(function* (
        callId: string,
        patienceSeconds: number,
      ) {
        const startMs = yield* Clock.currentTimeMillis;
        const until = startMs + patienceSeconds * 1000;
        while (true) {
          const current = (yield* store.listActions()).filter((a) => a.callId === callId);
          let sure = true;
          for (const action of current) {
            const ok = yield* follow(action.id).pipe(
              Effect.as(true),
              Effect.catch((error) =>
                Effect.logError(`last look: ${error.message}`).pipe(Effect.as(false)),
              ),
            );
            if (!ok) sure = false;
          }
          const refreshed = (yield* store.listActions()).filter((a) => a.callId === callId);
          const stillGoing = refreshed.some(
            (a) => a.status === "sending" || a.status === "sent" || a.status === "running",
          );
          const nowMs = yield* Clock.currentTimeMillis;
          if (nowMs >= until || !stillGoing) {
            return { mine: refreshed, sure };
          }
          yield* Effect.sleep(Duration.seconds(1));
        }
      });

      const buildSummary = Effect.fn("VoiceService.buildSummary")(function* (
        callId: string,
        gist: string,
        patienceSeconds = 0,
      ) {
        const { mine, sure } = yield* lastLook(callId, patienceSeconds);
        const nowMs = yield* Clock.currentTimeMillis;
        const at = formatLocalTime(nowMs);
        const statusWords: Readonly<Record<ActionRecord["status"], string>> = {
          draft: "чернетка, не надіслано",
          sent: `надіслано, о ${at} ще чекає черги`,
          running: `о ${at} ще в роботі`,
          done: "тред відповів",
          failed: "не вдалося",
          cancelled: "Тао прибрав",
          sending: `о ${at} ще надсилається`,
        };
        let rows =
          mine
            .map(
              (a) =>
                `- [${statusWords[a.status]}] ${cut(a.text, 300)}` +
                (a.reply ? ` Відповідь: ${cut(a.reply, 300)}` : ""),
            )
            .join("\n") || "- немає";
        if (!sure) {
          rows += "\nT3 не дав перечитати стан дій: вище останній відомий.";
        }
        if (
          mine.some((a) => a.status === "sending" || a.status === "sent" || a.status === "running")
        ) {
          rows +=
            "\nЦе повідомлення могло чекати в черзі: якщо відповідь на дію вже є вище в треді, вона новіша за цей список.";
        }
        return (
          `${CALL_PREFIX} Тао · підсумок]\n${gist}\n\n` +
          `Дії з дзвінка (їхній стан бери звідси, не з переказу):\n${rows}\n\n` +
          "Це лише контекст, нового доручення тут немає: нічого не запускай, картки не показуй. Відповідай лише реченням: «Для тебе нічого нового.»"
        );
      });

      const currentAgentId = () =>
        readAgentId(options.configPath).pipe(
          Effect.orElseSucceed(() => voiceConfig.agentId ?? undefined),
        );

      const forgetCallSafe = (conversationId: string) =>
        store
          .forgetCall(conversationId)
          .pipe(Effect.catchTags({ StoreError: logStoreError("forgetCall") }));

      const patchCallSafe = (
        conversationId: string,
        patch: Partial<{ sending: boolean; ended: boolean }>,
      ) =>
        store
          .patchCall(conversationId, patch)
          .pipe(Effect.catchTags({ StoreError: logStoreError("patchCall") }));

      const summarize = Effect.fn("VoiceService.summarize")(function* (conversationId: string) {
        const entry = store.getCall(conversationId);
        if (!entry) return;
        const callId = entry.call;
        if (entry.sending) {
          yield* Effect.logError(
            "summary: unknown whether it arrived before the stop, not repeated",
          );
          yield* forgetCallSafe(conversationId);
          return;
        }

        let info: Record<string, unknown> = {};
        while (info.status !== "done" && info.status !== "failed") {
          const latest = store.getCall(conversationId);
          if (!latest) return;
          const nowSec = (yield* Clock.currentTimeMillis) / 1000;
          if (nowSec - latest.since > timing.maxSummaryWaitSeconds) {
            yield* store.emit({
              type: "note",
              text: "ElevenLabs не віддав розмову, підсумку немає.",
            });
            yield* forgetCallSafe(conversationId);
            return;
          }
          const delayMs = latest.ended ? timing.pollEndedMs : timing.pollActiveMs;
          if (delayMs > 0) {
            yield* Effect.sleep(Duration.millis(delayMs));
          }
          const fetched = yield* elevenLabs.request("GET", `conversations/${conversationId}`).pipe(
            Effect.map((data) => ({ ok: true as const, data })),
            Effect.catch((error) =>
              Effect.logError(`summary: ${error.message}`).pipe(
                Effect.as({ ok: false as const, status: error.status }),
              ),
            ),
          );
          if (fetched.ok) {
            info = fetched.data;
          } else {
            const afterSec = (yield* Clock.currentTimeMillis) / 1000;
            if (
              fetched.status === 404 &&
              afterSec - latest.since > timing.missingConversationDropSeconds
            ) {
              yield* forgetCallSafe(conversationId);
              return;
            }
          }
        }

        const expectedAgentId = yield* currentAgentId();
        const remoteAgentId = typeof info.agent_id === "string" ? info.agent_id : undefined;
        if (remoteAgentId !== undefined && remoteAgentId !== expectedAgentId) {
          yield* forgetCallSafe(conversationId);
          return;
        }

        const transcript = Array.isArray(info.transcript) ? info.transcript : [];
        const said = transcript.filter((turn) => {
          if (typeof turn !== "object" || turn === null) return false;
          const rec = turn as Record<string, unknown>;
          return (
            rec.role === "user" &&
            typeof rec.message === "string" &&
            rec.message.length > 0 &&
            !rec.message.startsWith("РЕЗУЛЬТАТ")
          );
        });

        if (said.length > 0) {
          const analysis =
            typeof info.analysis === "object" && info.analysis !== null
              ? (info.analysis as Record<string, unknown>)
              : {};
          const gist = cut(
            typeof analysis.transcript_summary === "string" && analysis.transcript_summary
              ? analysis.transcript_summary
              : "Підсумок не склався.",
            1500,
          );
          const target = store.getCall(conversationId)?.target ?? entry.target;

          let delivered = false;
          for (let attempt = 0; attempt < timing.summaryRetryDelaysMs.length; attempt++) {
            const retryDelayMs = timing.summaryRetryDelaysMs[attempt] ?? null;
            const summaryText = yield* buildSummary(
              callId,
              gist,
              attempt === 0 ? timing.graceSeconds : 0,
            );
            const markedSending = yield* store.patchCall(conversationId, { sending: true }).pipe(
              Effect.as(true),
              Effect.catchTags({
                StoreError: (error) =>
                  Effect.logError(
                    `summary aborted (failed to persist sending guard): ${error.message}`,
                  ).pipe(Effect.as(false)),
              }),
            );
            if (!markedSending) {
              break;
            }
            const outcome = yield* t3Sender.send(targets[target], summaryText).pipe(
              Effect.as({ ok: true as const }),
              Effect.catchTags({
                T3SendError: (error) =>
                  Effect.succeed({
                    ok: false as const,
                    timedOut: error.timedOut,
                    retryable: error.retryable,
                    message: error.message,
                  }),
              }),
            );
            if (outcome.ok) {
              delivered = true;
              break;
            }
            // Retry only on confirmed CLI refusal; never retry after timeout or ambiguous exit-0 output.
            if (!outcome.retryable) {
              yield* Effect.logError(
                outcome.timedOut
                  ? `summary send timed out: ${outcome.message}`
                  : `summary send ambiguous (not retried): ${outcome.message}`,
              );
              break;
            }
            yield* patchCallSafe(conversationId, { sending: false });
            if (retryDelayMs === null) {
              yield* Effect.logError(`summary send: ${outcome.message}`);
              break;
            }
            yield* Effect.sleep(Duration.millis(retryDelayMs));
          }

          if (delivered) {
            yield* store.emit({
              type: "note",
              text: `Підсумок дзвінка в треді: ${target === "live" ? "Optimus" : "тестовий"}.`,
            });
          } else {
            yield* store.emit({
              type: "note",
              text: "Підсумок дзвінка не дійшов до треду.",
            });
            yield* forgetCallSafe(conversationId);
            return;
          }
        }

        yield* elevenLabs.request("DELETE", `conversations/${conversationId}`).pipe(Effect.ignore);
        yield* forgetCallSafe(conversationId);
      });

      const noteCall = Effect.fn("VoiceService.noteCall")(function* (
        body: Readonly<Record<string, unknown>>,
        ended: boolean,
      ) {
        const conversation = String(body.conversationId ?? "");
        if (!/^conv_\w+$/.test(conversation)) {
          return { ok: false };
        }
        const target: ActionTarget = body.target === "live" ? "live" : "test";
        const nowSec = (yield* Clock.currentTimeMillis) / 1000;
        const { fresh } = yield* store.upsertCall(conversation, (existing) => ({
          call: existing?.call ?? String(body.callId ?? ""),
          ended: ended || (existing?.ended ?? false),
          since: existing?.since ?? nowSec,
          target,
          ...(existing?.sending === undefined ? {} : { sending: existing.sending }),
        }));
        if (fresh) {
          yield* Effect.forkIn(scope)(summarize(conversation));
        }
        return { ok: true };
      });

      const resumePendingCalls = Effect.fn("VoiceService.resumePendingCalls")(function* () {
        for (const conversationId of store.listCallIds()) {
          yield* Effect.forkIn(scope)(summarize(conversationId));
        }
      });

      const callStart = Effect.fn("VoiceService.callStart")(function* () {
        const agentId = (yield* currentAgentId()) ?? "";
        const qs = new URLSearchParams({ agent_id: agentId }).toString();
        const res = yield* elevenLabs.request("GET", `conversation/token?${qs}`);
        const token = typeof res.token === "string" ? res.token : "";
        const [snap, draftSummary] = yield* Effect.all([snapshot(), drafts()]);
        return {
          token,
          callId: randomHex(8),
          snapshot: snap,
          drafts: draftSummary,
        };
      });

      return {
        getPublicConfig: () => ({
          voices: voiceConfig.voices,
          englishVoice: voiceConfig.englishVoice,
        }),
        openCards,
        snapshot,
        findThreads,
        readThread,
        readState,
        propose,
        confirm,
        cancel,
        drafts,
        follow,
        pollNewsOnce,
        watchTick,
        noteCall,
        summarize,
        resumePendingCalls,
        callStart,
      };
    }),
  );
}
