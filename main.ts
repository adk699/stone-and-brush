// Build the make.fun entry: copy the game and its screenshots beside this
// script into the output directory (MAKEFUN_OUTPUT_DIR or /output) and
// write dossier.json from the vendored buildDossier.
//
// No third-party packages: Node 22+ built-ins and the vendor library only.

import {
  buildDossier, DossierError, DOSSIER_MAX_BYTES,
} from './vendor/makefun-game.ts';
import {
  cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(process.env.MAKEFUN_OUTPUT_DIR || '/output');

// Caps for this entry (bytes / counts).
const CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
} as const;

function fail(message: string): never {
  console.error(`makefun-build: ${message}`);
  process.exit(1);
}

// 1. The entry must at least have a game/index.html before anything is copied.
const indexPath = join(here, 'game', 'index.html');
if (!existsSync(indexPath) || !statSync(indexPath).isFile()) {
  fail(`missing ${indexPath} — game/index.html is required`);
}
const shotsDir = join(here, 'screenshots');
if (!existsSync(shotsDir) || !statSync(shotsDir).isDirectory()) {
  fail(`missing ${shotsDir} — screenshots/ is required (at least the cover)`);
}

// 2. Fresh output directory.
mkdirSync(outDir, { recursive: true });
for (const sub of ['game', 'screenshots']) {
  rmSync(join(outDir, sub), { recursive: true, force: true });
  cpSync(join(here, sub), join(outDir, sub), { recursive: true });
}

// 3. Dossier. buildDossier reads game/ and screenshots/ from the directory it
//    is given, so run it against the output copy we just made.
let bytes: Uint8Array;
try {
  bytes = buildDossier(outDir, CAPS);
} catch (err) {
  if (err instanceof DossierError) fail(`dossier rejected: ${err.message}${err.limit ? ` (limit: ${err.limit})` : ''}`);
  throw err;
}
if (bytes.length > DOSSIER_MAX_BYTES) fail(`dossier is ${bytes.length} bytes, over the ${DOSSIER_MAX_BYTES} byte cap`);
const dossierPath = join(outDir, 'dossier.json');
writeFileSync(dossierPath, bytes);

function dirSize(dir: string): number {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(join(cur, entry.name));
      else total += statSync(join(cur, entry.name)).size;
    }
  }
  return total;
}

console.log(`out:        ${outDir}`);
console.log(`game:       ${dirSize(join(outDir, 'game'))} bytes`);
console.log(`screenshots:${dirSize(join(outDir, 'screenshots'))} bytes`);
console.log(`dossier:    ${bytes.length} bytes -> ${dossierPath}`);
