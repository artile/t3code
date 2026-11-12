#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import {
  createPackageWithOptions,
  extractAll,
  extractFile,
  getRawHeader,
  listPackage,
  statFile,
} from "@electron/asar";
import plist from "plist";

const root = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const installed = process.argv[2] ?? "/Applications/T3 Code Fork.app";
const output =
  process.argv[3] ?? NodePath.join(root, ".t3", "desktop-frontend", String(Date.now()));
const web = NodePath.join(root, "apps/web/dist");
const staged = NodePath.join(output, NodePath.basename(installed));
const archiveName = "Contents/Resources/app.asar";
const sourceArchive = NodePath.join(installed, archiveName);
const stagedArchive = NodePath.join(staged, archiveName);
const clientPrefix = "apps/server/dist/client/";
const digest = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const originalFiles = listPackage(sourceArchive).map((name) => name.slice(1));
const sourceFiles = originalFiles.filter((name) => !statFile(sourceArchive, name, false).files);
const unpacked = sourceFiles.filter((name) => statFile(sourceArchive, name, false).unpacked);
if (!NodeFS.existsSync(NodePath.join(web, "index.html")))
  throw new Error("Build the frontend first.");
if (NodeFS.existsSync(output)) throw new Error("The output directory already exists.");
if (unpacked.some((name) => /[{}[\]*?!]/u.test(name)))
  throw new Error("Unsupported unpacked NodePath.");

NodeFS.mkdirSync(output, { recursive: true });
NodeFS.cpSync(installed, staged, {
  recursive: true,
  preserveTimestamps: true,
  verbatimSymlinks: true,
});
const extracted = NodePath.join(output, "payload");
extractAll(sourceArchive, extracted);
NodeFS.cpSync(web, NodePath.join(extracted, clientPrefix), {
  recursive: true,
  preserveTimestamps: true,
});
const unpackedDirectories = originalFiles.filter((name) => {
  const entry = statFile(sourceArchive, name, false);
  return entry.files && entry.unpacked;
});
const pattern = (names) => (names.length > 1 ? `{${names.join(",")}}` : names[0]);
await createPackageWithOptions(extracted, stagedArchive, {
  unpack: pattern(unpacked.map((name) => NodePath.join(extracted, name))),
  unpackDir: pattern(unpackedDirectories),
});

let verified = 0;
for (const name of sourceFiles) {
  if (name.startsWith(clientPrefix)) continue;
  const before = statFile(sourceArchive, name, false);
  const after = statFile(stagedArchive, name, false);
  if (before.link !== after.link || Boolean(before.unpacked) !== Boolean(after.unpacked)) {
    throw new Error(`Archive metadata changed outside the frontend: ${name}`);
  }
  if (
    !before.link &&
    digest(extractFile(sourceArchive, name)) !== digest(extractFile(stagedArchive, name))
  ) {
    throw new Error(`File changed outside the frontend: ${name}`);
  }
  verified += 1;
}
for (const name of listPackage(stagedArchive).map((name) => name.slice(1))) {
  if (!name.startsWith(clientPrefix) && !originalFiles.includes(name)) {
    throw new Error(`Unexpected file outside the frontend: ${name}`);
  }
}
const expectedIndex = NodeFS.readFileSync(NodePath.join(web, "index.html"));
if (!expectedIndex.equals(extractFile(stagedArchive, `${clientPrefix}index.html`))) {
  throw new Error("The staged frontend differs from the web build.");
}

const infoPath = NodePath.join(staged, "Contents/Info.plist");
const info = plist.parse(NodeFS.readFileSync(infoPath, "utf8"));
if (info.ElectronAsarIntegrity?.["Resources/app.asar"]) {
  info.ElectronAsarIntegrity["Resources/app.asar"] = {
    algorithm: "SHA256",
    hash: digest(getRawHeader(stagedArchive).headerString),
  };
  NodeFS.writeFileSync(infoPath, plist.build(info));
}
const signature = NodeChildProcess.spawnSync("codesign", ["-dvv", installed], { encoding: "utf8" });
const identity = signature.stderr.match(/^Authority=(.+)$/m)?.[1] ?? "-";
NodeChildProcess.execFileSync("codesign", ["--force", "--deep", "--sign", identity, staged], {
  stdio: "pipe",
});
NodeChildProcess.execFileSync("codesign", ["--verify", "--deep", "--strict", staged], {
  stdio: "pipe",
});
NodeFS.rmSync(extracted, { recursive: true });
NodeFS.writeFileSync(
  NodePath.join(output, "update.toml"),
  [
    `installed = ${JSON.stringify(installed)}`,
    `staged = ${JSON.stringify(staged)}`,
    `verified_unchanged_files = ${verified}`,
    `source_archive_sha256 = ${JSON.stringify(digest(NodeFS.readFileSync(sourceArchive)))}`,
    `staged_archive_sha256 = ${JSON.stringify(digest(NodeFS.readFileSync(stagedArchive)))}`,
    `frontend_index_sha256 = ${JSON.stringify(digest(expectedIndex))}`,
    "",
  ].join("\n"),
);
console.log(`Ready: ${staged}`);
console.log(`${verified} files outside the frontend are unchanged; signature verified.`);
