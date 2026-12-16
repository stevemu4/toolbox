import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// Capture this process's artifact at startup. The old process must not report a
// new release merely because files on disk have been replaced before restart.
const runtime = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(runtime, "../package.json"), "utf8"));
const hash = createHash("sha256");
for (const name of readdirSync(runtime, { recursive: true, encoding: "utf8" }).sort()) {
    if (name.endsWith(".js")) {
        hash.update(name).update("\0").update(readFileSync(join(runtime, name))).update("\0");
    }
}
export const release = pkg.version + "-" + hash.digest("hex").slice(0, 16);
