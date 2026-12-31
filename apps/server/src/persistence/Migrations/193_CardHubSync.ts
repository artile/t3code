import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_v2_projection_cards ADD COLUMN hub_card_id TEXT`;
  yield* sql`ALTER TABLE orchestration_v2_projection_cards ADD COLUMN hub_updated_at INTEGER`;
  yield* sql`ALTER TABLE orchestration_v2_projection_cards ADD COLUMN hub_status TEXT`;
  yield* sql`CREATE INDEX projection_cards_hub_id ON orchestration_v2_projection_cards(hub_card_id) WHERE hub_card_id IS NOT NULL`;
  yield* sql`DROP INDEX projection_cards_hub_idx`;
  yield* sql`CREATE INDEX projection_cards_hub_idx ON orchestration_v2_projection_cards(created_at)
    WHERE recipient = 'user' AND kind <> 'handoff' AND hub_synced_revision < revision`;
});
