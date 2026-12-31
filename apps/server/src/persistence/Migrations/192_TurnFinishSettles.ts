import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_turn_finish_settles (
    thread_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, requested_at TEXT NOT NULL,
    requested_sequence INTEGER NOT NULL
  )`;
});
