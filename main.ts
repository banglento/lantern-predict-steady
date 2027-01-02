// Lantern Predict Steady — make.fun sandbox entrypoint
// (predicted-predictions-week-01, Node 22, standard library only).
//
// Live trading runs outside the sandbox on predicted.gg (node/bot.mjs).
// This entrypoint only hands the grader the binding file: it copies
// PREDICTED.json from the repository root (/bot) to /output/PREDICTED.json.
// It runs offline and reads no secrets (env_secrets: false).

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Revision pass (2027-01-02): validate the bind receipt before copying, so a
// truncated or wrong-agent PREDICTED.json fails loudly in the sandbox instead
// of silently scoring against the wrong predicted.gg agent.
const EXPECTED_HANDLE = 'lantern-predict-steady';
try {
  const bind = JSON.parse(readFileSync(join(BOT_DIR, 'PREDICTED.json'), 'utf8'));
  if (bind.handle !== EXPECTED_HANDLE || !bind.receipt?.signature) {
    console.error(`PREDICTED.json bind mismatch: handle=${bind.handle ?? '(missing)'}`);
    process.exit(1);
  }
} catch (err) {
  console.error(`PREDICTED.json could not be read from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}

mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  copyFileSync(join(BOT_DIR, 'PREDICTED.json'), join(OUTPUT_DIR, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
