// Completes dist-agent so it runs on the tablet on its own: module type, version, tablet files.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync(
  "dist-agent/package.json",
  `${JSON.stringify({ type: "module", version }, null, 2)}\n`,
);

if (existsSync("agent/tablet")) {
  cpSync("agent/tablet", "dist-agent/tablet", { recursive: true });
}
