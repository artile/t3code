// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- exercise the standalone Node bridge over HTTP
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

import type { Bridge } from "../shared/protocol.ts";
import { headlessConfig } from "./config.ts";
import type { Events } from "./events.ts";
import { openHeadlessBridge } from "./http.ts";

const env = { OPTIMUS_ENVIRONMENT_ID: "box", OPTIMUS_THREAD_ID: "t", T3_AUTH_TOKEN_FILE: "/token" };

it("only accepts absolute fleet paths without parent segments", () => {
  const config = (path: string) => headlessConfig({ ...env, OPTIMUS_DESK_FLEET_STATUS_PATH: path });
  expect(headlessConfig(env).fleetStatusPath).toBeUndefined();
  expect(config("  ").fleetStatusPath).toBeUndefined();
  expect(config(" /run/fleet.json ").fleetStatusPath).toBe("/run/fleet.json");
  expect(() => config("fleet.json")).toThrow(/absolute/);
  expect(() => config("/run/../fleet.json")).toThrow(/segments/);
});

async function request(options: { fleetStatusPath?: string; remote?: string; path?: string } = {}) {
  const desk = openHeadlessBridge({} as Bridge, {} as Events, options);
  const server = NodeHttp.createServer((req, res) => {
    if (options.remote)
      Object.defineProperty(req.socket, "remoteAddress", { value: options.remote });
    desk.handle(req, res);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as { port: number };
    const response = await fetch(
      `http://127.0.0.1:${port}/desk-bridge/api/${options.path ?? "fleet"}`,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    return { status: response.status, body: await response.json().catch(() => null) };
  } finally {
    await server[Symbol.asyncDispose]();
    desk.close();
  }
}

describe("GET /desk-bridge/api/fleet", () => {
  it("rejects non-loopback requests before disclosing whether fleet is enabled", async () => {
    expect((await request({ remote: "192.0.2.10" })).status).toBe(403);
  });

  it("distinguishes missing, valid, oversized and invalid snapshots on disk", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desk-fleet-"));
    const fleetStatusPath = NodePath.join(dir, "fleet.json");
    const read = () => request({ fleetStatusPath });
    const disabled = { status: 404, body: { ok: false, reason: "bridge-fleet-not-enabled" } };
    const invalid = { status: 502, body: { ok: false, reason: "snapshot-invalid" } };
    try {
      expect(await request()).toEqual(disabled);
      expect(await read()).toEqual(disabled);
      expect(await request({ fleetStatusPath: dir })).toEqual(invalid);
      const snapshot = { machines: [{ name: "Київ" }], updated: 42 };
      const json = JSON.stringify(snapshot);
      await NodeFSP.writeFile(
        fleetStatusPath,
        json + " ".repeat(256 * 1024 - Buffer.byteLength(json)),
      );
      expect(await read()).toEqual({ status: 200, body: snapshot });
      await NodeFSP.appendFile(fleetStatusPath, " ");
      expect(await read()).toEqual(invalid);
      for (const body of ["{", "null", "[]", "{}", '{"machines":{}}']) {
        await NodeFSP.writeFile(fleetStatusPath, body);
        expect(await read()).toEqual(invalid);
      }
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});

it("exposes outbound decisions and batch approvals only when their environment flags are 1", async () => {
  try {
    for (const value of [undefined, "true", "1"]) {
      vi.stubEnv("OPTIMUS_DESK_OUTBOUND_DECISIONS", value);
      vi.stubEnv("OPTIMUS_DESK_BATCH_APPROVALS", undefined);
      expect(await request({ path: "features" })).toEqual({
        status: 200,
        body: { outboundDecisions: value === "1", batchApprovals: false },
      });
    }
    vi.stubEnv("OPTIMUS_DESK_OUTBOUND_DECISIONS", undefined);
    vi.stubEnv("OPTIMUS_DESK_BATCH_APPROVALS", "1");
    expect(await request({ path: "features" })).toEqual({
      status: 200,
      body: { outboundDecisions: false, batchApprovals: true },
    });
  } finally {
    vi.unstubAllEnvs();
  }
});
