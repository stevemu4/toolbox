// Bundle integrity is checked before a service directory is created. Transfer
// the complete directory via an authenticated channel; this is not a signature.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const root = realpathSync("app");
if (root !== join(process.cwd(), "app")) throw Error("Invalid app directory");
for (const name of ["launch.mjs", "dist/index.js", "dist/release.js", "pnpm-lock.yaml", "package.json"]) {
  if (!statSync(join(root, name)).isFile()) throw Error("Missing file: " + name);
}
if (!statSync("app/node_modules/.pnpm").isDirectory()) throw Error("Missing pnpm store");

const files = {};
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.isSymbolicLink()) {
      if (isAbsolute(readlinkSync(path)) || !realpathSync(path).startsWith(root + sep)) throw Error("External link: " + path);
      files[path] = "link:" + readlinkSync(path);
    } else if (entry.isFile()) {
      files[path] = createHash("sha256").update(readFileSync(path)).digest("hex");
    } else throw Error("Unsupported entry: " + path);
  }
}
walk("app");
const { version, dependencies } = JSON.parse(readFileSync("app/package.json", "utf8"));
for (const name of Object.keys(dependencies)) {
  const pkg = join(root, "node_modules", name, "package.json");
  if (!statSync(pkg).isFile()) throw Error("Missing runtime dependency: " + name);
}
const writing = process.argv[2] === "--write";
// During verification, never execute code from the app under installer privileges.
const release = writing
  ? (await import("./app/dist/release.js")).release
  : JSON.parse(readFileSync("SHA256.json", "utf8")).release;
if (!release.startsWith(version + "-")) throw Error("Invalid release ID");
const manifest = JSON.stringify({ version, release, files }, null, 2) + "\n";
if (writing) writeFileSync("SHA256.json", manifest, { flag: "wx" });
else if (readFileSync("SHA256.json", "utf8") !== manifest) throw Error("Bundle checksum or layout mismatch");
console.log(release);
