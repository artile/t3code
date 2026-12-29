/* Makes dist/: the bundled server and CLI, the page, the voice, and what launchd starts. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = import.meta.dirname;
const dist = NodePath.join(root, "dist");
const web = NodePath.join(root, "../../apps/web/package.json");
const { build } = await import(
  NodeURL.pathToFileURL(NodeModule.createRequire(web).resolve("vite")).href
);
const { bridgeResolveRolldown } = await import("./src/bridge/build-resolve.mjs");

NodeFS.rmSync(dist, { recursive: true, force: true });
NodeFS.mkdirSync(NodePath.join(dist, "bin"), { recursive: true });
NodeChildProcess.execFileSync(process.execPath, [NodePath.join(root, "src/web/vite.config.mjs")], {
  cwd: root,
  stdio: "inherit",
});

/** A release has no way to the fake data, so also none to run without sign-in. */
const noFakes = {
  name: "no-fakes",
  enforce: "pre",
  load: (id) =>
    id.endsWith("/src/server/fakeBridge.ts") ? "export const startFakeBridge = null;" : null,
};
for (const [name, entry] of Object.entries({ server: "main.ts", cli: "cli.ts" }))
  await build({
    root,
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    plugins: [noFakes, bridgeResolveRolldown()],
    define: { "process.env.OPTIMUS_DESK_FAKE": '"0"' },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: NodePath.join(root, "src/server", entry),
      outDir: dist,
      emptyOutDir: false,
      target: "node26",
      minify: false,
      rollupOptions: {
        output: { entryFileNames: `${name}.mjs`, format: "es", codeSplitting: false },
      },
    },
  });

NodeFS.mkdirSync(NodePath.join(dist, "voice"));
for (const name of NodeFS.readdirSync(NodePath.join(root, "voice")))
  if (/\.(py|sh)$/.test(name) && name !== "check.py")
    NodeFS.cpSync(NodePath.join(root, "voice", name), NodePath.join(dist, "voice", name));
for (const name of ["run.sh", "bin/desk"]) {
  NodeFS.cpSync(NodePath.join(root, name), NodePath.join(dist, name));
  NodeFS.chmodSync(NodePath.join(dist, name), 0o755);
}
const git = (...args) =>
  NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const dirty = git("status", "--porcelain", "--", ".") === "" ? "" : "-dirty";
NodeFS.writeFileSync(
  NodePath.join(dist, "commit"),
  `${git("rev-parse", "--short=10", "HEAD")}${dirty}\n`,
);
if (!NodeFS.existsSync(NodePath.join(dist, "web/login.html")))
  throw new Error("the page was not built");
console.log(`dist is ready: ${dist}`);
