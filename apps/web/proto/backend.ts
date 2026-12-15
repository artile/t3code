// oxlint-disable effecttsgo/node-builtin-import -- A Vite dev plugin: Connect middleware and a t3 subprocess, no Effect runtime.
// The proto server half: a Vite plugin that swaps the app's connection driver for the World,
// boots the host page instead of /src/bootstrap.ts, and answers the /__proto/* endpoints.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import type * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { Plugin, ViteDevServer } from "vite-plus";

import { parseWorldPreset, type WorldPreset } from "./world/names";

export interface ProtoOptions {
  readonly webRoot: string;
  readonly repoRoot: string;
  readonly thread: string | undefined;
  readonly preset: WorldPreset;
}

interface Note {
  readonly id: string;
  readonly at: string;
  readonly text: string;
  readonly url: string;
  readonly mode: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly theme: string;
  /** Pasted screenshots, saved next to the log; the text names each by its `[imgN]` tag. */
  readonly images?: ReadonlyArray<{ readonly tag: string; readonly path: string }>;
  readonly target?: {
    readonly selector: string;
    readonly label: string;
    readonly text: string;
    readonly rect: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
  };
}

interface Delivery {
  readonly delivered: boolean;
  readonly thread: string | null;
  readonly error?: string;
}

const DRIVER = NodePath.join("packages", "client-runtime", "src", "connection", "driver.ts");
const VIRTUAL_DRIVER = "\0proto-driver";

const readBody = (request: NodeHttp.IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

const readJson = async (request: NodeHttp.IncomingMessage): Promise<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(await readBody(request));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const sendJson = (response: NodeHttp.ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
};

const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
const str = (value: unknown) => (typeof value === "string" ? value : "");

export const parseNote = (body: Record<string, unknown>, now: Date): Note | string => {
  const text = str(body.text).trim();
  if (!text) return "text is empty";
  const url = str(body.url);
  if (!url.startsWith("/")) return "url must be a path";
  const viewport = (body.viewport ?? {}) as Record<string, unknown>;
  const target = body.target as Record<string, unknown> | undefined;
  const rect = (target?.rect ?? {}) as Record<string, unknown>;
  return {
    id: `c${now.getTime().toString(36)}`,
    at: now.toISOString(),
    text,
    url,
    mode: ["mobile", "tablet", "full"].includes(str(body.mode)) ? str(body.mode) : "full",
    viewport: { width: num(viewport.width), height: num(viewport.height) },
    theme: body.theme === "dark" ? "dark" : "light",
    ...(target && typeof target.selector === "string"
      ? {
          target: {
            selector: target.selector,
            label: str(target.label),
            text: str(target.text).slice(0, 200),
            rect: {
              x: num(rect.x),
              y: num(rect.y),
              width: num(rect.width),
              height: num(rect.height),
            },
          },
        }
      : {}),
  };
};

const MODE_LABEL: Record<string, string> = { mobile: "мобілка", tablet: "планшет", full: "повний" };

export const threadMessage = (note: Note, logFile: string): string =>
  [
    note.text,
    "",
    `[proto] коментар ${note.id} · ${note.url} · ${MODE_LABEL[note.mode] ?? note.mode} ${note.viewport.width}×${note.viewport.height} · ${note.theme}`,
    ...(note.target
      ? [
          `Елемент: ${note.target.label}${note.target.text ? ` — «${note.target.text}»` : ""}`,
          `Селектор: \`${note.target.selector}\` · x ${note.target.rect.x}, y ${note.target.rect.y}, ${note.target.rect.width}×${note.target.rect.height}`,
        ]
      : ["Елемент: вся сторінка"]),
    ...(note.images ?? []).map((image) => `Картинка ${image.tag}: ${image.path}`),
    "",
    `Лог: ${logFile}`,
  ].join("\n");

const toml = (value: string) => JSON.stringify(value);

const renderNote = (note: Note, delivery: Delivery) =>
  [
    "",
    "[[comment]]",
    `id = ${toml(note.id)}`,
    `at = ${toml(note.at)}`,
    `url = ${toml(note.url)}`,
    `mode = ${toml(note.mode)}`,
    `viewport = { width = ${note.viewport.width}, height = ${note.viewport.height} }`,
    `theme = ${toml(note.theme)}`,
    `text = ${toml(note.text)}`,
    `delivered = ${delivery.delivered}`,
    ...(note.images && note.images.length > 0
      ? [
          `images = [${note.images.map((image) => `{ tag = ${toml(image.tag)}, path = ${toml(image.path)} }`).join(", ")}]`,
        ]
      : []),
    ...(delivery.thread ? [`thread = ${toml(delivery.thread)}`] : []),
    ...(delivery.error ? [`error = ${toml(delivery.error)}`] : []),
    ...(note.target
      ? [
          `target = { selector = ${toml(note.target.selector)}, label = ${toml(note.target.label)}, text = ${toml(note.target.text)} }`,
        ]
      : []),
    "",
  ].join("\n");

/** `t3` on PATH, else the per-user install. */
const t3Binary = () => {
  if (process.env.PROTO_T3_BIN) return process.env.PROTO_T3_BIN;
  const found = NodeChildProcess.spawnSync("sh", ["-c", "command -v t3"], {
    encoding: "utf8",
  }).stdout.trim();
  if (found) return found;
  const local = NodePath.join(NodeOS.homedir(), ".t3", "bin", "t3");
  return NodeFS.existsSync(local) ? local : "t3";
};

// Older t3 builds have no --mode flag and refuse it; they already deliver as `auto` does.
const sendArgs = (binary: string, thread: string) => {
  const help = NodeChildProcess.spawnSync(binary, ["thread", "send", "--help"], {
    encoding: "utf8",
  });
  const knowsMode = `${help.stdout}${help.stderr}`.includes("--mode");
  return ["thread", "send", ...(knowsMode ? ["--mode", "auto"] : []), thread, "-"];
};

const deliver = (binary: string, thread: string, message: string) =>
  new Promise<Delivery>((resolve) => {
    const child = NodeChildProcess.spawn(binary, sendArgs(binary, thread), {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill();
      resolve({ delivered: false, thread, error: "t3 thread send timed out after 15s" });
    }, 15_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ delivered: false, thread, error: String(error) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(
        code === 0
          ? { delivered: true, thread }
          : {
              delivered: false,
              thread,
              error: output.trim().slice(0, 400) || `t3 thread send exited with code ${code}`,
            },
      );
    });
    child.stdin.end(message);
  });

const IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/;
const IMAGES_MAX = 4;

/** Writes the pasted images whose `[imgN]` tag is still in the text; skips anything else. */
const saveImages = async (
  dir: string,
  note: Note,
  value: unknown,
): Promise<ReadonlyArray<{ tag: string; path: string }>> => {
  if (!Array.isArray(value)) return [];
  const saved: Array<{ tag: string; path: string }> = [];
  for (const item of value.slice(0, IMAGES_MAX) as Array<Record<string, unknown>>) {
    const tag = str(item?.tag);
    const match = IMAGE.exec(str(item?.data));
    if (!/^\[img\d+\]$/.test(tag) || !note.text.includes(tag) || !match) continue;
    await NodeFSP.mkdir(dir, { recursive: true });
    const file = NodePath.join(
      dir,
      `${note.id}-${tag.replace(/[^a-z0-9]/g, "")}.${match[1] === "jpeg" ? "jpg" : match[1]}`,
    );
    await NodeFSP.writeFile(file, Buffer.from(match[2]!, "base64"));
    saved.push({ tag, path: file });
  }
  return saved;
};

export function protoBackend(options: ProtoOptions): Plugin {
  const logFile = NodePath.join(options.repoRoot, ".scratch", "proto", "comments.toml");
  const driverPath = NodePath.join(options.repoRoot, DRIVER);
  const fakeEnvironment = NodePath.join(options.webRoot, "test", "fakeEnvironment.ts");
  const binary = t3Binary();
  const notes = new Map<string, Note>();
  const listeners = new Set<NodeHttp.ServerResponse>();
  let preset = options.preset;
  let todoText = "";
  let server: ViteDevServer | undefined;

  const broadcast = (event: string, data: unknown) => {
    for (const listener of listeners)
      listener.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const deliverNote = async (note: Note): Promise<Delivery> => {
    const result: Delivery = options.thread
      ? await deliver(binary, options.thread, threadMessage(note, logFile))
      : { delivered: false, thread: null };
    if (!result.delivered && result.error) console.warn(`[proto] delivery failed: ${result.error}`);
    await NodeFSP.mkdir(NodePath.dirname(logFile), { recursive: true });
    await NodeFSP.appendFile(logFile, renderNote(note, result));
    return result;
  };

  const handle = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    url: URL,
  ) => {
    const post = request.method === "POST";
    switch (url.pathname) {
      case "/__proto/world":
        return sendJson(response, 200, { preset, thread: options.thread ?? null });
      case "/__proto/world/preset":
      case "/__proto/world/reset": {
        if (!post) break;
        const body = await readJson(request);
        const next = parseWorldPreset(body.preset);
        if (url.pathname.endsWith("preset") && next === undefined) {
          return sendJson(response, 400, {
            ok: false,
            error: "preset must be normal | empty | dense | error",
          });
        }
        preset = next ?? preset;
        server?.ws.send({ type: "custom", event: "proto:world", data: { preset } });
        return sendJson(response, 200, { ok: true, preset });
      }
      // A Chat Post tags @aplink_aibot: every open frame adds a silent CosmOS Run (COSM-670).
      case "/__proto/world/cosmos-incoming": {
        if (!post) break;
        server?.ws.send({ type: "custom", event: "proto:cosmos-incoming", data: {} });
        return sendJson(response, 200, { ok: true });
      }
      case "/__proto/comment": {
        if (!post) break;
        const body = await readJson(request);
        const parsed = parseNote(body, new Date());
        if (typeof parsed === "string") return sendJson(response, 400, { error: parsed });
        const images = await saveImages(
          NodePath.join(NodePath.dirname(logFile), "images"),
          parsed,
          body.images,
        );
        const note: Note = images.length === 0 ? parsed : { ...parsed, images };
        notes.set(note.id, note);
        return sendJson(response, 200, { id: note.id, ...(await deliverNote(note)) });
      }
      case "/__proto/comment/retry": {
        if (!post) break;
        const id = str((await readJson(request)).id);
        const note = notes.get(id);
        if (!note) return sendJson(response, 404, { error: `no note ${id}` });
        return sendJson(response, 200, { id, ...(await deliverNote(note)) });
      }
      case "/__proto/todo":
        if (!post) break;
        todoText = await readBody(request);
        broadcast("todo", { text: todoText });
        response.end("ok\n");
        return;
      case "/__proto/notice": {
        if (!post) break;
        const reload = url.searchParams.get("reload");
        broadcast("notice", {
          text: await readBody(request),
          reload: reload === "1",
          host: reload === "host",
        });
        response.end("ok\n");
        return;
      }
      case "/__proto/events":
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          connection: "keep-alive",
        });
        response.write(`event: todo\ndata: ${JSON.stringify({ text: todoText })}\n\n`);
        listeners.add(response);
        request.on("close", () => listeners.delete(response));
        return;
    }
    sendJson(response, 404, { error: `unknown ${request.method} ${url.pathname}` });
  };

  return {
    name: "t3code:proto",
    enforce: "pre",
    apply: "serve",
    configureServer(devServer) {
      server = devServer;
      devServer.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? "/", "http://proto");
        if (!url.pathname.startsWith("/__proto/")) return next();
        handle(request, response, url).catch((error: unknown) => {
          sendJson(response, 500, { error: String(error) });
        });
      });
    },
    async resolveId(source, importer, resolveOptions) {
      if (importer === VIRTUAL_DRIVER || !source.includes("driver")) return null;
      const resolved = await this.resolve(source, importer, { ...resolveOptions, skipSelf: true });
      return resolved?.id.split("?")[0] === driverPath ? VIRTUAL_DRIVER : null;
    },
    load(id) {
      if (id !== VIRTUAL_DRIVER) return null;
      return [
        `export * from ${JSON.stringify(driverPath)};`,
        `import { ConnectionDriver } from ${JSON.stringify(driverPath)};`,
        `import * as Layer from "effect/Layer";`,
        `import { fakeDriver } from ${JSON.stringify(fakeEnvironment)};`,
        `export const layer = Layer.succeed(ConnectionDriver, fakeDriver);`,
      ].join("\n");
    },
    // Another plugin may stamp `?t=` on the entry after an HMR update, so match any query.
    transformIndexHtml: {
      order: "pre",
      handler: (html) =>
        html.replace(
          /<script type="module" src="\/src\/bootstrap\.ts[^"]*"><\/script>/,
          '<script type="module" src="/proto/client/entry.ts"></script>',
        ),
    },
  };
}
