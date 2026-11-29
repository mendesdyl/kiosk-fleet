import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { hashPassword } from "../crypto/password.js";

/**
 * Prints an ADMIN_PASSWORD_HASH for AUTH_MODE=password.
 * Usage: pnpm run hash-password            (prompts, input hidden)
 *        echo -n 'pw' | pnpm run hash-password
 */
async function readPassword(): Promise<string> {
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks)
      .toString("utf8")
      .replace(/\r?\n$/, "");
  }
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  // Mute echo while typing.
  const out = rl as unknown as { _writeToOutput: (s: string) => void };
  let muted = false;
  out._writeToOutput = (s: string) => {
    if (!muted) stdout.write(s);
  };
  const ask = async (q: string) => {
    stdout.write(q);
    muted = true;
    const a = await rl.question("");
    muted = false;
    stdout.write("\n");
    return a;
  };
  const a = await ask("New admin password (12+ chars): ");
  const b = await ask("Repeat: ");
  rl.close();
  if (a !== b) throw new Error("Passwords do not match");
  return a;
}

try {
  const pw = await readPassword();
  const hash = await hashPassword(pw);
  stdout.write(`\nADMIN_PASSWORD_HASH=${hash}\n`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
