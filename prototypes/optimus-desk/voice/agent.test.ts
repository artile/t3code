// oxlint-disable effecttsgo/node-builtin-import, t3code/no-manual-effect-runtime-in-tests -- bun:test runner executes Effect via runPromise
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { buildAgentPayload, KEYWORDS, PROMPT, syncAgent, TOOLS } from "./agent.ts";
import { ElevenLabsClient } from "./elevenLabs.ts";
import { ElevenLabsError } from "./errors.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("agent.ts ElevenLabs sync", () => {
  test("buildAgentPayload preserves prompt, tools, voices, privacy, and auth settings", () => {
    const payload = buildAgentPayload({
      testThread: "t-test",
      optimusThread: "t-live",
      voices: [{ id: "uk_voice", name: "UK", note: "" }],
      englishVoice: "en_voice",
      realtimeModel: "gemini-live",
    });

    expect(payload.name).toBe("Optimus desk");
    expect(payload.conversation_config.realtime_model).toBe("gemini-live");
    expect(payload.conversation_config.tts.voice_id).toBe("uk_voice");
    expect(payload.conversation_config.language_presets.en.overrides.tts.voice_id).toBe("en_voice");
    expect(payload.conversation_config.asr.keywords).toBe(KEYWORDS);
    expect(payload.conversation_config.agent.prompt.prompt).toBe(PROMPT);
    expect(payload.conversation_config.agent.prompt.tools).toBe(TOOLS);
    expect(payload.conversation_config.agent.prompt.tools.map((t) => t.name)).toEqual([
      "read_state",
      "propose_action",
      "confirm_action",
      "cancel_action",
    ]);
    expect(payload.platform_settings.auth.enable_auth).toBe(true);
    expect(payload.platform_settings.privacy).toEqual({ record_voice: false, retention_days: 1 });
  });

  test("syncAgent creates agent when agentId is absent and persists it with 0600 mode", async () => {
    const root = NodeFS.mkdtempSync("/tmp/voice-agent-create-");
    tempDirs.push(root);
    const configPath = NodePath.join(root, "config.json");
    NodeFS.writeFileSync(
      configPath,
      JSON.stringify({
        keepMe: "intact",
        optimus: { environmentId: "env-mac", threadId: "t-live" },
        voice: {
          testThread: "t-test",
          optimusThread: "t-live",
          voices: [{ id: "uk1", name: "UK" }],
          englishVoice: "en1",
        },
      }),
    );

    const calls: Array<{ method: string; path: string }> = [];
    const mockClient = Layer.succeed(ElevenLabsClient, {
      request: (method, path) =>
        Effect.sync(() => {
          calls.push({ method, path });
          if (method === "POST" && path === "agents/create") {
            return { agent_id: "agent_new_123" };
          }
          return {
            conversation_config: {
              agent: {
                prompt: {
                  llm: "gemini-3.5-flash",
                  tools: [{ name: "read_state" }, { name: "propose_action" }],
                },
              },
            },
            platform_settings: { auth: { enable_auth: true } },
          };
        }),
    });

    const result = await Effect.runPromise(syncAgent(configPath).pipe(Effect.provide(mockClient)));
    expect(result).toEqual({
      agentId: "agent_new_123",
      created: true,
      model: "gemini-3.5-flash",
      tools: ["read_state", "propose_action"],
      authEnabled: true,
    });
    expect(calls).toEqual([
      { method: "POST", path: "agents/create" },
      { method: "GET", path: "agents/agent_new_123" },
    ]);

    const saved = JSON.parse(NodeFS.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(saved.keepMe).toBe("intact");
    expect((saved.voice as Record<string, unknown>).agentId).toBe("agent_new_123");
    const mode = NodeFS.statSync(configPath).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  test("syncAgent patches existing agentId and propagates ElevenLabsError", async () => {
    const root = NodeFS.mkdtempSync("/tmp/voice-agent-patch-");
    tempDirs.push(root);
    const configPath = NodePath.join(root, "config.json");
    NodeFS.writeFileSync(
      configPath,
      JSON.stringify({
        optimus: { environmentId: "env-mac" },
        voice: {
          testThread: "t-test",
          optimusThread: "t-live",
          voices: [{ id: "uk1", name: "UK" }],
          englishVoice: "en1",
          agentId: "agent_existing",
        },
      }),
    );

    const calls: Array<{ method: string; path: string }> = [];
    const okClient = Layer.succeed(ElevenLabsClient, {
      request: (method, path) =>
        Effect.sync(() => {
          calls.push({ method, path });
          return {
            conversation_config: {
              realtime_model: "rt-1",
              agent: { prompt: { llm: "gemini-3.5-flash", tools: [] } },
            },
            platform_settings: { auth: { enable_auth: true } },
          };
        }),
    });

    const result = await Effect.runPromise(syncAgent(configPath).pipe(Effect.provide(okClient)));
    expect(result.created).toBe(false);
    expect(result.model).toBe("rt-1");
    expect(calls).toEqual([
      { method: "PATCH", path: "agents/agent_existing" },
      { method: "GET", path: "agents/agent_existing" },
    ]);

    const failClient = Layer.succeed(ElevenLabsClient, {
      request: (method, path) =>
        Effect.fail(new ElevenLabsError({ method, path, status: 401, message: "unauthorized" })),
    });
    const failed = await Effect.runPromise(
      syncAgent(configPath).pipe(Effect.result, Effect.provide(failClient)),
    );
    expect(failed._tag).toBe("Failure");
    if (failed._tag === "Failure") {
      expect(failed.failure._tag).toBe("ElevenLabsError");
    }
  });
});
