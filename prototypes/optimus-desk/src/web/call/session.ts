// oxlint-disable effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- a plain page, with no Effect runtime
import type { Conversation } from "@elevenlabs/client";
import type { BlobHost } from "~/components/cosmos/optimusBlobs/stage";

import { cancelDictation, setCallActive } from "../dictation.ts";
import { call as request, listen } from "../net.ts";
import { createKeptStore, createStore } from "../store.ts";

type Status = "draft" | "sending" | "sent" | "running" | "done" | "failed" | "cancelled";
export interface Action {
  readonly id: string;
  readonly text: string;
  readonly status: Status;
  readonly idea: boolean;
  readonly target: Target | null;
  readonly callId: string | null;
  readonly createdAt: string;
  readonly reply: string | null;
}
export type Target = "test" | "live";
export type Mode = "now" | "confirm";
export type Lang = "uk" | "en";
export interface Voice {
  readonly id: string;
  readonly name: string;
  readonly note: string;
}
type Phase = "idle" | "calling" | "listening" | "thinking" | "speaking";
type VoiceEvent =
  | { readonly type: "actions"; readonly actions: readonly Action[] }
  | { readonly type: "push" | "note"; readonly text: string };

/** Settings live on this device; the live target is chosen anew on each visit. */
export const targetStore = createStore<Target>("test");
export const modeStore = createKeptStore<Mode>("desk:call:mode", "confirm");
export const langStore = createKeptStore<Lang>("desk:call:lang", "uk");
const keptVoiceStore = createKeptStore<string | null>("desk:call:voice", null);
export const voicesStore = createStore<{
  readonly voices: readonly Voice[];
  readonly englishVoice: string;
} | null>(null);
export const voiceStore = createStore<string | null>(null);
/** The English voice for English, the picked or the most popular Ukrainian one for Ukrainian. */
function chooseVoice() {
  const known = voicesStore.get();
  if (known === null) return;
  const kept = keptVoiceStore.get();
  voiceStore.set(
    langStore.get() === "en"
      ? known.englishVoice
      : known.voices.some((voice) => voice.id === kept)
        ? kept
        : (known.voices[0]?.id ?? null),
  );
}
voicesStore.subscribe(chooseVoice);
langStore.subscribe(chooseVoice);
export function pickVoice(id: string) {
  voiceStore.set(id);
  if (langStore.get() === "uk") keptVoiceStore.set(id);
}
const targetWords = () =>
  targetStore.get() === "live" ? "живий Optimus у T3" : "тестовий тред, це репетиція";
const modeWords = () => (modeStore.get() === "now" ? "Одразу" : "З підтвердженням");

export interface CallState {
  readonly phase: Phase;
  readonly words: string;
  readonly tao: string;
  readonly optimus: string;
  readonly muted: boolean;
  /** Set while a call runs. */
  readonly startedAt: number | null;
}
const READY = "Готовий. Дзвони, Тао.";
export const callStore = createStore<CallState>({
  phase: "idle",
  words: READY,
  tao: "",
  optimus: "",
  muted: false,
  startedAt: null,
});
const patch = (next: Partial<CallState>) => callStore.set((state) => ({ ...state, ...next }));
export const actionsStore = createStore<readonly Action[]>([]);
export const noteStore = createStore("");

let head: BlobHost | null = null;
export function lendHead(host: BlobHost | null) {
  head = host;
  if (host !== null) moodHead();
}

let call: Awaited<ReturnType<typeof Conversation.startSession>> | null = null;
let callId: string | null = null;
/** Rises with each start and each hang-up, so a late answer to an old start changes nothing. */
let attempt = 0;
/** His last words by voice. `fresh` until the page itself puts text into the call. */
let tao = { text: "", at: 0, fresh: false };
/** His last three phrases: a pause can split one order in two. */
let heard: string[] = [];
/** The number of his phrase in this call: one yes sends one draft. */
let phrase = 0;
let taoSpeaksAt = 0;
/** An answer without a sound would leave him thinking. */
let stuck: ReturnType<typeof setTimeout>;
/** The sound has short gaps between his sentences. */
let silent: ReturnType<typeof setTimeout>;
let quietSince = 0;
let beats: ReturnType<typeof setInterval>[] = [];
const toSay: string[] = [];
const told = new Set<string>();

const PHASES: Record<Phase, string> = {
  idle: READY,
  calling: "З'єдную…",
  listening: "Слухаю",
  thinking: "Думаю",
  speaking: "Говорю",
};
function moodHead() {
  if (head === null) return;
  const { phase } = callStore.get();
  head.motion.setMood(
    phase === "calling" || phase === "thinking"
      ? "sending"
      : phase === "speaking"
        ? "typing"
        : "listening",
  );
  head.motion.target = phase === "speaking" ? { x: 0, y: 0.1 } : null;
  head.refresh();
}
function show(next: Phase, words = PHASES[next]) {
  const { phase, muted } = callStore.get();
  if (next === phase && call !== null && next === "speaking") return;
  if (next === "listening" && phase !== "listening") quietSince = performance.now();
  clearTimeout(stuck);
  if (next === "thinking") stuck = setTimeout(() => show("listening"), 12_000);
  patch({ phase: next, words: muted && next === "listening" ? "Мікрофон вимкнено" : words });
  setCallActive(next !== "idle");
  moodHead();
}
const glad = () => {
  if (head === null) return;
  head.motion.setMood("sent");
  head.refresh();
  setTimeout(moodHead, 1_600);
};

/** Sound moves him: his own words shake him like key strokes, a voice from outside makes him look up. */
function beatHead() {
  if (call === null || head === null || document.hidden) return;
  const { phase, muted } = callStore.get();
  if (phase === "speaking") {
    if (call.getOutputVolume() > 0.06) head.motion.stroke();
    head.refresh();
  } else if (phase === "listening") {
    const loud = !muted && call.getInputVolume() > 0.05;
    head.motion.target = loud ? { x: 0, y: 0.35 } : null;
    head.refresh();
  }
}

function forgetOrders() {
  tao.fresh = false;
  heard = [];
}
function inject(text: string, speak: boolean) {
  if (call === null) return;
  // What a thread wrote must not pass for an order from Tao.
  if (speak || text.startsWith("НОВИНА")) forgetOrders();
  if (!speak) return call.sendContextualUpdate(text);
  call.sendUserMessage(text);
  show("thinking");
}
/** A result waits for a pause, so it cuts neither Tao nor Optimus off. */
function sayResults() {
  const now = performance.now();
  if (call === null || toSay.length === 0 || callStore.get().phase !== "listening") return;
  if (now - quietSince < 1_200 || now - taoSpeaksAt < 1_500) return;
  inject(toSay.splice(0).join("\n\n"), true);
}

const post = <T = { text: string }>(path: string, body: object = {}) =>
  request<T>(`/api/voice${path}`, body);
const common = () => ({ target: targetStore.get(), mode: modeStore.get(), callId });
const tool =
  (path: string, body: (input: Record<string, unknown>) => object) =>
  async (input: Record<string, unknown>) => {
    try {
      return (await post(path, body(input ?? {}))).text;
    } catch {
      return "Зв'язок із сервером обірвався: невідомо, чи дійшло. Не повторюй виклик, попроси Тао глянути на список дій.";
    }
  };
const read = tool("/read", ({ what, query }) => ({ what, query }));
const clientTools = {
  read_state: (input: Record<string, unknown>) => {
    // Also after the answer: he may talk while it is on its way.
    forgetOrders();
    return read(input).finally(forgetOrders);
  },
  propose_action: tool("/propose", ({ text, certainty, replaces }) => ({
    ...common(),
    text,
    certainty,
    replaces,
    heardTao: tao.fresh,
    utterance: heard.join(" "),
    last: tao.text,
    phrase,
    agoMs: Date.now() - tao.at,
  })),
  confirm_action: tool("/confirm", ({ id }) => ({
    ...common(),
    id,
    via: "voice",
    utterance: tao.fresh ? tao.text : "",
    phrase,
    agoMs: Date.now() - tao.at,
  })),
  cancel_action: tool("/cancel", ({ id }) => ({ id })),
};

export async function startCall() {
  if (callStore.get().phase !== "idle") return;
  cancelDictation();
  const mine = ++attempt;
  patch({ tao: "", optimus: "" });
  show("calling");
  noteStore.set("");
  follow("call", true);
  try {
    // LiveKit is heavy, so it loads with the first call.
    const client = import("@elevenlabs/client");
    client.catch(() => {});
    // Asked first, inside the press, so a refusal costs no session.
    (await navigator.mediaDevices.getUserMedia({ audio: true }))
      .getTracks()
      .forEach((track) => track.stop());
    if (mine !== attempt) return;
    const { Conversation } = await client;
    if (mine !== attempt) return;
    const begun = await post<{ token: string; callId: string; snapshot: string; drafts: string }>(
      "/call/start",
    );
    if (mine !== attempt) return;
    callId = begun.callId;
    heard = [];
    tao = { text: "", at: 0, fresh: false };
    const voiceId = voiceStore.get();
    const session = await Conversation.startSession({
      conversationToken: begun.token,
      connectionType: "webrtc",
      useWakeLock: true,
      overrides: {
        agent: { language: langStore.get() },
        ...(voiceId === null ? {} : { tts: { voiceId } }),
      },
      dynamicVariables: {
        snapshot: begun.snapshot,
        drafts: begun.drafts || "немає",
        mode: modeWords(),
        target: targetWords(),
      },
      clientTools,
      onMessage: ({ message, role }) => {
        if (mine !== attempt) return;
        if (role === "agent") patch({ optimus: message });
        else if (!/^(РЕЗУЛЬТАТ|НОВИНА|РЕЖИМ):/.test(message)) {
          tao = { text: message, at: Date.now(), fresh: true };
          heard = [...heard, message].slice(-3);
          phrase += 1;
          patch({ tao: message });
          if (callStore.get().phase !== "speaking") show("thinking");
        }
      },
      onModeChange: ({ mode }) => {
        if (mine !== attempt) return;
        clearTimeout(silent);
        if (mode === "speaking") show("speaking");
        else
          silent = setTimeout(() => callStore.get().phase === "speaking" && show("listening"), 700);
      },
      onVadScore: ({ vadScore }) => {
        if (vadScore > 0.6) taoSpeaksAt = performance.now();
      },
      onError: (message) => console.error("call:", message),
      onDisconnect: (details) => {
        if (mine === attempt)
          finish(
            details.reason === "error"
              ? "Зв'язок обірвався. Подзвони ще раз."
              : "Дзвінок завершено.",
          );
      },
    });
    if (mine !== attempt) return void session.endSession();
    call = session;
    call.setMicMuted(callStore.get().muted);
    patch({ startedAt: Date.now() });
    beats = [setInterval(beatHead, 120), setInterval(sayResults, 250)];
    tellServer("/call/live");
    show("listening");
  } catch (error) {
    if (mine !== attempt) return;
    const denied = error instanceof DOMException && error.name === "NotAllowedError";
    const missing = error instanceof DOMException && error.name === "NotFoundError";
    finish(
      denied
        ? "Дозволь мікрофон для цієї сторінки й подзвони ще раз."
        : missing
          ? "Мікрофона не знайдено. Підключи його й подзвони ще раз."
          : "Не вдалося з'єднати. Спробуй ще раз.",
    );
    console.error(error);
  }
}
const aboutCall = () => ({
  conversationId: call?.getId(),
  callId,
  target: targetStore.get(),
});
const tellServer = (path: string) => void post(path, aboutCall()).catch(() => {});

function finish(words: string) {
  attempt += 1;
  beats.forEach(clearInterval);
  beats = [];
  toSay.length = 0;
  if (call !== null) {
    tellServer("/call/end");
    void call.endSession().catch(() => {});
  }
  call = null;
  patch({ muted: false, startedAt: null });
  show("idle", words);
  follow("call", false);
}
export const hangUp = () => finish("Дзвінок завершено.");
export function toggleMute() {
  const muted = !callStore.get().muted;
  patch({ muted });
  call?.setMicMuted(muted);
  show(callStore.get().phase);
}
window.addEventListener("pagehide", () => {
  if (call === null) return;
  void fetch("/api/voice/call/end", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(aboutCall()),
    keepalive: true,
  });
});

const tellMode = () =>
  inject(`РЕЖИМ: надсилання ${modeWords()}; дії йдуть у ${targetWords()}.`, false);
modeStore.subscribe(tellMode);
targetStore.subscribe(() => {
  if (call !== null) tellServer("/call/live");
  tellMode();
});

export async function pressAction(id: string, path: "/confirm" | "/cancel") {
  try {
    const { text } = await post(path, { ...common(), id, via: "button" });
    inject(`НОВИНА: Тао натиснув кнопку на сторінці. ${text}`, false);
    return true;
  } catch {
    noteStore.set("Сервер не відповів. Спробуй ще раз.");
    return false;
  }
}
let first = true;
function onActions(next: readonly Action[]) {
  const actions = actionsStore.get();
  for (const action of next) {
    const before = actions.find((old) => old.id === action.id);
    const over = action.status === "done" || action.status === "failed";
    if (!over || first || before?.status === action.status) continue;
    if (action.status === "done") glad();
    if (action.callId !== callId || call === null || told.has(action.id)) continue;
    told.add(action.id);
    const end = action.status === "done" ? "Відповідь" : "Не вдалося";
    toSay.push(`РЕЗУЛЬТАТ: доручення «${action.text}». ${end}: ${action.reply ?? "без тексту"}`);
  }
  first = false;
  actionsStore.set(next);
}
function onEvent(data: string) {
  const event = JSON.parse(data) as VoiceEvent;
  if (event.type === "actions") onActions(event.actions);
  else if (event.type === "push") {
    inject(`НОВИНА: ${event.text}`, false);
    head?.motion.setWaiting(true, true);
    head?.refresh();
    setTimeout(() => head?.motion.setWaiting(false, false), 4_000);
  } else if (event.type === "note") noteStore.set(event.text);
}

/** The voice's events are open while somebody needs them: the view, or a call that goes on without it. */
const needed = new Set<"view" | "call">();
let stream: ReturnType<typeof listen> | null = null;
const loadVoices = () =>
  request<NonNullable<ReturnType<typeof voicesStore.get>>>("/api/voice/config").then(
    (config) => voicesStore.set(config),
    () => {},
  );
export const voiceOnlineStore = createStore(false);
export function follow(who: "view" | "call", on: boolean) {
  if (on) needed.add(who);
  else needed.delete(who);
  if (needed.size > 0 && stream === null) {
    first = true;
    const mine = listen("/api/voice/events", onEvent);
    stream = mine;
    mine.online.subscribe(() => {
      if (stream !== mine) return;
      voiceOnlineStore.set(mine.online.get());
      if (mine.online.get() && voicesStore.get() === null) void loadVoices();
    });
  } else if (needed.size === 0 && stream !== null) {
    stream.stop();
    stream = null;
    voiceOnlineStore.set(false);
  }
}
