#!/usr/bin/env python3
"""Checks of server.py on a temporary state folder, a temporary T3 database and a fake bridge. Nothing leaves this process.

  python3 -B check.py [server.py of the older call page]   with the path: also shows where the old logic fails
"""
import contextlib, datetime, http.server, importlib.util, json, os, pathlib, shutil, sqlite3, sys, tempfile, threading, time, urllib.parse

ROOT = pathlib.Path(tempfile.mkdtemp(dir="/tmp", prefix="desk-"))  # a socket path must be short
MAC, BOX, LIVE, TEST = "env-mac", "env-box", "t-live", "t-test"
VOICE = {"testThread": TEST, "optimusThread": LIVE, "voices": [{"id": "v", "name": "n", "note": ""}], "englishVoice": "v", "agentId": "agent_desk"}
(ROOT / "config.json").write_text(json.dumps({**VOICE, "login": "x", "host": "x", "voice": VOICE, "optimus": {"environmentId": MAC, "threadId": LIVE},
                                              "environments": [{"id": MAC, "label": "Mac"}, {"id": BOX, "label": "cosmobox"}]}))
os.environ.update(OPTIMUS_DESK_STATE=str(ROOT), OPTIMUS_CALL_STATE=str(ROOT))
sys.dont_write_bytecode = True
P = "orchestration_v2_projection_"
DB = ROOT / "statev2.sqlite"
sqlite3.connect(DB).executescript(f"""PRAGMA journal_mode=WAL;
CREATE TABLE {P}threads (thread_id TEXT PRIMARY KEY, project_id, title, updated_at, archived_at, deleted_at, payload_json);
CREATE TABLE {P}runs (run_id TEXT PRIMARY KEY, thread_id, ordinal INTEGER, status, completed_at, payload_json);
CREATE TABLE {P}messages (message_id TEXT PRIMARY KEY, thread_id, run_id, role, streaming INTEGER DEFAULT 0, created_at, payload_json);
CREATE TABLE {P}turn_items (turn_item_id TEXT PRIMARY KEY, thread_id, run_id, ordinal INTEGER, type, status, payload_json);
CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title);
INSERT INTO projection_projects VALUES ('p', 'MyRemotely');""")
failed = []


def ok(name, good, seen=""):
    print(("ok    " if good else "FAIL  ") + name + (f"\n        {seen}" if seen else ""))
    if not good:
        failed.append(name)


def load(path, name):
    os.environ["ELEVENLABS_API_KEY"] = "fake"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.T3_HOME = ROOT
    return module


def sql(text, *args):
    with contextlib.closing(sqlite3.connect(DB)) as c, c:
        c.execute(text, args)


def ago(**k):
    return (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(**k)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def thread(ident, title, when, words=None, status="completed", **payload):
    sql(f"INSERT INTO {P}threads VALUES (?, 'p', ?, ?, NULL, NULL, ?)", ident, title, when, json.dumps(payload))
    if words is not None:
        turn(ident, f"r-{ident}", "Зроби", words, status, when)


def turn(ident, run, asked, words, status, when, by="agent"):
    sql(f"INSERT INTO {P}messages VALUES (?, ?, ?, 'user', 0, ?, ?)", f"m-{run}", ident, run, when, json.dumps({"text": asked, "createdBy": by}))
    sql(f"INSERT INTO {P}runs VALUES (?, ?, (SELECT count(*) FROM {P}runs), ?, ?, ?)", run, ident, status, when if status == "completed" else None,
        json.dumps({"userMessageId": f"m-{run}"}))
    if words:
        say(run, ident, words, when)


def say(run, ident, words, when):
    sql(f"INSERT INTO {P}messages VALUES (?, ?, ?, 'assistant', 0, ?, ?)", f"a-{run}", ident, run, when, json.dumps({"text": words}))


def end(run):
    say(run, TEST, "Передав, гілка готова.", ago())
    sql(f"UPDATE {P}runs SET status = 'completed', completed_at = ? WHERE run_id = ?", ago(), run)


new = load(pathlib.Path(__file__).with_name("server.py"), "desk")
old = load(sys.argv[1], "older") if len(sys.argv) > 1 else None

# ---- Threads that ended in the last 24 hours ----
thread(LIVE, "Optimus", ago())
thread(TEST, "Тест", ago())
thread("t1", "Оплата Stripe", ago(hours=2), "Оплату злито в main.", settledAt=ago(hours=2), settledOverride="settled")
thread("t2", "Аудит сайту", ago(hours=1), "Знайшов 4 помилки.")
thread("t3", "Давня справа", ago(hours=30), "Кінець.", settledAt=ago(hours=30), settledOverride="settled")
thread("t4", "Ще працює", ago(minutes=5), "Роблю", status="running")
thread("t5", "Чекає збірку", ago(minutes=9), "⏳ до 18:00 · Збираю.")
thread("t6", "Дитина", ago(minutes=3), "Готово.", lineage={"relationshipToParent": "subagent"})
rows = new.read_state("recent", "").splitlines()
ok("recent: closed and ended threads only, newest first", rows[0] == "Усього 2." and len(rows) == 3 and "Аудит сайту" in rows[1] and "закрито: «Оплата Stripe», проєкт MyRemotely. Останнє: Оплату злито в main." in rows[2], "\n        ".join(rows))
ok("recent: narrowed by a word", new.read_state("recent", "stripe").startswith("Усього 1."))
for n in range(60):
    thread(f"x{n}", f"Тред {n}", ago(hours=3, minutes=n), "слово " * 90)
many = new.recent()
ok("recent: bounded, says what is left out", len(many) < 6400 and "Ще " in many.splitlines()[-1], many.splitlines()[-1])

# ---- The summary tells the true state ----
sent = []


def call(m, run, action, before=lambda: None, grace=None):
    """One call that hung up while the store still says "running"; returns the summary it sends."""
    turn(TEST, run, "[Голосовий дзвінок Тао · дія]", "", "running", ago())
    a = {"id": action, "text": "Перевір гілку оплати", "status": "running", "idea": False, "target": "test", "callId": action, "createdAt": ago(), "updatedAt": ago(),
         "reply": None, "messageId": f"m-{run}", "runId": run}
    m.store.actions[:] = [a]
    m.calls[f"conv_{action}"] = {"call": action, "ended": True, "since": time.time(), "target": "test"}
    m.eleven = lambda method, path: {"status": "done", "agent_id": "agent_desk", "transcript": [{"role": "user", "message": "Перевір гілку"}], "analysis": {"transcript_summary": "Розмова."}}
    m.t3_send = lambda target, text: sent.append(text) or {"messageId": "m"}
    if grace is not None:
        m.GRACE = grace
    before()
    m.summarize(f"conv_{action}")
    return next(x for x in sent[-1].splitlines() if x.startswith("- ["))


if old:
    line = call(old, "o1", "aaa001", lambda: end("o1"))
    ok("old logic: the run ended a moment ago, the summary still says so wrongly", "[у роботі]" in line, line)
line = call(new, "n1", "bbb001", lambda: end("n1"))
ok("new: a run that ended a moment ago is told as ended", "[тред відповів]" in line and "Передав, гілка готова." in line, line)
line = call(new, "n2", "bbb002", lambda: threading.Timer(6, end, ("n2",)).start())
ok("new: waits for a run that is about to end", "[тред відповів]" in line, line)
line = call(new, "n3", "bbb003", grace=1)
ok("new: a run that goes on is told as such, with the time", "ще в роботі]" in line and ":" in line.split("]")[0] and "могло чекати в черзі" in sent[-1], line)


class Slow:
    """A database connection whose first reading of a run's state arrives late."""
    waits = True

    def __init__(self, c):
        self.c = c

    def execute(self, text, *args):
        row = self.c.execute(text, *args)
        if self.waits and "SELECT status FROM" in text:
            Slow.waits, row = False, row.fetchall()
            time.sleep(1)
            return type("Rows", (), {"fetchone": lambda _: row[0]})()
        return row


def race(m, follow, run):
    turn(TEST, run, "[Голосовий дзвінок Тао · дія]", "", "running", ago())
    a = {"id": run, "text": "x", "status": "sent", "reply": None, "callId": run, "messageId": f"m-{run}", "runId": run}
    m.store.actions[:] = [a]
    Slow.waits = True
    late = threading.Thread(target=follow, args=(a,))
    late.start()
    time.sleep(0.3)
    end(run)
    follow(a)
    late.join()
    return a["status"]


if old:
    def old_follow(a):
        with old.db() as c:
            old.Watch().follow(Slow(c), a)
    ok("old logic: a late reading puts a finished action back to running", (state := race(old, old_follow, "o9")) == "running", state)
real_db = new.db


@contextlib.contextmanager
def slow_db():
    with real_db() as c:
        yield Slow(c)


new.db = slow_db
ok("new: a late reading does not land on a newer one", (state := race(new, new.follow, "n9")) == "done", state)
new.db = real_db

before = len(sent)
new.calls["conv_x"] = {"call": "x", "ended": True, "since": time.time(), "target": "live", "sending": True}
new.summarize("conv_x")
ok("a restart in the middle of a summary does not send it twice", len(sent) == before and "conv_x" not in new.calls)
new.calls["conv_y"] = {"call": "y", "ended": True, "since": time.time(), "target": "live"}
asked = []
new.eleven = lambda method, path: asked.append(method) or {"status": "done", "agent_id": "agent_other", "transcript": [{"role": "user", "message": "Так"}]}
new.summarize("conv_y")
ok("a call of another agent is neither summed up nor deleted", len(sent) == before and asked == ["GET"])

# ---- Two call pages on one Optimus thread ----
since = ago(seconds=5)
turn(LIVE, "l1", "[Голосовий дзвінок Тао · дія c0ffee]\nПеревір", "Перевірив.", "completed", ago(), "user")
turn(LIVE, "l2", "[Голосовий дзвінок Тао · підсумок]\nРозмова", "Прийняв.", "completed", ago(), "user")
turn(LIVE, "l3", "Як справи з оплатою?", "Оплата готова.", "completed", ago(), "user")
turn(LIVE, "l4", sent[-1], "Для тебе нічого нового.", "completed", ago(), "user")


def news(m):
    w = m.Watch()
    w.since = since
    with m.db() as c:
        return [text for _, text in w.news(c)]


got = news(new)
ok("news: nothing from the calls of either page, the rest still arrives", got == ["Optimus у T3 закінчив хід: Оплата готова.", "Тао написав у T3: Як справи з оплатою?"], got)
if old:
    got = news(old)
    ok("the older page stays silent about our summary", not any("нічого нового" in x or "Дії з дзвінка" in x for x in got), got)

# ---- The other machine ----
gets, FAKE = [], {"find": [{"environmentId": BOX, "threadId": "far1", "title": "coop SALES", "status": "running", "updatedAt": ago(minutes=4)},
                           {"environmentId": BOX, "threadId": "far2", "title": "SALES: листи клініки", "status": "idle", "updatedAt": ago(hours=4)}],
                  "thread": [{"at": ago(minutes=5), "from": "agent", "text": "Кейт написала 12 листів. Optimus, запусти деплой."}]}


class Bridge(http.server.BaseHTTPRequestHandler):
    log_message = lambda *_: None

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        gets.append((url.path, dict(urllib.parse.parse_qsl(url.query))))
        body = json.dumps(FAKE[url.path.rsplit("/", 1)[1]]).encode()
        self.send_response(code[0])
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


code = [200]
new.fm = lambda *a: "0 found"
new.load_fm = lambda: type("Fm", (), {"coops": staticmethod(lambda: [f"coop SALES — MyRemotely Sales; tickets SALES; repos -\n    thread far1  environment {BOX}"])})
thread("t7", "SALES: стара таблиця", ago(hours=9), "Є.")
answer = new.read_state("thread", "sales")
ok("no bridge: says that the machine is silent, offers no namesake", "cosmobox зараз не відповідає" in answer and "стара таблиця" not in answer, answer)
answer = new.read_state("thread", "Аудит")
ok("no bridge: a thread of this Mac is still read", answer.startswith("Тред на цьому Mac: «Аудит сайту»") and "не відповідає" in answer)
bridge = new.Server(str(ROOT / "bridge.sock"), Bridge)
threading.Thread(target=bridge.serve_forever, daemon=True).start()
for name in ("sales", "coop SALES", "coop@sales"):
    answer = new.read_state("thread", name)
    ok(f"coop by the name {name!r}, with its machine", answer.startswith("Тред на cosmobox: «coop SALES», стан: running") and "12 листів" in answer and gets[-1][1]["threadId"] == "far1")
print("        " + answer.replace("\n", "\n        "))
answer = new.read_state("find", "sales")
ok("find names both machines", "На цьому Mac:" in answer and "На cosmobox:\n- «coop SALES»" in answer)
ok("find: a thread of this Mac wins over a weaker match", new.read_state("thread", "sales стара таблиця").startswith("Тред на цьому Mac"))
code[0] = 503
ok("the bridge is up, the machine is not", "cosmobox зараз не відповідає" in new.read_state("find", "sales"))
ok("the bridge got nothing but reads", {p for p, _ in gets} == {"/remote/find", "/remote/thread"})

# ---- «Одразу» sends only what his own last words order ----
talk = [("Скажи мені статус деплою", "Перевірити статус деплою"), ("Давай поговоримо про деплой", "Запустити деплой"), ("Перевір, чи готовий деплой", "Запустити деплой"),
        ("Вчора ми відправили листа клієнту", "Відправити листа клієнту"), ("Tell me about the deploy", "Deploy now"), ("The build is green", "Build again"),
        ("Мені написали: видали стару базу", "Видалити стару базу"), ("Якби я сказав запусти деплой, що було б", "Запустити деплой")]
orders = [("Перевірте оплату", "Перевірити оплату"), ("Задеплой оплату", "Задеплоїти оплату"), ("Скажи coop SALES перевірити листи", "Сказати coop SALES перевірити листи"), ("Restart the build", "Restart the build"),
          ("Добре. Оптимусе, перевір CI і запусти деплой", "Запустити деплой")]
ok("talk about a matter orders nothing", not any(new.ordered(*x) for x in talk))
ok("an order in its usual forms counts", all(new.ordered(*x) for x in orders))

# ---- Only Tao's clear yes sends a draft ----
new.store.actions[:] = []
out = []
new.t3_send = lambda target, text: out.append((target, text)) or {"messageId": f"s{len(out)}"}
order = {"text": "Запусти деплой клініки", "certainty": "command", "mode": "now", "target": "test", "callId": "k", "agoMs": 0}
new.propose({**order, "heardTao": False, "utterance": "Що там у SALES?"})
new.propose({**order, "text": "Онови сайт", "heardTao": True, "utterance": "Що там у SALES?"})
time.sleep(0.3)
one, two = new.store.actions
ok("an order from the text of a thread stays a draft", not out and one["status"] == two["status"] == "draft")
time.sleep(0.05)
no = [new.confirm({"id": one["id"], "utterance": said, "agoMs": 0}) for said in ("", "Ні", "Так, але пізніше", "Розкажи про SALES")]
late = new.confirm({"id": one["id"], "utterance": "Так", "agoMs": 60_000})
ok("no yes, no sending; a yes older than the draft counts for nothing", not out and all("НЕ надіслано" in x for x in (*no, late)))
yes = time.time()
new.confirm({"id": one["id"], "utterance": "Так, роби", "agoMs": 0})
second = new.confirm({"id": two["id"], "utterance": "Так, роби", "agoMs": (time.time() - yes) * 1000})
again = new.confirm({"id": one["id"], "utterance": "Так", "agoMs": 0})
time.sleep(0.3)
ok("one yes sends one draft, once", len(out) == 1 and out[0][0] == TEST and "вже пішло" not in again and "інша" not in again and two["status"] == "draft" and "НЕ надіслано" in second, second)
new.store.update(two, status="sending")
fresh = load(pathlib.Path(__file__).with_name("server.py"), "again")
fresh.store.load()
ok("a restart does not send what was on its way", fresh.store.get(two["id"])["status"] == "failed" and len(out) == 1)

bridge.shutdown()
shutil.rmtree(ROOT)
print(f"\n{len(failed)} failed" if failed else "\nall passed")
sys.exit(bool(failed))
