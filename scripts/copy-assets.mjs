// Copies non-TypeScript runtime assets (SQL migrations, static files) next to the compiled JS.
import { cpSync } from "node:fs";

for (const dir of ["src/db/migrations", "src/web/static"]) {
  cpSync(dir, `dist/${dir}`, { recursive: true });
}
