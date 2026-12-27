// Lantern Predict Steady — make.fun sandbox entrypoint
// (predicted-predictions-week-01, Node 22, standard library only).
//
// Live trading runs outside the sandbox on predicted.gg (node/bot.mjs).
// This entrypoint only hands the grader the binding file: it copies
// PREDICTED.json from the repository root (/bot) to /output/PREDICTED.json.
// It runs offline and reads no secrets (env_secrets: false).

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  copyFileSync(join(BOT_DIR, 'PREDICTED.json'), join(OUTPUT_DIR, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
