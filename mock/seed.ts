import { ConfigError, loadConfig } from "../src/config/env.js";
import { deriveKey } from "../src/crypto/secret-key.js";
import { SecretBox } from "../src/crypto/secretbox.js";
import { openDatabase } from "../src/db/client.js";
import { createRepo } from "../src/db/repo.js";
import { MOCK_FLEET } from "./devices.js";

/** `pnpm run mock:seed` — adds the mock fleet to the configured database (idempotent). */
try {
  const { config } = loadConfig(process.env);
  const { db, close } = openDatabase(config.databasePath);
  const repo = createRepo(db, new SecretBox(deriveKey(config.secretKey, "device-tokens")));
  const existing = new Set(repo.listDevices().map((d) => d.name));
  for (const m of MOCK_FLEET) {
    if (existing.has(m.name)) continue;
    const group = repo.listGroups().find((g) => g.name === m.group) ?? repo.createGroup(m.group);
    repo.createDevice({
      name: m.name,
      groupId: group.id,
      provider: "kiosker",
      host: "127.0.0.1",
      port: m.port ?? 8081,
      ssl: false,
      verifyTls: false,
      token: m.token,
      settings: {},
      previewUrl: null,
      notes: `Mock device: ${m.note}`,
      enabled: true,
    });
    console.log(`added ${m.name}`);
  }
  close();
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}
