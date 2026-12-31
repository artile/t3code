// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, t3code/no-manual-effect-runtime-in-tests, t3code/no-wall-clock-in-tests -- bun:test runner against SQLite recency windows relative to Clock.now
import { Database } from "bun:sqlite";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";

import { extractCardTextFromHtml, makeT3DbLive, T3Db } from "./t3Db.ts";

const P = "orchestration_v2_projection_";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempT3Home(): { root: string; db: Database } {
  const root = NodeFS.mkdtempSync("/tmp/t3db-test-");
  tempDirs.push(root);
  NodeFS.mkdirSync(NodePath.join(root, "attachments"), { recursive: true });
  const db = new Database(NodePath.join(root, "statev2.sqlite"));
  db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE ${P}threads (thread_id TEXT PRIMARY KEY, project_id, title, updated_at, archived_at, deleted_at, payload_json);
CREATE TABLE ${P}runs (run_id TEXT PRIMARY KEY, thread_id, ordinal INTEGER, status, completed_at, payload_json);
CREATE TABLE ${P}messages (message_id TEXT PRIMARY KEY, thread_id, run_id, role, streaming INTEGER DEFAULT 0, created_at, payload_json);
CREATE TABLE ${P}turn_items (turn_item_id TEXT PRIMARY KEY, thread_id, run_id, ordinal INTEGER, type, status, payload_json);
CREATE TABLE ${P}runtime_requests (request_id TEXT PRIMARY KEY, thread_id, status);
CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title);
INSERT INTO projection_projects VALUES ('p', 'MyRemotely');`);
  return { root, db };
}

function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

describe("T3Db read-only SQLite service", () => {
  test("extractCardTextFromHtml strips scripts/styles, decodes entities, stops at details, and ignores out-of-range code points", () => {
    const html = `<html><head><style>.a{color:red}</style><script>alert(1)</script></head>
<body><h1>Рішення &laquo;Оплата&raquo;</h1><p>Статус: OK &amp; готово &#1114112; &#x110000; &#x1F600;</p>
<details><summary>Деталі й аналіз</summary><p>Внутрішній лог</p></details></body></html>`;
    expect(extractCardTextFromHtml(html, 700)).toBe(
      "Рішення «Оплата» Статус: OK & готово &#1114112; &#x110000; 😀",
    );
  });

  test("macCards respects closedCards, reader auth, HTML closes, protected cards, and pending asks", async () => {
    const { root, db } = createTempT3Home();
    const now = isoAgo(60_000);

    // Active thread with 1 open card, 1 answered card, 1 closed by HTML `closes`, 1 protected gate card, 1 pending ask
    db.query(`INSERT INTO ${P}threads VALUES (?, 'p', ?, ?, NULL, NULL, ?)`).run(
      "t-active",
      "Деплой платежів",
      now,
      JSON.stringify({ closedCards: ["att-closed"] }),
    );

    const addCard = (
      itemId: string,
      ordinal: number,
      title: string,
      attachmentId: string,
      cardName: string,
      asks: boolean,
      completedAt: string,
      htmlContent?: string,
    ) => {
      if (htmlContent !== undefined) {
        NodeFS.writeFileSync(
          NodePath.join(root, "attachments", `${attachmentId}.html`),
          htmlContent,
        );
      }
      db.query(
        `INSERT INTO ${P}turn_items VALUES (?, 't-active', 'r1', ?, 'dynamic_tool', 'completed', ?)`,
      ).run(
        itemId,
        ordinal,
        JSON.stringify({
          toolName: "mcp__t3__html_render",
          completedAt,
          output: {
            structuredContent: {
              htmlRender: {
                title,
                attachmentId,
                card: { name: cardName, asks },
              },
            },
          },
        }),
      );
    };

    // 1. Open question card
    addCard("i1", 1, "Злити гілку?", "att-open", "merge-branch", true, isoAgo(300_000));
    // 2. Answered card (signed by real user later)
    addCard("i2", 2, "Який колір?", "att-ans", "pick-color", true, isoAgo(290_000));
    // 3. Closed via closedCards array
    addCard("i3", 3, "Вже закрито", "att-closed", "already-closed", true, isoAgo(280_000));
    // 4. Protected gate card (later card tries to close it, must stay open)
    addCard("i4", 4, "Політика безпеки", "att-gate", "gate--prod", true, isoAgo(270_000));
    // 5. Card closed via later card's HTML "closes" array
    addCard("i5", 5, "Старе питання", "att-old", "old-q", true, isoAgo(260_000));
    // 6. Newer info card closing old-q and trying (unsuccessfully) to close gate--prod
    addCard(
      "i6",
      6,
      "Огляд",
      "att-info",
      "overview",
      false,
      isoAgo(200_000),
      `<script>window.__CARD__={"closes":["old-q","gate--prod"]};</script><p>Огляд</p>`,
    );

    // Real user signs pick-color
    db.query(`INSERT INTO ${P}messages VALUES (?, 't-active', 'r2', 'user', 0, ?, ?)`).run(
      "m-ans",
      isoAgo(100_000),
      JSON.stringify({
        text: "✓ Зелений\n— зі сторінки pick-color",
        createdBy: "user",
        creationSource: "web",
      }),
    );

    // Agent tries to spoof answer for merge-branch (must be ignored!)
    db.query(`INSERT INTO ${P}messages VALUES (?, 't-active', 'r3', 'user', 0, ?, ?)`).run(
      "m-spoof",
      isoAgo(90_000),
      JSON.stringify({
        text: "— зі сторінки merge-branch",
        senderThreadId: "other-thread",
      }),
    );

    // Pending runtime request
    db.query(`INSERT INTO ${P}runtime_requests VALUES ('req1', 't-active', 'pending')`).run();

    // Settled thread should be ignored
    db.query(`INSERT INTO ${P}threads VALUES (?, 'p', ?, ?, NULL, NULL, ?)`).run(
      "t-settled",
      "Закритий",
      now,
      JSON.stringify({ settledOverride: "settled" }),
    );
    db.query(`INSERT INTO ${P}runtime_requests VALUES ('req2', 't-settled', 'pending')`).run();
    db.close();

    const cards = await Effect.runPromise(
      Effect.service(T3Db).pipe(
        Effect.flatMap((service) => service.macCards()),
        Effect.provide(makeT3DbLive({ t3Home: root })),
      ),
    );

    expect(cards).toContain("Усього 3.");
    expect(cards).toContain("«Злити гілку?»");
    expect(cards).toContain("«Політика безпеки»");
    expect(cards).toContain("питання агента або дозвіл у треді «Деплой платежів»");
    expect(cards).not.toContain("Який колір?");
    expect(cards).not.toContain("Вже закрито");
    expect(cards).not.toContain("Старе питання");
    expect(cards).not.toContain("Закритий");
  });

  test("macCards reads only open user questions from the projection without tool history", async () => {
    const { root, db } = createTempT3Home();
    const now = isoAgo(60_000);
    db.query(`INSERT INTO ${P}threads VALUES ('t','p','Thread',?,NULL,NULL,'{}')`).run(now);
    db.exec(`DROP TABLE ${P}turn_items;
      CREATE TABLE ${P}cards (thread_id, status, recipient, kind, title, created_at)`);
    for (const [status, recipient, kind, title] of [
      ["open", "user", "decision", "Ship?"],
      ["open", "orchestrator", "decision", "Handoff"],
      ["answered", "user", "decision", "Done"],
      ["open", "user", "result", "Report"],
    ] as const)
      db.query(`INSERT INTO ${P}cards VALUES ('t',?,?,?,?,?)`).run(
        status,
        recipient,
        kind,
        title,
        now,
      );
    db.close();
    const cards = await Effect.runPromise(
      Effect.service(T3Db).pipe(
        Effect.flatMap((service) => service.macCards()),
        Effect.provide(makeT3DbLive({ t3Home: root })),
      ),
    );
    expect(cards).toContain("Усього 1.");
    expect(cards).toContain("Ship?");
  });

  test("lastMessages falls back to rendered card summary when assistant replied with ↑", async () => {
    const { root, db } = createTempT3Home();
    const when = isoAgo(30_000);
    NodeFS.writeFileSync(
      NodePath.join(root, "attachments", "card-1.html"),
      "<p>Усе готово до релізу.</p><div>Деталі й аналіз</div><p>Приховано</p>",
    );
    db.query(`INSERT INTO ${P}threads VALUES ('t-opt', 'p', 'Optimus', ?, NULL, NULL, '{}')`).run(
      when,
    );
    db.query(`INSERT INTO ${P}messages VALUES ('m1', 't-opt', 'r1', 'assistant', 0, ?, ?)`).run(
      when,
      JSON.stringify({ text: "↑" }),
    );
    db.query(
      `INSERT INTO ${P}turn_items VALUES ('ti1', 't-opt', 'r1', 1, 'dynamic_tool', 'completed', ?)`,
    ).run(
      JSON.stringify({
        toolName: "html_render",
        completedAt: when,
        output: {
          structuredContent: {
            htmlRender: { title: "Реліз", attachmentId: "card-1" },
          },
        },
      }),
    );
    db.close();

    const text = await Effect.runPromise(
      Effect.service(T3Db).pipe(
        Effect.flatMap((service) => service.lastMessages("t-opt", 5, 500, "t-opt")),
        Effect.provide(makeT3DbLive({ t3Home: root })),
      ),
    );
    expect(text).toContain("Optimus: Картка «Реліз»: Усе готово до релізу.");
    expect(text).not.toContain("Приховано");
  });
});
