#!/usr/bin/env node
// Gera o conjunto de chaves que vieram dos JSONs de correção v5.
// O runtime usa esta lista para dar precedência ao verbete corrigido sobre
// o gazetteiro de nomes próprios (etimologia) e sobre o POS legado.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const RAIZ = process.cwd();

function findDictReview(start) {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    const cand = join(dir, 'dict-review');
    if (existsSync(cand)) return cand;
    dir = dirname(dir);
  }
  return null;
}

// Arquivos passados como argumento (lote aplicado de outra pasta) vencem a dict-review.
const explicitos = process.argv.slice(2);
const dir = findDictReview(RAIZ);
if (!dir && !explicitos.length) {
  console.error('gen-corrected-keys: pasta "dict-review" não encontrada');
  process.exit(1);
}
const arquivos = explicitos.length
  ? explicitos
  : readdirSync(dir)
      .sort()
      .map((f) => join(dir, f));

const dest = join(RAIZ, '..', '..', 'src', 'lib', 'dictionary', 'corrected-keys.generated.json');

// Parte da lista atual: os JSONs de dict-review são esvaziados depois de cada
// publicação, e recomeçar do zero apagaria as chaves dos lotes anteriores.
const out = existsSync(dest) ? JSON.parse(readFileSync(dest, 'utf8')) : {};
for (const f of arquivos) {
  const m = basename(f).match(/^correcao-bible-data-([a-z]{2,3})\.json$/i);
  if (!m) continue;
  const raw = readFileSync(f, 'utf8').trim();
  if (!raw || raw === '{}') continue;
  const data = JSON.parse(raw);
  const lang = m[1].toLowerCase();
  const keys = [...new Set([...(out[lang] ?? []), ...Object.keys(data).map((k) => k.normalize('NFC'))])];
  if (keys.length) out[lang] = keys.sort();
}

writeFileSync(dest, JSON.stringify(out));
console.log(
  `corrected-keys: ${Object.entries(out).map(([l, ks]) => `${l}=${ks.length}`).join(', ')} → ${dest}`,
);
