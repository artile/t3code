// oxlint-disable effecttsgo/global-date -- pure Date/timestamp formatting utilities outside Effect runtime
export const CALL_PREFIX = "[Голосовий дзвінок";

export function nowIso(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString();
}

export function formatLocalDateTime(nowMs: number = Date.now()): string {
  const now = new Date(nowMs);
  const dd = String(now.getDate()).padStart(2, "0");
  const mo = String(now.getMonth() + 1).padStart(2, "0");
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${dd}.${mo}.${yyyy} ${hh}:${mm}`;
}

export function formatLocalTime(nowMs: number = Date.now()): string {
  const now = new Date(nowMs);
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function cut(text: string, size: number): string {
  const trimmed = text.trim();
  return trimmed.length <= size ? trimmed : `${trimmed.slice(0, size).trimEnd()}…`;
}

export function noLinks(text: string): string {
  return text.replace(/\[((?:\\.|[^\]\\])+)\]\(t3-thread:\/\/[^)]*\)/g, "$1");
}

export function speakable(text: string): string {
  const unlinked = text.replace(/\[([^\]]+)\]\(t3-thread:\/\/[^)]*\)/g, "$1");
  return unlinked
    .split(/\r?\n/)
    .filter((row) => !/^\s+(?:project |thread |environment |mcp:|[0-9a-f]{8}-)/.test(row))
    .join("\n");
}

export function parseIsoMs(iso: string): number {
  const normalized = iso.endsWith("Z") ? iso : iso.replace(/\+00:00$/, "Z");
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

export function clock(iso: string, nowDate: Date = new Date()): string {
  const at = new Date(parseIsoMs(iso));
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const startOfAt = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const days = Math.round((startOfToday.getTime() - startOfAt.getTime()) / 86_400_000);
  const hh = String(at.getHours()).padStart(2, "0");
  const mm = String(at.getMinutes()).padStart(2, "0");
  if (days === 0) return `${hh}:${mm}`;
  if (days === 1) return `вчора ${hh}:${mm}`;
  const dd = String(at.getDate()).padStart(2, "0");
  const mo = String(at.getMonth() + 1).padStart(2, "0");
  return `${dd}.${mo} ${hh}:${mm}`;
}

export function age(iso: string, nowMs: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((nowMs - parseIsoMs(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 2880) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

const WORD_RE = /[\p{L}\p{N}_]+/gu;
const WORD_APOS_RE = /[\p{L}\p{N}_'’]+/gu;
const COOP_PREFIX_RE = /(?<![\p{L}\p{N}_])(?:coop|кооп)(?![\p{L}\p{N}_])/giu;

export function bare(text: string): string[] {
  return text.toLowerCase().replace(COOP_PREFIX_RE, " ").match(WORD_RE) ?? [];
}

export function matches(query: string, title: string | null | undefined): number {
  const hay = String(title ?? "").toLowerCase();
  const terms = bare(query);
  const list = terms.length > 0 ? terms : query.toLowerCase().split(/\s+/).filter(Boolean);
  let count = 0;
  for (const w of list) {
    if (hay.includes(w)) count += 1;
  }
  return count;
}

const YES = new Set(
  "так ага угу можна авжеж звичайно поїхали погнали вперед роби робимо зроби давай відправ відправляй надішли надсилай підтверджую запускай запусти робіть давайте згода згоден yes yeah yep sure go send confirm".split(
    " ",
  ),
);

const FILLER = new Set(
  "ну то ок окей добре будь ласка оптимусе оптимус це її їх цю дію дії першу другу третю обидві всі на в у вже зараз звісно дякую про для і й та до optimus ok okay do it please ahead the this that them both all first second third and to".split(
    " ",
  ),
);

const VAGUE =
  "скажи скажіть передай передати треба потрібно можеш хочу тред треду тредах воркер воркеру агент агенту запусти запустити запускай зараз просто tell thread worker agent please need want just".split(
    " ",
  );

const STOP_STEMS = new Set(
  [...YES, ...FILLER, ...VAGUE, "optimus", "оптимусе"].map((w) => w.slice(0, 5)),
);

const WB_START = "(?<![\\p{L}\\p{N}_])";
const WB_END = "(?![\\p{L}\\p{N}_])";

export const NO_RE = new RegExp(
  `${WB_START}(?:не|ні|нічого|стоп|зачекай|почекай|пізніше|потім|скас[\\p{L}\\p{N}_]*|передум[\\p{L}\\p{N}_]*|чекай|стій|відмін[\\p{L}\\p{N}_]*|забудь|відбій|годі|досить|no|not|don't|never|stop|wait|later|cancel)${WB_END}`,
  "iu",
);

const ORDERS_BODY =
  "(?:з?роб(?:и|іть)|переда(?:й|йте)|запус(?:ти|тіть|кай|кайте)|надішл(?:и|іть)|надсилай(?:те)?|відправ(?:те|ляй|ляйте)?|напиш(?:и|іть)|відпиш(?:и|іть)" +
  "|створ(?:и|іть)|дода(?:й|йте)|прибер(?:и|іть)|видал(?:и|іть)|онов(?:и|іть)|перевір(?:те|яй|яйте)?|постав(?:те)?|зупин(?:и|іть)|закри(?:й|йте)|відкри(?:й|йте)" +
  "|зли(?:й|йте)|змердж(?:и|іть|уй)?|попрос(?:и|іть)|доруч(?:и|іть)|почн(?:и|іть)|продовж(?:те|уй|уйте)?|поверн(?:и|іть)|виправ(?:те|ляй)?|полагод(?:ь|ьте)" +
  "|підготу(?:й|йте)|знайд(?:и|іть)|дослід(?:и|іть)|збер(?:и|іть)|порівня(?:й|йте)|перенес(?:и|іть)|перезапуст(?:и|іть)|перепиш(?:и|іть)|познач(?:те)?|відда(?:й|йте)" +
  "|задепло(?:й|йте|їть)|відкот(?:и|іть)|скин(?:ь|ьте)|змін(?:и|іть)|склад(?:и|іть)|налашту(?:й|йте)|встанов(?:и|іть)|вимкн(?:и|іть)|(?:у|в)вімкн(?:и|іть)|увімкн(?:и|іть)" +
  "|підключ(?:и|іть)|перейменуй(?:те)?|скопіюй(?:те)?|опиш(?:и|іть)|нагада(?:й|йте)|заплану(?:й|йте)|признач(?:те)?|протесту(?:й|йте)|піднім(?:и|іть)|закоміть(?:те)?|запуш(?:те)?" +
  "|глян(?:ь|ьте)|подив(?:ись|ися|іться)|проаналізу(?:й|йте)|поміня(?:й|йте)|замін(?:и|іть)|(?:по|о)?чист(?:и|іть)|завед(?:и|іть)|запиш(?:и|іть)|запам['’ʼ]ята(?:й|йте)|збереж(?:и|іть)" +
  "|пофікс(?:и|іть)|перевед(?:и|іть)|перекла(?:ди|діть)|візьм(?:и|іть)|займ(?:ись|ися|іться)|розбер(?:ись|ися|іться)|відповіда(?:й|йте)|пошука(?:й|йте)|зроб(?:імо)|збілд(?:и|іть)" +
  "|скаж(?:и|іть)(?=\\s+(?:coop|кооп|optimus|оптимус|агент|воркер|команді|йому|їй|їм|(?-i:[A-ZА-ЯІЇЄҐ])))" +
  `|(?:(?<=^)|(?<=[.,!;] )|(?<=and )|(?<=please )|(?<=optimus ))(?:tell(?! (?:me|us)${WB_END})|run|start|make|create|send|ask|fix|check|stop|update|write|add|remove|prepare|launch|build|deploy|merge|continue|move|restart|rename|review|test|delete|investigate|open|close))`;

const ORDERS_START_RE = new RegExp(`^${ORDERS_BODY}${WB_END}`, "iu");
const ORDERS_ALL_RE = new RegExp(`${WB_START}${ORDERS_BODY}${WB_END}`, "giu");

const OPENING_RE = new RegExp(
  `^(?:[^\\p{L}\\p{N}_]*${WB_START}(?:ну|ок|окей|так|ага|добре|гаразд|супер|тоді|і|й|а|та|ще|також|тепер|зараз|слухай|дивись|optimus|оптимус[\\p{L}\\p{N}_]*|друже|будь|ласка|ok|okay|yes|please|now|then|and|also|hey)${WB_END})*[^\\p{L}\\p{N}_]*`,
  "iu",
);

export const ASKS_RE = new RegExp(
  `\\?\\s*$|^[^\\p{L}\\p{N}_]*(?:ага|ну|а|і|optimus|оптимусе|[^\\p{L}\\p{N}_])*(?:що|чи|як|яка|який|які|коли|де|хто|чому|скільки|what|how|why|when|where|who|is|are|does|should)${WB_END}`,
  "iu",
);

export const EVERY_RE = new RegExp(`${WB_START}(?:всі|усі|all)${WB_END}`, "iu");
export const BOTH_RE = new RegExp(`${WB_START}(?:обидв[\\p{L}\\p{N}_]*|both)${WB_END}`, "iu");

export function verb(word: string): string {
  const lower = word.toLowerCase().replace(/^зроб/, "роб");
  if (/^(?:ска[жз]|переда[йт])/u.test(lower)) return "перед";
  return lower.slice(0, /^(?:пере|від)/u.test(lower) ? 5 : 4);
}

export function ordered(said: string, text: string): boolean {
  const verbs = new Set<string>();
  for (const sentence of said.split(/[.!;\n]+/)) {
    const opening = OPENING_RE.exec(sentence);
    const rest = sentence.slice(opening ? opening[0].length : 0);
    if (ORDERS_START_RE.test(rest)) {
      for (const match of rest.matchAll(ORDERS_ALL_RE)) {
        if (match[0]) verbs.add(verb(match[0]));
      }
    }
  }
  if (verbs.size === 0) return false;
  const textWords = text.match(WORD_RE) ?? [];
  return textWords.some((word) => verbs.has(verb(word)));
}

export function isQuestion(said: string): boolean {
  return ASKS_RE.test(said);
}

export function hasNo(said: string): boolean {
  return NO_RE.test(said);
}

export function stems(text: string): Set<string> {
  const words = text.toLowerCase().match(WORD_RE) ?? [];
  const result = new Set<string>();
  for (const word of words) {
    if (word.length > 3 || /^[a-z][\p{L}\p{N}_]+$/u.test(word)) {
      const stem = word.slice(0, 5);
      if (!STOP_STEMS.has(stem)) result.add(stem);
    }
  }
  return result;
}

export function hasSharedStem(a: Set<string>, b: Set<string>): boolean {
  for (const item of a) {
    if (b.has(item)) return true;
  }
  return false;
}

export function agrees(said: string, actionText: string): boolean {
  if (NO_RE.test(said) || said.includes("?")) return false;
  const rawWords = said.toLowerCase().match(WORD_APOS_RE) ?? [];
  const words = rawWords.map((w) => (/^з?роб[иі](?:мо)?$/u.test(w) ? "роби" : w));
  const own = stems(actionText);
  return (
    words.some((w) => YES.has(w)) &&
    words.every((w) => YES.has(w) || FILLER.has(w) || own.has(w.slice(0, 5)))
  );
}

export function spokenAtMs(agoMs: unknown, nowMs: number = Date.now()): number {
  return typeof agoMs === "number" && Number.isFinite(agoMs) && agoMs >= 0 ? nowMs - agoMs : 0;
}

export function plainWords(text: string): string {
  return (text.toLowerCase().match(WORD_RE) ?? []).join("\u0000");
}
