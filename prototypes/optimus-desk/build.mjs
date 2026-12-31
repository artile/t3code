/* Makes dist/: the bundled server and CLI, the page, the voice, and what launchd starts. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = import.meta.dirname;
const dist = NodePath.join(root, "dist");
const web = NodePath.join(root, "../../apps/web/package.json");
const { rolldown } = await import(
  NodeURL.pathToFileURL(NodeModule.createRequire(web).resolve("vite/rolldown")).href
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
  load: (id) =>
    id.endsWith("/src/server/fakeBridge.ts") ? "export const startFakeBridge = null;" : null,
};
for (const [name, entry] of Object.entries({ server: "main.ts", cli: "cli.ts" })) {
  const bundle = await rolldown({
    input: NodePath.join(root, "src/server", entry),
    platform: "node",
    plugins: [noFakes, bridgeResolveRolldown()],
    transform: { target: "node26", define: { "process.env.OPTIMUS_DESK_FAKE": '"0"' } },
  });
  await bundle.write({
    file: NodePath.join(dist, `${name}.mjs`),
    format: "esm",
    codeSplitting: false,
  });
}

const voiceDir = NodePath.join(root, "voice");
const bunBin = process.env.OPTIMUS_DESK_BUN ?? "bun";
if (!NodeFS.existsSync(NodePath.join(voiceDir, "node_modules/effect"))) {
  NodeChildProcess.execFileSync(bunBin, ["install", "--frozen-lockfile"], {
    cwd: voiceDir,
    stdio: "inherit",
  });
}
NodeFS.mkdirSync(NodePath.join(dist, "voice"));
for (const entry of ["server", "agent"]) {
  NodeChildProcess.execFileSync(
    bunBin,
    [
      "build",
      "--target=bun",
      NodePath.join(voiceDir, `${entry}.ts`),
      "--outfile",
      NodePath.join(dist, "voice", `${entry}.js`),
    ],
    { cwd: voiceDir, stdio: "inherit" },
  );
}
NodeFS.cpSync(NodePath.join(voiceDir, "run.sh"), NodePath.join(dist, "voice/run.sh"));
NodeFS.chmodSync(NodePath.join(dist, "voice/run.sh"), 0o755);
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
