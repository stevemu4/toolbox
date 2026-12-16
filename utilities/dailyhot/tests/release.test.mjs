import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { release } from "../dist/release.js";

const project = fileURLToPath(new URL("../", import.meta.url));

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "dailyhot-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("company preflight checks launch file, production tree and runtime digest before apply", (t) => {
  const cwd = temp(t);
  const verify = () => execFileSync("bash", ["install.sh", "verify"], { cwd, encoding: "utf8", stdio: "pipe" });
  for (const name of ["verify.mjs", "install.sh"]) cpSync(join(project, "company", name), join(cwd, name));
  const app = join(cwd, "app");
  mkdirSync(app);
  assert.throws(verify, /launch\.mjs/);
  for (const name of ["dist", "launch.mjs", "package.json", "pnpm-lock.yaml"]) {
    cpSync(join(project, "company", name), join(app, name), { recursive: true });
  }
  assert.throws(verify, /\.pnpm/);
  mkdirSync(join(app, "node_modules", ".pnpm"), { recursive: true });
  assert.throws(() => execFileSync(process.execPath, ["verify.mjs", "--write"], { cwd, stdio: "pipe" }), /node_modules/);
  const pkg = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
  for (const name of Object.keys(pkg.dependencies)) {
    const dir = join(app, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), "{}");
  }
  execFileSync(process.execPath, ["verify.mjs", "--write"], { cwd });
  assert.equal(verify().trim(), release);
  writeFileSync(join(app, "dist", "index.js"), "");
  assert.throws(verify, /checksum/);
});

test("PM2 deployment halts on pull failure and rejects stale versions", (t) => {
  const cwd = temp(t);
  cpSync(join(project, "deploy.sh"), join(cwd, "deploy.sh"));
  cpSync(join(project, "company", "dist"), join(cwd, "dist"), { recursive: true });
  cpSync(join(project, "package.json"), join(cwd, "package.json"));
  for (const [command, body] of Object.entries({
    git: 'exit "$PULL_STATUS"', pnpm: "echo dependencies", pm2: "echo restart",
    curl: 'echo "$REPORTED"', sleep: "exit 0",
  })) {
    writeFileSync(join(cwd, command), "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
  }
  const run = (status, reported) => spawnSync("bash", ["./deploy.sh"], {
    cwd, encoding: "utf8", env: { ...process.env, PATH: cwd + ":" + process.env.PATH,
      PULL_STATUS: status, REPORTED: reported },
  });
  const halted = run(1, release);
  assert.equal(halted.status, 1);
  assert.equal(halted.stdout, "");
  const stale = run(0, "old");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /did not confirm release/);
  const ready = run(0, release);
  assert.equal(ready.status, 0);
  assert.match(ready.stdout, /restart/);
  assert.match(ready.stdout, /is ready/);
});
