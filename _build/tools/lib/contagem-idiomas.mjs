/**
 * Atualiza `src/data/dictLangs.json` do web: quantos livros e verbetes cada
 * idioma tem. É a mesma conta de `scripts/gen-bolls-index.mjs`, e o CI do web
 * reprova o commit do ponteiro quando ela ficou para trás.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function atualizarContagemIdiomas(dictDir, destino) {
  const antes = existsSync(destino) ? JSON.parse(readFileSync(destino, 'utf8')) : {};
  const saida = {};
  const langs = readdirSync(dictDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));
  for (const lang of langs) {
    let books = 0;
    let entries = 0;
    for (const f of readdirSync(join(dictDir, lang))) {
      if (!f.endsWith('.json')) continue;
      let n = 0;
      try {
        n = Object.keys(JSON.parse(readFileSync(join(dictDir, lang, f), 'utf8'))).length;
      } catch {
        /* arquivo quebrado não derruba a contagem */
      }
      if (n > 0) books += 1;
      entries += n;
    }
    if (!books) continue;
    const { fullBytes, slimBytes } = antes[lang] ?? {};
    saida[lang] = {
      books,
      entries,
      ...(typeof fullBytes === 'number' ? { fullBytes } : {}),
      ...(typeof slimBytes === 'number' ? { slimBytes } : {}),
    };
  }
  writeFileSync(destino, `${JSON.stringify(saida, null, 2)}\n`);
}
