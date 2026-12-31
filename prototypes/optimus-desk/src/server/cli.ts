// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-fetch -- a plain Node program, with no Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { readConfig, STATE } from "./config.ts";
import { APP, BUILT } from "./paths.ts";
import { openSignIn } from "./signIn.ts";

const LABEL = "com.tao.optimus-desk";
const HOME =
  process.env.OPTIMUS_DESK_HOME ?? NodePath.join(NodeOS.homedir(), ".local/share/optimus-desk");
const RELEASES = NodePath.join(HOME, "releases");
const CURRENT = NodePath.join(HOME, "current");
const PLIST = NodePath.join(NodeOS.homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const KEEP = 3;
const NEEDED = [
  "server.mjs",
  "cli.mjs",
  "run.sh",
  "bin/desk",
  "commit",
  "web/index.html",
  "web/login.html",
  "voice/server.js",
  "voice/agent.js",
  "voice/run.sh",
];

const HELP = `desk login [--origin <host>] [--png <file>] [--no-qr]   одноразове посилання для входу
desk sessions                                           хто увійшов
desk logout <id> | --all                                вийти на пристрої або всюди
desk status                                             що працює
desk install [--dry-run]                                поставити dist як службу
desk uninstall                                          зупинити і прибрати службу
`;
const time = (at: number) =>
  new Date(at).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" });
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
const launchctl = (...args: string[]) =>
  NodeChildProcess.spawnSync("/bin/launchctl", args, { encoding: "utf8" });
const service = `gui/${process.getuid!()}/${LABEL}`;

async function login(args: string[]) {
  const { values } = NodeUtil.parseArgs({
    args,
    options: { origin: { type: "string" }, png: { type: "string" }, "no-qr": { type: "boolean" } },
  });
  const { origins } = readConfig();
  const chosen = values.origin
    ? origins.find((origin) => origin.includes(values.origin!))
    : origins[0];
  if (!chosen) return fail(`Немає такої адреси. Є: ${origins.join(", ")}`);
  const code = openSignIn(STATE).newCode();
  const link = (origin: string) => `${origin}/login#${code}`;
  console.log("Посилання діє 10 хвилин і один раз, хоч яку адресу відкриєш:\n");
  origins.forEach((origin) => console.log(`  ${link(origin)}`));
  if (values["no-qr"] && !values.png) return;
  const { qrPng, qrText } = await import("./qr.ts");
  if (!values["no-qr"]) console.log(`\n${qrText(link(chosen))}\n${new URL(chosen).host}`);
  if (values.png) {
    NodeFS.rmSync(values.png, { force: true });
    NodeFS.writeFileSync(values.png, qrPng(link(chosen)), { mode: 0o600, flag: "wx" });
    console.log(`\nQR-код у файлі ${NodePath.resolve(values.png)}. Видали його після входу.`);
  }
}

function sessions() {
  const all = openSignIn(STATE).sessions();
  if (all.length === 0) return console.log("Ніхто не увійшов.");
  for (const { id, origin, device, createdAt, usedAt, expiresAt } of all)
    console.log(
      `${id}  ${new URL(origin).host}  вхід ${time(createdAt)}, вживання ${time(usedAt)}, до ${time(expiresAt)}\n          ${device}`,
    );
}

function logout([id]: string[]) {
  if (!id) return fail("Скажи, кого вивести: desk logout <id> або desk logout --all");
  const count = openSignIn(STATE).revoke(id === "--all" ? null : id);
  if (count === 0 && id !== "--all") return fail(`Немає входу ${id}.`);
  console.log(`Виведено: ${count}.`);
}

const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const plist = () => {
  const log = xml(NodePath.join(STATE, "desk.log"));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>${xml(NodePath.join(CURRENT, "run.sh"))}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>ExitTimeOut</key><integer>10</integer>
  <key>Umask</key><integer>63</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
};

function install(args: string[]) {
  const dry = args.includes("--dry-run");
  const dist = BUILT ? APP : NodePath.join(APP, "dist");
  const missing = NEEDED.filter((name) => !NodeFS.existsSync(NodePath.join(dist, name)));
  if (missing.length > 0)
    return fail(`dist не готовий, бракує: ${missing.join(", ")}. Спершу: node build.mjs`);
  readConfig();
  const commit = NodeFS.readFileSync(NodePath.join(dist, "commit"), "utf8").trim();
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+Z/g, "");
  const name = `${stamp}-${commit}`;
  const release = NodePath.join(RELEASES, name);

  NodeFS.mkdirSync(RELEASES, { recursive: true, mode: 0o700 });
  // A half copy never carries a release's name.
  NodeFS.cpSync(dist, `${release}.part`, { recursive: true });
  NodeFS.renameSync(`${release}.part`, release);
  const link = `${CURRENT}.new`;
  NodeFS.rmSync(link, { force: true });
  NodeFS.symlinkSync(NodePath.join("releases", name), link);
  NodeFS.renameSync(link, CURRENT);
  const old = NodeFS.readdirSync(RELEASES).toSorted().slice(0, -KEEP);
  old.forEach((entry) => NodeFS.rmSync(NodePath.join(RELEASES, entry), { recursive: true }));
  console.log(`Реліз ${name} у ${HOME}`);
  if (dry) return console.log(`Служба не чіпана. Її файл був би ${PLIST}:\n\n${plist()}`);

  NodeFS.writeFileSync(PLIST, plist(), { mode: 0o644 });
  const log = NodePath.join(STATE, "desk.log");
  NodeFS.closeSync(NodeFS.openSync(log, "a", 0o600));
  NodeFS.chmodSync(log, 0o600);
  launchctl("bootout", service);
  let started = launchctl("bootstrap", `gui/${process.getuid!()}`, PLIST);
  // launchd needs a moment to let the old copy go.
  for (let attempt = 0; started.status !== 0 && attempt < 20; attempt++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    started = launchctl("bootstrap", `gui/${process.getuid!()}`, PLIST);
  }
  if (started.status !== 0) return fail(`launchd відмовив: ${started.stderr.trim()}`);
  console.log(`Служба ${LABEL} запущена. Журнал: ${NodePath.join(STATE, "desk.log")}`);
}

async function status() {
  const print = launchctl("print", service);
  const field = (name: string) => new RegExp(`^\\s*${name} = (.*)$`, "m").exec(print.stdout)?.[1];
  console.log(
    print.status === 0
      ? `служба: ${field("state")}, pid ${field("pid") ?? "-"}`
      : "служба: не стоїть",
  );
  const release = NodeFS.existsSync(CURRENT)
    ? NodePath.basename(NodeFS.realpathSync(CURRENT))
    : "немає";
  console.log(`реліз: ${release}`);
  for (const [host, port] of readConfig().listen) {
    const bracketed = host.includes(":") ? `[${host}]` : host;
    const alive = await fetch(`http://${bracketed}:${port}/healthz`, {
      signal: AbortSignal.timeout(2000),
    })
      .then((reply) => (reply.ok ? "відповідає" : `код ${reply.status}`))
      .catch(() => "мовчить");
    console.log(`${host}:${port}: ${alive}`);
  }
  console.log(
    `голос: ${NodeFS.existsSync(NodePath.join(STATE, "voice.sock")) ? "є сокет" : "немає сокета"}`,
  );
  console.log(`входів: ${openSignIn(STATE).sessions().length}`);
}

function uninstall() {
  const { status: code } = launchctl("bootout", service);
  NodeFS.rmSync(PLIST, { force: true });
  console.log(
    code === 0 ? "Службу зупинено і прибрано." : "Служба не працювала; її файл прибрано.",
  );
  console.log(`Релізи (${HOME}) і стан (${STATE}) лишились.`);
}

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, (args: string[]) => unknown> = {
  login,
  sessions,
  logout,
  install,
  status,
  uninstall,
};
const run = command === undefined ? undefined : commands[command];
if (run) await run(rest);
else {
  console.log(HELP);
  if (command !== undefined && command !== "help" && command !== "--help") process.exitCode = 1;
}
