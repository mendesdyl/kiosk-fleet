// Packs dist-agent as the release asset the tablet downloads: one folder, kiosk-agent/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const NAME = "kiosk-agent.tar.gz";
const out = resolve("dist-release");
mkdirSync(out, { recursive: true });

const staging = mkdtempSync(join(tmpdir(), "kiosk-release-"));
cpSync("dist-agent", join(staging, "kiosk-agent"), { recursive: true });
// COPYFILE_DISABLE and --no-xattrs keep macOS's extra metadata out of the archive.
execFileSync("tar", ["--no-xattrs", "-czf", join(out, NAME), "-C", staging, "kiosk-agent"], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});
rmSync(staging, { recursive: true, force: true });

const sum = createHash("sha256")
  .update(readFileSync(join(out, NAME)))
  .digest("hex");
writeFileSync(join(out, `${NAME}.sha256`), `${sum}  ${NAME}\n`);
console.log(`Wrote ${join(out, NAME)} and ${NAME}.sha256`);
