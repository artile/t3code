#!/usr/bin/env python3
"""The voice part of the Optimus desk. It listens on a unix socket only; the Node server in front of it signs Tao in.

Optimus in T3 stays the one brain. This server reads T3 without writing to its database, sends
actions with `t3 thread send`, follows their runs, and mints one token per call. The ElevenLabs key
stays in this process: child processes and the browser never get it.
"""
import contextlib, datetime, fcntl, html, http.client, http.server, importlib.machinery, importlib.util, json, os, pathlib, queue, re, signal
import socket, socketserver, sqlite3, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request, uuid

STATE = pathlib.Path(os.environ.get("OPTIMUS_DESK_STATE", pathlib.Path.home() / ".local/state/optimus-desk"))
DESK = json.loads((STATE / "config.json").read_text())
CONFIG = DESK["voice"]
KEY = os.environ.pop("ELEVENLABS_API_KEY", "")
FM_CANDIDATES = ("/Users/tao/Tools/optimus/fm", "/Users/tao/Tools/first-mate/fm")
FM = next((p for p in FM_CANDIDATES if os.path.exists(p)), FM_CANDIDATES[0])
T3_HOME = pathlib.Path.home() / ".t3/userdata"
TARGETS = {"test": CONFIG["testThread"], "live": CONFIG["optimusThread"]}
OPTIMUS = TARGETS["live"]
#: The machine of every thread that this server can only look at, through the desk server's bridge.
FAR = next((e["label"] for e in DESK.get("environments", []) if e["id"] != DESK["optimus"]["environmentId"]), "cosmobox")
#: Both call pages start their messages with this. Each skips what the other one started.
CALL = "[Голосовий дзвінок"
P = "orchestration_v2_projection_"
ENDED = {"completed", "failed", "interrupted", "cancelled", "rolled_back"}
CHILD_ENV = {k: v for k, v in os.environ.items() if not re.search(r"KEY|SECRET|TOKEN|INFISICAL|^T3CODE_", k)}


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def cut(text, size):
    text = text.strip()
    return text if len(text) <= size else text[:size].rstrip() + "…"


# ---------- T3, read only ----------

@contextlib.contextmanager
def db():
    with contextlib.closing(sqlite3.connect(f"file:{T3_HOME}/statev2.sqlite?mode=ro", uri=True, timeout=3)) as c:
        c.row_factory = sqlite3.Row
        yield c


def fm(*args):
    p = subprocess.run([FM, *args], capture_output=True, text=True, timeout=15, env=CHILD_ENV, umask=0o022)
    return (p.stdout if p.returncode == 0 else p.stderr or p.stdout).strip()


def load_fm():
    sys.dont_write_bytecode = True  # leave no cache beside his script
    loader = importlib.machinery.SourceFileLoader("fm", FM)
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("fm", loader))
    loader.exec_module(module)
    return module


def open_cards():
    """The cards of both machines as the desk shows them. Without the desk: this Mac's, by the rule of `fm open`."""
    try:
        [desk] = far("cards", root="")
        kinds = {"urgent": "терміново", "decision": "рішення", "alert": "увага", "result": "результат, відповідь не обов'язкова"}
        out = [f"- [{kinds.get(k['kind'], k['kind'])}] «{cut(k['title'], 200)}», тред «{cut(k['threadTitle'], 120)}», {k['environmentLabel']}, з {clock(k['createdAt'])}"
               for k in desk["cards"]]
        lost = "".join(f"\n{e['label']} зараз не відповідає, його картки можуть бути застарілі." for e in desk["environments"] if not e["online"])
        return (f"Усього {len(out)}.\n" + "\n".join(out) if out else "Жодної.") + lost
    except (Far, KeyError, TypeError, ValueError) as e:
        print("desk cards:", type(e).__name__, e, file=sys.stderr)
    return "Лише цей Mac, список може бути неточний.\n" + mac_cards()


def mac_cards():
    out = []
    try:
        m = load_fm()
        month = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=30)).isoformat()
        with db() as c:
            for r in c.execute(m.THREADS + "AND t.updated_at > ? ORDER BY t.updated_at DESC", (month,)).fetchall():
                if m.place(json.loads(r["p"])) != "active":
                    continue
                for title, at in m.questions(m.pages(c, r["id"]), [*m.said(c, r["id"], "user"), *m.closings(c, r["id"])]).values():
                    out.append(f"- «{title}», тред «{r['title']}», чекає {m.age(at)}")
                if r["asks"]:
                    out.append(f"- питання агента або дозвіл у треді «{r['title']}»")
    except (Exception, SystemExit) as e:
        print("cards:", type(e).__name__, e, file=sys.stderr)
        return "Список карток зараз не читається. Так і скажи Тао."
    return f"Усього {len(out)}.\n" + "\n".join(out) if out else "Жодної."


def speakable(text):
    """Drop the lines that hold only ids and paths, and the ids in links: nobody says them aloud."""
    text = re.sub(r"\[([^\]]+)\]\(t3-thread://[^)]*\)", r"\1", text)
    return "\n".join(row for row in text.splitlines() if not re.match(r"\s+(project |thread |environment |mcp:|[0-9a-f]{8}-)", row))


def card_text(attachment, size=700):
    if not re.fullmatch(r"[\w:-]+", attachment or ""):
        return ""
    f = T3_HOME / "attachments" / f"{attachment}.html"
    if not f.exists():
        return ""
    body = re.sub(r"(?s)<(script|style)\b.*?</\1>", "", f.read_text())
    rows = [r.strip() for r in html.unescape(re.sub(r"<[^>]+>", "\n", body)).splitlines() if r.strip()]
    return cut(" ".join(rows).split("Деталі й аналіз")[0], size)


def cards(c, where, args):
    for r in c.execute(f"SELECT turn_item_id id, thread_id, payload_json p FROM {P}turn_items WHERE {where} AND type = 'dynamic_tool' "
                       "AND status = 'completed' AND payload_json LIKE '%html_render%' ORDER BY ordinal", args):
        d = json.loads(r["p"])
        out = d.get("output")
        page = ((out.get("structuredContent") if isinstance(out, dict) else None) or {}).get("htmlRender")
        if page and d.get("toolName", "").endswith("html_render"):
            yield page


def run_reply(c, run):
    """What a finished run says to Tao: its last words, and the cards it showed."""
    rows = c.execute(f"SELECT payload_json FROM {P}messages WHERE run_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 4", (run,))
    said = next((t for (raw,) in rows if (t := (json.loads(raw).get("text") or "").strip()) and t != "↑"), "")
    shown = [f"Картка «{p.get('title')}»: {card_text(p.get('attachmentId'))}" for p in cards(c, "run_id = ?", (run,))]
    return cut("\n".join(filter(None, [said, *shown])), 1800)


def no_links(text):
    return re.sub(r"\[((?:\\.|[^\]\\])+)\]\(t3-thread://[^)]*\)", r"\1", text)


def clock(iso):
    at, here = datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(), datetime.datetime.now().date()
    days = (here - at.date()).days
    return at.strftime("%H:%M" if days == 0 else "вчора %H:%M" if days == 1 else "%d.%m %H:%M")


def last_messages(c, thread, count, size):
    rows = c.execute(f"SELECT role, run_id, created_at at, payload_json p FROM {P}messages WHERE thread_id = ? AND streaming = 0 "
                     "ORDER BY created_at DESC LIMIT ?", (thread, count)).fetchall()
    out = []
    for r in reversed(rows):
        p = json.loads(r["p"])
        text = (p.get("text") or "").strip()
        if r["role"] == "assistant" and text in ("", "↑"):
            text = run_reply(c, r["run_id"]) or "(без тексту)"
        who = "Optimus" if thread == OPTIMUS and r["role"] == "assistant" else "Агент треду" if r["role"] == "assistant" \
            else "Тао" if p.get("createdBy") == "user" else "Інший агент"
        out.append(f"[{clock(r['at'])}] {who}: {cut(text, size)}")
    return no_links("\n".join(out))


def last_words(c, thread, size=170):
    """What a thread said last, in one line. A thread that closed itself said it a turn or two earlier."""
    for (run,) in c.execute(f"SELECT run_id FROM {P}runs WHERE thread_id = ? AND status = 'completed' ORDER BY ordinal DESC LIMIT 3", (thread,)).fetchall():
        if text := " ".join(run_reply(c, run).split()):
            return cut(re.sub(r"(Картка «(.+?)»:) \2", r"\1", no_links(text)), size)
    return "без тексту"


def recent(query="", most=25, size=6000):
    """Threads of this Mac that were closed, or whose last turn ended, in the last 24 hours."""
    since = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=24)).isoformat()
    words, found, out = query.lower().split(), [], []
    try:
        with db() as c:
            # A closing or an end of a turn always touches the thread, so the old ones need no look.
            for r in c.execute(f"""SELECT t.thread_id id, t.title, t.archived_at, t.updated_at, t.payload_json p, pr.title project, r.run_id run, r.status, r.completed_at ended
                    FROM {P}threads t LEFT JOIN projection_projects pr ON pr.project_id = t.project_id
                    LEFT JOIN {P}runs r ON r.run_id = (SELECT run_id FROM {P}runs x WHERE x.thread_id = t.thread_id ORDER BY
                      x.status IN ('running', 'waiting', 'starting', 'preparing', 'queued') DESC, x.ordinal DESC LIMIT 1)
                    WHERE t.deleted_at IS NULL AND t.updated_at > ? AND t.thread_id NOT IN (?, ?)
                      AND COALESCE(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') <> 'subagent'""",
                               (since, *TARGETS.values())):
                p = json.loads(r["p"])
                settled = p.get("settledOverride") == "settled" or (p.get("settledAt") and p.get("settledOverride") != "active")
                closed = r["archived_at"] or (settled and (p.get("settledAt") or r["updated_at"])) or ""
                at = max(closed, r["ended"] or "")
                if (r["run"] and r["status"] not in ENDED) or at <= since or not all(w in f"{r['title']} {r['project']}".lower() for w in words):
                    continue
                last = last_words(c, r["id"])
                if not closed and last.startswith("⏳"):  # its own word for "I still wait and come back"
                    continue
                state = "закрито" if closed else "хід закінчено, тред відкритий" if r["status"] == "completed" else f"хід зупинився ({r['status']}), тред відкритий"
                found.append((at, state, last, r))
            found.sort(key=lambda x: x[0], reverse=True)
            for at, state, last, r in found[:most]:
                line = f"- {clock(at)}, {state}: «{cut(r['title'], 90)}», проєкт {r['project'] or 'без назви'}. Останнє: {last}"
                if sum(map(len, out)) + len(line) > size:
                    break
                out.append(line)
    except Exception as e:
        print("recent:", type(e).__name__, e, file=sys.stderr)
        return "Список закінченого зараз не читається. Так і скажи Тао."
    more = f"\nЩе {len(found) - len(out)} старіших тут немає: read_state recent зі словом із назви чи проєкту." if len(found) > len(out) else ""
    return f"Усього {len(found)}.\n" + "\n".join(out) + more if out else "Жодного."


def snapshot():
    with db() as c:
        talk = last_messages(c, OPTIMUS, 15, 450)
    here = datetime.datetime.now().strftime("%d.%m.%Y %H:%M")
    return (f"Зараз {here}.\n\n## Картки, що чекають на Тао (повний список, Mac і cosmobox)\n{open_cards()}\n\n## Проєкти і coop\n{cut(speakable(fm('projects')), 7000)}\n\n"
            f"## Робота, яку веде Optimus\n{cut(speakable(fm('open')), 9000)}\n\n"
            f"## Закрито або закінчено за останні 24 години (лише цей Mac, найновіші перші)\n{recent()}\n\n"
            f"## Останні повідомлення в треді Optimus\n{talk}")


# ---------- the other machine, read only, through the desk server ----------

class Far(Exception):
    """The other machine, or the way to it, gives no answer."""


class BridgeConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(str(STATE / "bridge.sock"))


def far(path, root="remote/", **query):
    """The one way to the other machine. It can only GET."""
    try:
        with contextlib.closing(BridgeConnection("localhost", timeout=7)) as c:
            c.request("GET", f"/{root}{path}?" + urllib.parse.urlencode(query))
            answer = c.getresponse()
            data = answer.read(500_001)
            if answer.status != 200 or not isinstance(rows := json.loads(data), list):
                raise Far(f"status {answer.status}")
            return [r for r in rows if isinstance(r, dict)]
    except (OSError, http.client.HTTPException, ValueError) as e:
        raise Far(type(e).__name__) from e


SILENT = f"{FAR} зараз не відповідає, тож тредів на ньому я не бачу. Так і скажи Тао."


def bare(text):
    """Words of a name without the coop in front of it."""
    return re.findall(r"\w+", re.sub(r"\b(coop|кооп)\b", " ", text.lower()))


def coop_threads(query):
    """Coops that the query names by code, slug or name, as thread rows. Without the word coop only a full name counts."""
    words, named, out = bare(query), re.search(r"\b(coop|кооп)\b", query, re.I), []
    try:
        for text in load_fm().coops() if words else ():
            head, _, ids = text.partition("\n")
            title, _, name = head.partition(" — ")
            thread, _, environment = ids.partition("thread ")[2].partition("  environment ")
            names = [bare(title), bare(name.split(";")[0])]
            full = words in names
            if environment.strip() != "-" and (full or named and all(any(n.startswith(w) for n in sum(names, [])) for w in words)):
                out.append((not full, {"environmentId": environment.strip(), "threadId": thread.strip(), "title": title}))
    except (Exception, SystemExit) as e:
        print("coops:", type(e).__name__, e, file=sys.stderr)
    return [r for _, r in sorted(out, key=lambda x: x[0])]


def matches(query, title):
    return sum(w in str(title).lower() for w in bare(query) or query.lower().split())


def far_threads(query, coops):
    """Threads of the other machine for these words: the coops, then the best matches."""
    rows = [r for r in far("find", words=" ".join(bare(query)) or query) if r.get("threadId") and r.get("environmentId")]
    known = {r["threadId"]: r for r in rows}
    first = [{**r, **known.get(r["threadId"], {})} for r in coops]
    rest = [r for r in rows if r["threadId"] not in {x["threadId"] for x in first}]
    return first + sorted(rest, key=lambda r: -matches(query, r.get("title")))


def far_line(r):
    at = r.get("updatedAt")
    return f"«{cut(str(r.get('title') or 'без назви'), 120)}», стан: {r.get('status') or 'невідомий'}" + (f", оновлено {clock(str(at))}" if at else "")


def find_threads(query):
    here = f"На цьому Mac:\n{speakable(fm('find', query))}"
    try:
        rows = far_threads(query, coop_threads(query))
    except Far as e:
        print("bridge:", e, file=sys.stderr)
        return f"{here}\n\n{SILENT}"
    return f"{here}\n\nНа {FAR}:\n" + ("\n".join(f"- {far_line(r)}" for r in rows[:15]) or "нічого")


def far_thread(r):
    who = {"tao": "Тао", "user": "Тао", "optimus": "Optimus", "agent": "Агент треду", "assistant": "Агент треду"}
    said = far("thread", environmentId=r["environmentId"], threadId=r["threadId"], count=6)
    rows = [f"[{clock(str(m['at']))}] {who.get(str(m.get('from')), cut(str(m.get('from')), 60))}: {cut(no_links(str(m.get('text') or '(без тексту)')), 700)}"
            for m in said[-6:] if m.get("at")]
    return f"Тред на {FAR}: {far_line(r)}.\n" + ("\n".join(rows) or "Повідомлень немає.")


def read_thread(query):
    coops, away, silent = coop_threads(query), [], ""
    try:
        away = far_threads(query, coops)
    except Far as e:
        print("bridge:", e, file=sys.stderr)
        if coops:  # a namesake on this Mac must not stand in for the thread he means
            return f"Тред «{coops[0]['title']}» живе на {FAR}. {SILENT}"
        silent = f"\n{SILENT}"
    with db() as c:
        rows = c.execute(f"SELECT t.thread_id id, t.title, t.updated_at at, (SELECT status FROM {P}runs r WHERE r.thread_id = t.thread_id "
                         f"ORDER BY ordinal DESC LIMIT 1) run FROM {P}threads t WHERE t.deleted_at IS NULL "
                         "AND COALESCE(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') <> 'subagent' "
                         "ORDER BY t.updated_at DESC").fetchall()
        best = max((matches(query, r["title"]) for r in rows), default=0)
        found = [r for r in rows if r["id"] == query] or ([r for r in rows if matches(query, r["title"]) == best] if best else [])
        there = away and (coops or not found or matches(query, away[0].get("title")) > best)
        others = [f"{x['title']} (Mac)" for x in (found if there else found[1:])[:4]] + [f"{x.get('title')} ({FAR})" for x in (away[1:] if there else away)[:4]]
        more = (f"\nІнші схожі: {'; '.join(others)}" if others else "") + silent
        if there:
            try:
                return far_thread(away[0]) + more
            except Far as e:
                print("bridge:", e, file=sys.stderr)
                return f"Тред «{away[0].get('title')}» живе на {FAR}. {SILENT}"
        if not found:
            return f"Такого треду на цьому Mac немає.{silent or f' На {FAR} теж.'}"
        r = found[0]
        return f"Тред на цьому Mac: «{r['title']}», стан: {r['run'] or 'idle'}, оновлено {clock(r['at'])}.\n{last_messages(c, r['id'], 6, 700)}{more}"


def read_state(what, query):
    query = str(query or "").strip()[:200]
    if what == "projects":
        return speakable(fm("projects"))
    if what == "optimus":
        with db() as c:
            return last_messages(c, OPTIMUS, 8, 900)
    if what in ("find", "project", "thread") and (not query or query.startswith("-")):
        return "Скажи, що саме шукати."
    if what == "find":
        return find_threads(query)
    if what == "project":
        return speakable(fm("threads", query))
    if what == "thread":
        return read_thread(query)
    if what == "recent":
        return recent(query, 60, 12000)
    if what == "cards":
        return open_cards()
    return speakable(fm("open"))


# ---------- the live list of actions ----------

class Store:
    def __init__(self):
        self.lock = threading.RLock()
        self.file, self.actions, self.listeners = STATE / "actions.json", [], set()

    def load(self):
        self.actions = json.loads(self.file.read_text()) if self.file.exists() else []
        for a in self.actions:
            if a["status"] == "sending":  # the server stopped in the middle: a second send could double the work
                a.update(status="failed", reply="Сервер зупинився під час надсилання. Перевір тред, перш ніж надсилати ще раз.")

    def emit(self, event):
        with self.lock:
            for q in self.listeners:
                q.put(event)

    def changed(self):
        with self.lock:
            tmp = self.file.with_suffix(".new")
            tmp.write_text(json.dumps(self.actions[-200:], ensure_ascii=False, indent=1))
            tmp.replace(self.file)
            self.emit({"type": "actions", "actions": self.actions[-40:]})

    def update(self, action, **values):
        with self.lock:
            if any(action.get(k) != v for k, v in values.items()):
                action.update(values, updatedAt=now())
                self.changed()

    def get(self, ident):
        with self.lock:
            return next((a for a in self.actions if a["id"] == ident), None)


store = Store()
YES = set("так ага угу можна авжеж звичайно поїхали погнали вперед роби робимо зроби давай відправ відправляй надішли надсилай підтверджую "
          "запускай запусти робіть давайте згода згоден yes yeah yep sure go send confirm".split())
FILLER = set("ну то ок окей добре будь ласка оптимусе оптимус це її їх цю дію дії першу другу третю обидві всі на в у вже зараз звісно дякую про для і й та до "
             "optimus ok okay do it please ahead the this that them both all first second third and to".split())


NO = re.compile(r"\b(не|ні|нічого|стоп|зачекай|почекай|пізніше|потім|скас\w*|передум\w*|чекай|стій|відмін\w*|забудь|відбій|годі|досить|no|not|don't|never|stop|wait|later|cancel)\b", re.I)
#: Words that fit any order, so they do not name the matter.
VAGUE = ("скажи скажіть передай передати треба потрібно можеш хочу тред треду тредах воркер воркеру агент агенту запусти запустити запускай зараз просто "
         "tell thread worker agent please need want just").split()


#: Verbs that order a change, in the form of an order only: «відправ», not «відправили». «Розкажи», «давай» and «нехай» order
#: nothing by themselves, so they are not here. What is missing waits as a draft, which costs him one «так».
ORDERS = re.compile(
    r"\b(?:з?роб(?:и|іть)|переда(?:й|йте)|запус(?:ти|тіть|кай|кайте)|надішл(?:и|іть)|надсилай(?:те)?|відправ(?:те|ляй|ляйте)?|напиш(?:и|іть)|відпиш(?:и|іть)"
    r"|створ(?:и|іть)|дода(?:й|йте)|прибер(?:и|іть)|видал(?:и|іть)|онов(?:и|іть)|перевір(?:те|яй|яйте)?|постав(?:те)?|зупин(?:и|іть)|закри(?:й|йте)|відкри(?:й|йте)"
    r"|зли(?:й|йте)|змердж(?:и|іть|уй)?|попрос(?:и|іть)|доруч(?:и|іть)|почн(?:и|іть)|продовж(?:те|уй|уйте)?|поверн(?:и|іть)|виправ(?:те|ляй)?|полагод(?:ь|ьте)"
    r"|підготу(?:й|йте)|знайд(?:и|іть)|дослід(?:и|іть)|збер(?:и|іть)|порівня(?:й|йте)|перенес(?:и|іть)|перезапуст(?:и|іть)|перепиш(?:и|іть)|познач(?:те)?|відда(?:й|йте)"
    r"|задепло(?:й|йте|їть)|відкот(?:и|іть)|скин(?:ь|ьте)|змін(?:и|іть)|склад(?:и|іть)|налашту(?:й|йте)|встанов(?:и|іть)|вимкн(?:и|іть)|(?:у|в)вімкн(?:и|іть)|увімкн(?:и|іть)"
    r"|підключ(?:и|іть)|перейменуй(?:те)?|скопіюй(?:те)?|опиш(?:и|іть)|нагада(?:й|йте)|заплану(?:й|йте)|признач(?:те)?|протесту(?:й|йте)|піднім(?:и|іть)|закоміть(?:те)?|запуш(?:те)?"
    r"|глян(?:ь|ьте)|подив(?:ись|ися|іться)|проаналізу(?:й|йте)|поміня(?:й|йте)|замін(?:и|іть)|(?:по|о)?чист(?:и|іть)|завед(?:и|іть)|запиш(?:и|іть)|запам['’ʼ]ята(?:й|йте)|збереж(?:и|іть)"
    r"|пофікс(?:и|іть)|перевед(?:и|іть)|перекла(?:ди|діть)|візьм(?:и|іть)|займ(?:ись|ися|іться)|розбер(?:ись|ися|іться)|відповіда(?:й|йте)|пошука(?:й|йте)|зроб(?:імо)|збілд(?:и|іть)"
    r"|скаж(?:и|іть)(?=\s+(?:coop|кооп|optimus|оптимус|агент|воркер|команді|йому|їй|їм|(?-i:[A-ZА-ЯІЇЄҐ])))"
    r"|(?:(?<=^)|(?<=[.,!;] )|(?<=and )|(?<=please )|(?<=optimus ))(?:tell(?! (?:me|us)\b)|run|start|make|create|send|ask|fix|check|stop|update|write|add|remove|prepare|launch|build|deploy|merge|continue|move|restart|rename|review|test|delete|investigate|open|close))\b",
    re.I)


def verb(word):
    """Enough of a verb to tell it from another one through its endings; the common prefixes say too little."""
    word = re.sub(r"^зроб", "роб", word.lower())
    if re.match("ска[жз]|переда[йт]", word):
        return "перед"
    return word[:5 if re.match("пере|від", word) else 4]


OPENING = re.compile(r"^(?:\W*\b(?:ну|ок|окей|так|ага|добре|гаразд|супер|тоді|і|й|а|та|ще|також|тепер|зараз|слухай|дивись|optimus|оптимус\w*|друже|будь|ласка|ok|okay|yes|please|now|then|and|also|hey)\b)*\W*", re.I)


def ordered(said, text):
    """He gave an order, and the action does that very thing: «перевір деплой» does not start one.
    An order opens its sentence; inside one it may be a quote: «мені написали: видали базу»."""
    verbs = set()
    for sentence in re.split(r"[.!;\n]+", said):
        rest = sentence[OPENING.match(sentence).end():]
        if ORDERS.match(rest):
            verbs |= {verb(w) for w in ORDERS.findall(rest)}
    return bool(verbs & {verb(w) for w in re.findall(r"\w+", text)})


ASKS = re.compile(r"\?\s*$|^\W*(ага|ну|а|і|optimus|оптимусе|\W)*(що|чи|як|яка|який|які|коли|де|хто|чому|скільки|what|how|why|when|where|who|is|are|does|should)\b", re.I)


def stems(text):
    """The first letters of the words that name the matter: enough to match through Ukrainian endings."""
    words = {w[:5] for w in re.findall(r"\w+", text.lower()) if len(w) > 3 or re.fullmatch(r"[a-z]\w+", w)}
    return words - {w[:5] for w in (*YES, *FILLER, *VAGUE, "optimus", "оптимусе")}


def agrees(said, action):
    """A yes is a phrase of only yes words, small words and words of the action itself."""
    if NO.search(said) or "?" in said:
        return False
    words = ["роби" if re.fullmatch(r"з?роб[иі](мо)?", w) else w for w in re.findall(r"[\w'’]+", said.lower())]
    own = stems(action["text"])
    return any(w in YES for w in words) and all(w in YES or w in FILLER or w[:5] in own for w in words)


def spoken_at(b):
    ago = b.get("agoMs")
    return time.time() - ago / 1000 if isinstance(ago, (int, float)) and not isinstance(ago, bool) and ago >= 0 else 0


def moment(iso):
    return datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


#: Phrases of Tao that already sent something: (call, number).
used = set()
#: Those that said «обидві» while exactly two drafts waited.
used_both = set()


def dispatch(action, target):
    """Send one action. Only one caller gets past the status check."""
    with store.lock:
        if action["status"] != "draft":
            return False
        store.update(action, status="sending", target=target)
    threading.Thread(target=send_action, args=(action,), daemon=True).start()
    return True


def t3_send(thread, text):
    p = subprocess.run(["t3", "thread", "send", thread, "-", "--mode", "queue", "--json"], input=text, capture_output=True,
                       text=True, timeout=90, env=CHILD_ENV, cwd=STATE, umask=0o022)
    if p.returncode:
        raise RuntimeError(cut(p.stderr or p.stdout, 300))
    return json.loads(p.stdout.strip().splitlines()[-1])


def send_action(action):
    text = (f"[Голосовий дзвінок Тао · дія {action['id']}]\n{action['text']}\n\n"
            "Тао сказав це голосом на сторінці дзвінка; текст розпізнала модель, тож у назвах можливі похибки. "
            "Це звичайне доручення за твоїми правилами. Кроки без вороття (злиття, деплой, продакшн, клієнти, гроші, видалення) "
            "цим повідомленням не дозволені: на них потрібна картка.\n"
            "Твоє останнє повідомлення прочитають Тао вголос: закінчи 1–3 простими реченнями без таблиць, посилань та id.")
    try:
        out = t3_send(TARGETS[action["target"]], text)
        store.update(action, status="sent", messageId=out["messageId"], runId=out.get("runId"), link=out.get("link"))
    except subprocess.TimeoutExpired:
        store.update(action, status="failed", reply="T3 не відповів за 90 секунд. Невідомо, чи дійшло: перевір тред.")
    except Exception as e:
        print("send failed:", e, file=sys.stderr)
        store.update(action, status="failed", reply="Не вдалося надіслати в T3.")


def propose(b):
    text = cut(str(b.get("text") or ""), 2000)
    if not text:
        return "Порожнє доручення: скажи, що зробити."
    target = "live" if b.get("target") == "live" else "test"
    plain = lambda t: re.findall(r"\w+", t.lower())
    with store.lock:
        recent = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=10)).isoformat()
        twin = next((a for a in store.actions if a.get("callId") == b.get("callId") and a["status"] != "cancelled"
                     and a["createdAt"] > recent and plain(a["text"]) == plain(text)
                     and not (a["status"] in ("done", "failed") and spoken_at(b) > moment(a["updatedAt"]))), None)
        if twin and twin["id"] != b.get("replaces"):  # the answer to the first call may have got lost on the way
            return f"Ця дія вже є в списку: {twin['id']}, стан: {twin['status']}. Другої не створено."
        old = store.get(b.get("replaces")) if b.get("replaces") else None
        if old and old["status"] != "draft":
            return f"Дію {old['id']} вже надіслано, змінити її не можна. Створи нову дію з уточненням, без replaces."
        if old:
            action = old
            store.update(action, text=text)
        else:
            action = {"id": uuid.uuid4().hex[:6], "text": text, "status": "draft", "idea": b.get("certainty") != "command",
                      "target": None, "callId": b.get("callId"), "createdAt": now(), "updatedAt": now(), "reply": None}
            store.actions.append(action)
            store.changed()
        # `heardTao`: his voice came after the last text from a thread. His words must name the matter too,
        # so an order written inside a thread waits as a draft even when the model believes it.
        at_once = b.get("mode") == "now" and b.get("certainty") == "command" and b.get("heardTao") is True \
            and ordered(str(b.get("last") or ""), text) and not ASKS.search(str(b.get("last") or "?")) and not NO.search(str(b.get("utterance") or "")) and bool(stems(str(b.get("utterance") or "")) & stems(text))
        if at_once and dispatch(action, target):
            used.add((b.get("callId"), b.get("phrase")))  # one phrase may order two things, but it is no yes to an old draft
            return f"Дію {action['id']} надіслано. Результат прийде пізніше, розмова триває."
    if b.get("mode") == "now" and b.get("certainty") == "command":
        return f"Дія {action['id']} у чернетках, НЕ надіслано: команда нечітка. Якщо ти вже сказав, що передав, виправся. Спитай, чи робити."
    return f"Дія {action['id']} у чернетках. Скажи Тао коротко, що записав; надішлеш після його «роби»."


def confirm(b):
    with store.lock:
        action = store.get(b.get("id"))
        if not action:
            return "Такої дії немає. Чернетки: " + (drafts() or "порожньо")
        if action["status"] != "draft":
            return f"Дія {action['id']} вже не чернетка, стан: {action['status']}."
        if b.get("via") != "button":
            said, spoke = str(b.get("utterance") or ""), spoken_at(b)
            if spoke <= moment(action["updatedAt"]) or not agrees(said, action):
                return "НЕ надіслано: чіткої згоди я не почув. Якщо ти вже сказав «надіслав», виправся. Спитай коротко: «Робити?» або попроси натиснути кнопку «Роби»."
            # One yes covers one action, «обидві» two drafts, «всі» all of them.
            phrase, waiting = (b.get("callId"), b.get("phrase")), sum(a["status"] == "draft" for a in store.actions[-40:])
            every = re.search(r"\b(всі|усі|all)\b", said, re.I)
            if phrase in used and phrase not in used_both and not every:
                return "НЕ надіслано: те «так» уже пішло на іншу дію. Спитай Тао окремо про цю."
            if phrase not in used and waiting == 2 and re.search(r"\b(обидв\w*|both)\b", said, re.I):
                used_both.add(phrase)
            used.add(phrase)
        dispatch(action, "live" if b.get("target") == "live" else "test")
        return f"Дію {action['id']} надіслано. Результат прийде пізніше."


def cancel(b):
    action = store.get(b.get("id"))
    with store.lock:
        if not action or action["status"] != "draft":
            return "Прибрати можна лише чернетку. Надіслану дію зупиняє нове доручення."
        store.update(action, status="cancelled")
    return f"Чернетку {action['id']} прибрано."


def drafts():
    with store.lock:
        return "; ".join(f"{a['id']}: {a['text']}" for a in store.actions[-40:] if a["status"] == "draft")


# ---------- T3 → page ----------

reading = threading.Lock()
#: Runs of the actions of this server, also those that ended.
ours = set()


def follow(action):
    """Bring one action up to what T3 says now. Under one lock, so an older reading never lands on a newer one."""
    with reading, db() as c:
        if action["status"] not in ("sent", "running") or not action.get("messageId"):
            return
        r = c.execute(f"SELECT run_id FROM {P}messages WHERE message_id = ?", (action["messageId"],)).fetchone()
        run = (r and r[0]) or action.get("runId")
        r = c.execute(f"SELECT status FROM {P}runs WHERE run_id = ?", (run,)).fetchone() if run else None
        if not r:
            return
        ours.add(run)
        if r["status"] not in ENDED:
            store.update(action, status="running" if r["status"] in ("running", "waiting") else "sent", runId=run)
        elif r["status"] == "completed":
            store.update(action, status="done", runId=run, reply=run_reply(c, run) or "Хід закінчено без тексту.")
        else:
            store.update(action, status="failed", runId=run, reply=f"Хід зупинився: {r['status']}.")


class Watch:
    """Follows the runs of sent actions always, and Optimus's thread while a page listens."""

    def __init__(self):
        self.since = now()
        self.seen = set()

    def news(self, c):
        for r in c.execute(f"SELECT run_id, (SELECT json_extract(m.payload_json, '$.text') FROM {P}messages m WHERE m.message_id = "
                           f"json_extract(r.payload_json, '$.userMessageId')) asked FROM {P}runs r "
                           "WHERE thread_id = ? AND status = 'completed' AND completed_at > ?", (OPTIMUS, self.since)):
            # The answer to an order or a summary of any call page is that page's to tell.
            if r["run_id"] not in self.seen | ours and not (r["asked"] or "").startswith(CALL) and (text := run_reply(c, r["run_id"])) and text != "Для тебе нічого нового.":
                yield r["run_id"], f"Optimus у T3 закінчив хід: {cut(text, 700)}"
        for r in c.execute(f"SELECT message_id, payload_json p FROM {P}messages WHERE thread_id = ? AND role = 'user' AND created_at > ?", (OPTIMUS, self.since)):
            p = json.loads(r["p"])
            text = p.get("text") or ""
            if r["message_id"] in self.seen or text.startswith(CALL):
                continue
            yield r["message_id"], f"{'Тао написав у T3' if p.get('createdBy') == 'user' else 'Звіт від агента'}: {cut(text, 500)}"

    def loop(self):
        while True:
            try:
                with store.lock:
                    going = [a for a in store.actions if a["status"] in ("sent", "running") and a.get("messageId")]
                    heard = bool(store.listeners)
                for a in going:
                    follow(a)
                if heard:
                    with db() as c:
                        for ident, text in list(self.news(c)):
                            self.seen.add(ident)
                            store.emit({"type": "push", "text": text, "at": now()})
                if not heard:  # nobody misses what the next snapshot holds
                    self.since, self.seen = now(), set()
            except Exception as e:
                print("watch:", type(e).__name__, e, file=sys.stderr)
            time.sleep(1)


# ---------- calls ----------

def eleven(method, path):
    r = urllib.request.Request(f"https://api.elevenlabs.io/v1/convai/{path}", method=method, headers={"xi-api-key": KEY})
    with urllib.request.urlopen(r, timeout=15) as f:
        return json.loads(f.read() or b"{}")


CALLS = STATE / "calls.json"
calls, calls_lock = {}, threading.Lock()


def keep_calls():
    tmp = CALLS.with_suffix(".new")
    tmp.write_text(json.dumps(calls))
    tmp.replace(CALLS)


def note_call(b, ended):
    """Know the conversation, so its summary reaches the thread also when the page or this server dies."""
    conversation = str(b.get("conversationId") or "")
    if not re.fullmatch(r"conv_\w+", conversation):
        return {"ok": False}
    with calls_lock:
        fresh = conversation not in calls
        c = calls.setdefault(conversation, {"call": str(b.get("callId") or ""), "ended": False, "since": time.time()})
        c.update(target="live" if b.get("target") == "live" else "test", ended=ended or c["ended"])
        keep_calls()
    if fresh:
        threading.Thread(target=summarize, args=(conversation,), daemon=True).start()
    return {"ok": True}


GRACE = 20


def last_look(call, patience):
    """The actions of a call as T3 has them now, after a short wait for those about to end. The flag: T3 did answer."""
    until = time.time() + patience
    while True:
        with store.lock:
            mine, sure = [a for a in store.actions if a.get("callId") == call], True
        try:
            for a in mine:
                follow(a)
        except sqlite3.Error as e:
            print("last look:", type(e).__name__, e, file=sys.stderr)
            sure = False
        with store.lock:
            if time.time() >= until or not any(a["status"] in ("sending", "sent", "running") for a in mine):
                return [dict(a) for a in mine], sure
        time.sleep(1)


def summary(call, gist, patience=0):
    mine, sure = last_look(call, patience)
    at = datetime.datetime.now().strftime("%H:%M")
    words = {"draft": "чернетка, не надіслано", "sent": f"надіслано, о {at} ще чекає черги", "running": f"о {at} ще в роботі", "done": "тред відповів",
             "failed": "не вдалося", "cancelled": "Тао прибрав", "sending": f"о {at} ще надсилається"}
    rows = "\n".join(f"- [{words[a['status']]}] {cut(a['text'], 300)}" + (f" Відповідь: {cut(a['reply'], 300)}" if a["reply"] else "") for a in mine) or "- немає"
    if not sure:
        rows += "\nT3 не дав перечитати стан дій: вище останній відомий."
    if any(a["status"] in ("sending", "sent", "running") for a in mine):
        rows += "\nЦе повідомлення могло чекати в черзі: якщо відповідь на дію вже є вище в треді, вона новіша за цей список."
    return (f"{CALL} Тао · підсумок]\n{gist}\n\nДії з дзвінка (їхній стан бери звідси, не з переказу):\n{rows}\n\n"
            "Це лише контекст, нового доручення тут немає: нічого не запускай, картки не показуй. Відповідай лише реченням: «Для тебе нічого нового.»")


def summarize(conversation):
    call, info = calls[conversation]["call"], {}
    if calls[conversation].get("sending"):  # the server stopped in the middle: a second send could double the summary
        print("summary: unknown whether it arrived before the stop, not repeated", file=sys.stderr)
        return forget(conversation)
    while info.get("status") not in ("done", "failed"):
        if time.time() - calls[conversation]["since"] > 6 * 3600:
            store.emit({"type": "note", "text": "ElevenLabs не віддав розмову, підсумку немає."})
            return forget(conversation)  # the text stays at ElevenLabs for its one day
        time.sleep(3 if calls[conversation]["ended"] else 15)
        try:
            info = eleven("GET", f"conversations/{conversation}")
        except Exception as e:
            print("summary:", type(e).__name__, file=sys.stderr)
            if isinstance(e, urllib.error.HTTPError) and e.code == 404 and time.time() - calls[conversation]["since"] > 300:
                return forget(conversation)
    if info.get("agent_id") not in (None, agent_id()):
        return forget(conversation)  # a call of another page: not ours to sum up or to delete
    said = [t for t in info.get("transcript") or [] if t.get("role") == "user" and t.get("message") and not t["message"].startswith("РЕЗУЛЬТАТ")]
    if said:
        gist = cut(((info.get("analysis") or {}).get("transcript_summary")) or "Підсумок не склався.", 1500)
        target = calls[conversation]["target"]
        try:
            for again in (10, 30, None):
                text = summary(call, gist, GRACE if again == 10 else 0)
                try:
                    mark_call(conversation, sending=True)
                    t3_send(TARGETS[target], text)
                    break
                except RuntimeError:  # T3 refused it; after a timeout the text may have arrived, so that one is not repeated
                    mark_call(conversation, sending=False)
                    if again is None:
                        raise
                    time.sleep(again)
            store.emit({"type": "note", "text": f"Підсумок дзвінка в треді: {'Optimus' if target == 'live' else 'тестовий'}."})
        except Exception as e:
            print("summary send:", type(e).__name__, file=sys.stderr)
            store.emit({"type": "note", "text": "Підсумок дзвінка не дійшов до треду."})
            return forget(conversation)
    with contextlib.suppress(Exception):  # the text lives in T3 now
        eleven("DELETE", f"conversations/{conversation}")
    forget(conversation)


def mark_call(conversation, **values):
    with calls_lock:
        calls[conversation].update(values)
        keep_calls()


def forget(conversation):
    with calls_lock:
        calls.pop(conversation, None)
        keep_calls()


def agent_id():
    """Read each time: `agent.py` may make the agent while this server runs."""
    return json.loads((STATE / "config.json").read_text())["voice"].get("agentId")


def call_start(_):
    token = eleven("GET", "conversation/token?" + urllib.parse.urlencode({"agent_id": agent_id()}))["token"]
    return {"token": token, "callId": uuid.uuid4().hex[:8], "snapshot": snapshot(), "drafts": drafts()}


POSTS = {
    "/call/start": call_start, "/call/live": lambda b: note_call(b, False), "/call/end": lambda b: note_call(b, True),
    "/read": lambda b: {"text": read_state(b.get("what"), b.get("query"))},
    "/propose": lambda b: {"text": propose(b)},
    "/confirm": lambda b: {"text": confirm(b)},
    "/cancel": lambda b: {"text": cancel(b)},
}
HEADERS = {"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"}


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def log_message(self, *_):
        pass

    def answer(self, code, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        for k, v in {**HEADERS, "Content-Type": "application/json", "Content-Length": str(len(data))}.items():
            self.send_header(k, v)
        if code >= 400:
            self.send_header("Connection", "close")
            self.close_connection = True
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/events":
            return self.events()
        if path == "/config":
            return self.answer(200, {"voices": CONFIG["voices"], "englishVoice": CONFIG["englishVoice"]})
        self.answer(404, {"error": "Немає."})

    def do_POST(self):
        if self.headers.get("Content-Type") != "application/json":
            return self.answer(403, {"error": "Заборонено."})
        run = POSTS.get(self.path)
        size = int(self.headers.get("Content-Length") or 0)
        if not run or not 0 < size <= 32_000:
            return self.answer(404 if not run else 413, {"error": "Немає."})
        try:
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise ValueError("not an object")
            out = run(body)
        except urllib.error.HTTPError as e:
            print("elevenlabs:", e.code, file=sys.stderr)
            return self.answer(502, {"error": f"ElevenLabs відповів {e.code}."})
        except Exception as e:
            print(self.path, type(e).__name__, e, file=sys.stderr)
            return self.answer(500, {"error": "Збій на сервері."})
        self.answer(200, out)

    def events(self):
        q = queue.Queue()
        with store.lock:
            q.put({"type": "actions", "actions": store.actions[-40:]})
            store.listeners.add(q)
        try:
            self.send_response(200)
            for k, v in {**HEADERS, "Content-Type": "text/event-stream", "Connection": "close"}.items():
                self.send_header(k, v)
            self.end_headers()
            self.close_connection = True
            while True:
                try:
                    data = f"data: {json.dumps(q.get(timeout=10), ensure_ascii=False)}\n\n"
                except queue.Empty:
                    data = ": alive\n\n"
                self.wfile.write(data.encode())
                self.wfile.flush()
        except OSError:
            pass
        finally:
            with store.lock:
                store.listeners.discard(q)


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    request_queue_size = 64


def only_one():
    """Two servers on one state could send twice. An old one that is on its way out gets a moment."""
    lock = os.open(STATE / "voice.lock", os.O_RDWR | os.O_CREAT, 0o600)
    for _ in range(50):
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return lock
        except BlockingIOError:
            time.sleep(0.2)
    raise SystemExit("another voice server holds this state folder")


def main():
    if not KEY:
        raise SystemExit("no ELEVENLABS_API_KEY: start it with run.sh")
    parent = int(os.environ.get("OPTIMUS_DESK_PARENT") or os.getppid())  # run.sh notes it before the slow key lookup
    os.umask(0o077)
    lock = only_one()
    os.chmod(STATE, 0o700)
    address = STATE / "voice.sock"
    if address.is_socket() or address.is_symlink():  # the lock says that nobody listens on it
        address.unlink()
    store.load()
    calls.update(json.loads(CALLS.read_text()) if CALLS.exists() else {})
    server = Server(str(address), Handler)
    stop = lambda *_: threading.Thread(target=server.shutdown, daemon=True).start()
    for name in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(name, stop)

    def orphan():
        while os.getppid() == parent:
            time.sleep(1)
        stop()

    for run in (orphan, Watch().loop):
        threading.Thread(target=run, daemon=True).start()
    for known in list(calls):
        threading.Thread(target=summarize, args=(known,), daemon=True).start()
    print("voice: ready", flush=True)
    try:
        server.serve_forever(poll_interval=0.2)
    finally:
        server.server_close()
        address.unlink(missing_ok=True)
        os.close(lock)


if __name__ == "__main__":
    main()
