import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_cards (
      card_id TEXT PRIMARY KEY,
      source_key TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      attempt_id TEXT,
      recipient TEXT NOT NULL CHECK(recipient IN ('user', 'orchestrator')),
      page_name TEXT NOT NULL,
      attachment_id TEXT,
      kind TEXT NOT NULL CHECK(kind IN ('urgent', 'blocker', 'decision', 'alert', 'result', 'handoff')),
      tone TEXT,
      urgent INTEGER NOT NULL DEFAULT 0,
      blocker INTEGER NOT NULL DEFAULT 0,
      ticket_id TEXT,
      title TEXT NOT NULL,
      summary TEXT,
      asks TEXT,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('open', 'answered', 'closed', 'superseded', 'dismissed', 'delivered')),
      superseded_by TEXT,
      answer_text TEXT,
      answered_message_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      hub_synced_revision INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT
    )
  `;
  yield* sql`CREATE INDEX projection_cards_thread_idx ON orchestration_v2_projection_cards(thread_id, status, recipient)`;
  yield* sql`CREATE INDEX projection_cards_inbox_idx ON orchestration_v2_projection_cards(status, recipient, created_at)`;
  yield* sql`CREATE INDEX projection_cards_run_idx ON orchestration_v2_projection_cards(run_id)`;
  yield* sql`CREATE INDEX projection_cards_hub_idx ON orchestration_v2_projection_cards(hub_synced_revision, revision)`;
});
