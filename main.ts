// Nusantara Ring Runner — make.fun entry builder (Node 22, no dependencies).
//
// Copies the static game/ and screenshots/ trees into the output directory
// (/output, or $MAKEFUN_OUTPUT_DIR when set) and writes dossier.json with
// make.fun's own buildDossier, using exactly the caps from the competition
// gate. The copy walks both trees in sorted order and copies bytes verbatim,
// so two runs over the same repository produce byte-identical output.

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

const repoRoot = dirname(fileURLToPath(import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

function copyTree(name: string): void {
  const source = join(repoRoot, name);
  const destination = join(outputDir, name);
  if (!existsSync(source)) {
    throw new Error(`missing ${name}/ next to main.ts — the entry is incomplete`);
  }
  // Remove any stale copy first so a renamed or deleted file cannot linger
  // in the output and change the dossier between runs.
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true, dereference: false });
}

mkdirSync(outputDir, { recursive: true });
copyTree('game');
copyTree('screenshots');

const dossier = buildDossier(outputDir, CAPS);
writeFileSync(join(outputDir, 'dossier.json'), dossier);

console.log(`nusantara-ring-runner: wrote game/, screenshots/ and dossier.json (${dossier.length} bytes) to ${outputDir}`);
