// oxlint-disable effecttsgo/node-builtin-import -- CLI integration tests use temp directories on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { cli } from "../binCli.ts";
import * as ServerConfig from "../config.ts";

const layerCliRuntime = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
);

const runCli = (args: ReadonlyArray<string>) => Command.runWith(cli, { version: "0.0.0" })(args);

const captureStdout = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* runCli(args);
    return (
      (yield* TestConsole.logLines).findLast((line): line is string => typeof line === "string") ??
      ""
    );
  }).pipe(Effect.provide(Layer.mergeAll(layerCliRuntime, TestConsole.layer)));

const makeBearerRequest = (
  token: string,
): Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["authenticateMcpClient"]>[0] =>
  ({
    cookies: {},
    headers: {
      authorization: `Bearer ${token}`,
    },
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateMcpClient"]
  >[0];

const withBaseDirAuth = <A, E, R>(
  baseDir: string,
  run: (auth: EnvironmentAuth.EnvironmentAuth["Service"]) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    return yield* run(auth);
  }).pipe(
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
        Layer.provideMerge(layerCliRuntime),
      ),
    ),
  );

describe("t3 auth mcp", () => {
  it.live("issues a full-access peer-link MCP token accepted by authenticateMcpClient", () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-auth-mcp-"));
      try {
        const raw = yield* captureStdout([
          "auth",
          "mcp",
          "issue",
          "--base-dir",
          baseDir,
          "--access",
          "full-access",
          "--peer-link",
          "--label",
          "cosmos-conversation-worker",
          "--token-only",
        ]);
        const token = raw.trim();
        expect(token.length).toBeGreaterThan(20);
        expect(token).not.toContain("\n");

        const client = yield* withBaseDirAuth(baseDir, (auth) =>
          auth.authenticateMcpClient(makeBearerRequest(token)),
        );
        expect(client.access).toBe("full-access");
        expect(client.peerLink).toBe(true);
        expect(client.label).toBe("cosmos-conversation-worker");
        expect(client.linkExpiresAt).toBeDefined();
      } finally {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
      }
    }),
  );

  it.live("supports restricted access, --no-peer-link, --json, list filtering, and revoke", () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-auth-mcp-json-"));
      try {
        // Issue a regular non-MCP session first so list filtering is exercised.
        yield* captureStdout([
          "auth",
          "session",
          "issue",
          "--base-dir",
          baseDir,
          "--label",
          "regular-session",
          "--token-only",
        ]);

        const issuedJson = yield* captureStdout([
          "auth",
          "mcp",
          "issue",
          "--base-dir",
          baseDir,
          "--access",
          "approval-required",
          "--no-peer-link",
          "--label",
          "restricted-bot",
          "--json",
        ]);
        const issued = JSON.parse(issuedJson) as {
          readonly sessionId: string;
          readonly token: string;
          readonly access: string;
          readonly peerLink: boolean;
          readonly label: string;
        };
        expect(issued.access).toBe("approval-required");
        expect(issued.peerLink).toBe(false);
        expect(issued.label).toBe("restricted-bot");

        const client = yield* withBaseDirAuth(baseDir, (auth) =>
          auth.authenticateMcpClient(makeBearerRequest(issued.token)),
        );
        expect(client.access).toBe("approval-required");
        expect(client.peerLink).toBe(false);
        expect(client.linkExpiresAt).toBeUndefined();

        const listedJson = yield* captureStdout([
          "auth",
          "mcp",
          "list",
          "--base-dir",
          baseDir,
          "--json",
        ]);
        const listed = JSON.parse(listedJson) as ReadonlyArray<{
          readonly sessionId: string;
          readonly subject: string;
        }>;
        expect(listed.map((session) => session.sessionId)).toEqual([issued.sessionId]);
        expect(listed[0]?.subject).toBe("mcp-client");

        yield* captureStdout(["auth", "mcp", "revoke", "--base-dir", baseDir, issued.sessionId]);

        const afterRevoke = yield* withBaseDirAuth(baseDir, (auth) =>
          Effect.exit(auth.authenticateMcpClient(makeBearerRequest(issued.token))),
        );
        expect(Exit.isFailure(afterRevoke)).toBe(true);
      } finally {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
      }
    }),
  );
});
