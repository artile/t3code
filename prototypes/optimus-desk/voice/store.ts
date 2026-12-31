// oxlint-disable effecttsgo/node-builtin-import -- atomic JSON state files on local disk
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ActionListSchema, CallsMapSchema, type ActionRecord, type CallRecord } from "./config.ts";
import { StoreError } from "./errors.ts";
import { nowIso } from "./orders.ts";

export type VoiceSseEvent =
  | { readonly type: "actions"; readonly actions: readonly ActionRecord[] }
  | { readonly type: "push"; readonly text: string; readonly at: string }
  | { readonly type: "note"; readonly text: string };

export type VoiceSseListener = (event: VoiceSseEvent) => void;

const decodeActionListJson = Schema.decodeUnknownSync(Schema.fromJsonString(ActionListSchema));
const decodeCallsMapJson = Schema.decodeUnknownSync(Schema.fromJsonString(CallsMapSchema));

function atomicWriteJson(filePath: string, value: unknown, pretty: boolean): void {
  const tmpPath = `${filePath}.new`;
  const text = pretty ? JSON.stringify(value, null, 1) : JSON.stringify(value);
  NodeFS.writeFileSync(tmpPath, text, { encoding: "utf8", mode: 0o600 });
  NodeFS.renameSync(tmpPath, filePath);
}

export interface ActionStoreShape {
  readonly load: () => Effect.Effect<void, StoreError>;
  readonly listActions: () => Effect.Effect<readonly ActionRecord[]>;
  readonly getAction: (id: string) => Effect.Effect<ActionRecord | undefined>;
  readonly appendAction: (action: ActionRecord) => Effect.Effect<void, StoreError>;
  readonly updateAction: (
    id: string,
    patch: Partial<Omit<ActionRecord, "id" | "createdAt">>,
  ) => Effect.Effect<ActionRecord | undefined, StoreError>;
  readonly replaceActions: (actions: readonly ActionRecord[]) => Effect.Effect<void>;
  readonly emit: (event: VoiceSseEvent) => Effect.Effect<void>;
  readonly subscribe: (listener: VoiceSseListener) => () => void;
  readonly hasListeners: () => boolean;
  readonly phraseKey: (callId: unknown, phrase: unknown) => string;
  readonly isPhraseUsed: (key: string) => boolean;
  readonly isPhraseUsedBoth: (key: string) => boolean;
  readonly markPhraseUsed: (key: string) => void;
  readonly markPhraseUsedBoth: (key: string) => void;
  readonly addOwnRunId: (runId: string) => void;
  readonly ownRunIds: () => ReadonlySet<string>;
  readonly getCall: (conversationId: string) => CallRecord | undefined;
  readonly listCallIds: () => readonly string[];
  readonly upsertCall: (
    conversationId: string,
    updater: (existing: CallRecord | undefined) => CallRecord,
  ) => Effect.Effect<{ readonly fresh: boolean; readonly record: CallRecord }, StoreError>;
  readonly patchCall: (
    conversationId: string,
    patch: Partial<CallRecord>,
  ) => Effect.Effect<void, StoreError>;
  readonly forgetCall: (conversationId: string) => Effect.Effect<void, StoreError>;
  readonly followSemaphore: Semaphore.Semaphore;
}

export class ActionStore extends Context.Service<ActionStore, ActionStoreShape>()(
  "@t3tools/optimus-desk-voice/store/ActionStore",
) {}

export interface ActionStoreLiveOptions {
  readonly stateDir: string;
}

export function makeActionStoreLive(options: ActionStoreLiveOptions): Layer.Layer<ActionStore> {
  return Layer.effect(
    ActionStore,
    Effect.gen(function* () {
      const actionsFile = NodePath.join(options.stateDir, "actions.json");
      const callsFile = NodePath.join(options.stateDir, "calls.json");
      const followSemaphore = yield* Semaphore.make(1);

      let actions: ActionRecord[] = [];
      const calls = new Map<string, CallRecord>();
      const listeners = new Set<VoiceSseListener>();
      const usedPhrases = new Set<string>();
      const usedBothPhrases = new Set<string>();
      const oursRunIds = new Set<string>();

      const emitSync = (event: VoiceSseEvent): void => {
        for (const listener of listeners) {
          try {
            listener(event);
          } catch {
            // Listener failed; its own cleanup will remove it.
          }
        }
      };

      const writeActionsSnapshot = (
        operation: string,
        nextActions: readonly ActionRecord[],
      ): Effect.Effect<void, StoreError> =>
        Effect.try({
          try: () => {
            const tail = nextActions.slice(-200);
            atomicWriteJson(actionsFile, tail, true);
            actions = tail;
            emitSync({ type: "actions", actions: tail.slice(-40) });
          },
          catch: (cause) =>
            new StoreError({
              operation,
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });

      const writeCallsSnapshot = (
        operation: string,
        nextCalls: ReadonlyMap<string, CallRecord>,
      ): Effect.Effect<void, StoreError> =>
        Effect.try({
          try: () => {
            const record: Record<string, CallRecord> = {};
            for (const [id, entry] of nextCalls) {
              record[id] = entry;
            }
            atomicWriteJson(callsFile, record, false);
            calls.clear();
            for (const [id, entry] of nextCalls) {
              calls.set(id, entry);
            }
          },
          catch: (cause) =>
            new StoreError({
              operation,
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });

      const load = Effect.fn("ActionStore.load")(function* () {
        yield* Effect.try({
          try: () => {
            if (NodeFS.existsSync(actionsFile)) {
              const loaded = decodeActionListJson(NodeFS.readFileSync(actionsFile, "utf8"));
              actions = loaded.map((action) =>
                action.status === "sending"
                  ? {
                      ...action,
                      status: "failed",
                      reply:
                        "Сервер зупинився під час надсилання. Перевір тред, перш ніж надсилати ще раз.",
                    }
                  : action,
              );
            } else {
              actions = [];
            }

            calls.clear();
            if (NodeFS.existsSync(callsFile)) {
              const decoded = decodeCallsMapJson(NodeFS.readFileSync(callsFile, "utf8"));
              for (const [id, entry] of Object.entries(decoded)) {
                calls.set(id, entry);
              }
            }
          },
          catch: (cause) =>
            new StoreError({
              operation: "load",
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });

      const listActions = () => Effect.sync(() => actions.slice());

      const getAction = (id: string) =>
        Effect.sync(() => actions.find((action) => action.id === id));

      const appendAction = Effect.fn("ActionStore.appendAction")(function* (action: ActionRecord) {
        const nextActions = [...actions, action];
        yield* writeActionsSnapshot("appendAction", nextActions);
      });

      const updateAction = Effect.fn("ActionStore.updateAction")(function* (
        id: string,
        patch: Partial<Omit<ActionRecord, "id" | "createdAt">>,
      ) {
        const nowMs = yield* Clock.currentTimeMillis;
        const idx = actions.findIndex((action) => action.id === id);
        if (idx < 0) return undefined;
        const current = actions[idx];
        if (!current) return undefined;
        let changed = false;
        for (const [key, value] of Object.entries(patch)) {
          if ((current as Record<string, unknown>)[key] !== value) {
            changed = true;
            break;
          }
        }
        if (!changed) return current;
        const updated: ActionRecord = {
          ...current,
          ...patch,
          updatedAt: nowIso(nowMs),
        };
        const nextActions = actions.slice();
        nextActions[idx] = updated;
        yield* writeActionsSnapshot("updateAction", nextActions);
        return updated;
      });

      const replaceActions = (next: readonly ActionRecord[]) =>
        Effect.sync(() => {
          actions = next.slice();
        });

      const emit = (event: VoiceSseEvent) => Effect.sync(() => emitSync(event));

      const subscribe = (listener: VoiceSseListener): (() => void) => {
        listeners.add(listener);
        try {
          listener({ type: "actions", actions: actions.slice(-40) });
        } catch {
          listeners.delete(listener);
        }
        return () => {
          listeners.delete(listener);
        };
      };

      const phraseKey = (callId: unknown, phrase: unknown): string =>
        JSON.stringify([callId ?? null, phrase ?? null]);

      const upsertCall = Effect.fn("ActionStore.upsertCall")(function* (
        conversationId: string,
        updater: (existing: CallRecord | undefined) => CallRecord,
      ) {
        const existing = calls.get(conversationId);
        const fresh = existing === undefined;
        const record = updater(existing);
        const nextCalls = new Map(calls);
        nextCalls.set(conversationId, record);
        yield* writeCallsSnapshot("upsertCall", nextCalls);
        return { fresh, record };
      });

      const patchCall = Effect.fn("ActionStore.patchCall")(function* (
        conversationId: string,
        patch: Partial<CallRecord>,
      ) {
        const existing = calls.get(conversationId);
        if (!existing) return;
        const nextCalls = new Map(calls);
        nextCalls.set(conversationId, { ...existing, ...patch });
        yield* writeCallsSnapshot("patchCall", nextCalls);
      });

      const forgetCall = Effect.fn("ActionStore.forgetCall")(function* (conversationId: string) {
        const nextCalls = new Map(calls);
        nextCalls.delete(conversationId);
        yield* writeCallsSnapshot("forgetCall", nextCalls);
      });

      return {
        load,
        listActions,
        getAction,
        appendAction,
        updateAction,
        replaceActions,
        emit,
        subscribe,
        hasListeners: () => listeners.size > 0,
        phraseKey,
        isPhraseUsed: (key) => usedPhrases.has(key),
        isPhraseUsedBoth: (key) => usedBothPhrases.has(key),
        markPhraseUsed: (key) => {
          usedPhrases.add(key);
        },
        markPhraseUsedBoth: (key) => {
          usedBothPhrases.add(key);
        },
        addOwnRunId: (runId) => {
          oursRunIds.add(runId);
        },
        ownRunIds: () => oursRunIds,
        getCall: (conversationId) => calls.get(conversationId),
        listCallIds: () => Array.from(calls.keys()),
        upsertCall,
        patchCall,
        forgetCall,
        followSemaphore,
      };
    }),
  );
}
