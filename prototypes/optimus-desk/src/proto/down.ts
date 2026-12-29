// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- plain Node stop helper for desk proto
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const protoDir = import.meta.dirname;
const deskRoot = NodePath.resolve(protoDir, "../..");
const repoRoot = NodePath.resolve(deskRoot, "../..");
const pidFile = NodePath.join(repoRoot, ".scratch/optimus-desk-proto/server.pid");

if (!NodeFS.existsSync(pidFile)) {
  console.log("[desk-proto:down] not running");
  process.exit(0);
}

const pid = Number(NodeFS.readFileSync(pidFile, "utf8").trim());
if (Number.isInteger(pid) && pid > 0) {
  try {
    process.kill(-pid, "SIGTERM");
    console.log(`[desk-proto:down] stopped pid=${pid}`);
  } catch {
    try {
      process.kill(pid, "SIGTERM");
      console.log(`[desk-proto:down] stopped pid=${pid}`);
    } catch {
      console.log(`[desk-proto:down] pid=${pid} was not running`);
    }
  }
}
NodeFS.rmSync(pidFile, { force: true });
