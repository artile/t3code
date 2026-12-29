import { assert, it } from "@effect/vitest";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { makeDynamicToolItem } from "../../testkit/PersistenceFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

const layerTest = TurnItemPositionStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.effect("reuses an item's position without attempting another allocation insert", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const positions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const input = {
      threadId: ThreadId.make("thread:position-reuse"),
      turnItemId: TurnItemId.make("item:streaming"),
      runId: null,
    };
    const first = yield* positions.allocate(input);
    assert.equal(first, 1);

    // BEFORE INSERT runs even when ON CONFLICT would discard the allocation.
    yield* sql`
      CREATE TEMP TRIGGER reject_redundant_position_insert
      BEFORE INSERT ON orchestration_v2_turn_item_positions
      WHEN EXISTS (
        SELECT 1 FROM orchestration_v2_turn_item_positions
        WHERE thread_id = NEW.thread_id AND turn_item_id = NEW.turn_item_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'Existing item positions must be reused');
      END
    `;

    const next = yield* positions.allocate({
      ...input,
      turnItemId: TurnItemId.make("item:next"),
    });
    assert.equal(next, first + 1);
    assert.equal(yield* positions.allocate(input), first);
    assert.equal(
      yield* positions.allocate({
        ...input,
        runId: RunId.make("run:moved"),
        runOrdinal: 2,
      }),
      2_000_001,
    );
    assert.equal(
      yield* positions.allocate({ ...input, threadId: ThreadId.make("thread:other") }),
      1,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("places a runless htmlRender page after the newest non-queued run", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const positions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const threadId = ThreadId.make("thread:runless-page");
    const now = DateTime.makeUnsafe("2026-12-29T18:07:45.531Z");

    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
      ) VALUES
        ('run:1', ${threadId}, 1, 'claudeAgent', 'completed', '2026-12-29T17:00:00.000Z', '2026-12-29T17:01:00.000Z', '{}'),
        ('run:492', ${threadId}, 492, 'claudeAgent', 'completed', '2026-12-29T18:00:00.000Z', '2026-12-29T18:01:00.000Z', '{}'),
        ('run:493', ${threadId}, 493, 'claudeAgent', 'queued', '2026-12-29T18:02:00.000Z', NULL, '{}')
    `;
    const runItemOrdinal = yield* positions.allocate({
      threadId,
      turnItemId: TurnItemId.make("item:run-492"),
      runId: RunId.make("run:492"),
      runOrdinal: 492,
    });
    assert.equal(runItemOrdinal, 492_000_001);

    const pageItem = makeDynamicToolItem(
      threadId,
      TurnItemId.make("turn-item:page:gate-1-html"),
      now,
      {
        runId: null,
        nodeId: null,
        ordinal: 1,
        toolName: "mcp__t3-code__html_render",
        output: {
          htmlRender: {
            attachmentId: "gate-1-html",
            title: "PolicyGate",
            height: 900,
            card: { name: `gate--${"d5".repeat(16)}`, asks: "decision" },
          },
        },
      },
    );
    const normalized = yield* positions.normalize(pageItem);
    assert.equal(normalized.ordinal, 492_000_002);

    const secondNormalized = yield* positions.normalize({
      ...pageItem,
      id: TurnItemId.make("turn-item:page:gate-2-html"),
    });
    assert.equal(secondNormalized.ordinal, 492_000_003);

    // An empty thread with no non-queued runs still starts at ordinal 1.
    const emptyThreadNormalized = yield* positions.normalize({
      ...pageItem,
      threadId: ThreadId.make("thread:empty-runless-page"),
      id: TurnItemId.make("turn-item:page:empty-1-html"),
    });
    assert.equal(emptyThreadNormalized.ordinal, 1);
  }).pipe(Effect.provide(layerTest)),
);
