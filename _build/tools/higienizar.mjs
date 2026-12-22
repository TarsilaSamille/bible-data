#!/usr/bin/env node
/**
 * Limpa os defeitos repetidos dos dicionários (ver lib/higiene.mjs).
 *
 *   node _build/tools/higienizar.mjs            todas as línguas
 *   node _build/tools/higienizar.mjs es ru      só estas
 *   node _build/tools/higienizar.mjs --check    não grava; falha se houver o que limpar
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DICT_DIR, livrosDo, pacotes } from './lib/io.mjs';
import { higienizarLivro, somar } from './lib/higiene.mjs';

export function higienizar(linguas, { gravar = true } = {}) {
  const resumo = {};
  for (const lang of linguas) {
    const dir = join(DICT_DIR, lang);
    const total = {};
    for (const livro of livrosDo(dir)) {
      const arq = join(dir, livro);
      const dados = JSON.parse(readFileSync(arq, 'utf8'));
      const n = higienizarLivro(lang, dados);
      if (!somar(n)) continue;
      for (const [k, v] of Object.entries(n)) if (v) total[k] = (total[k] ?? 0) + v;
      if (gravar) writeFileSync(arq, JSON.stringify(dados, null, 2), 'utf8');
    }
    if (Object.keys(total).length) resumo[lang] = total;
  }
  return resumo;
}

if (process.argv[1]?.endsWith('higienizar.mjs')) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const pedidas = args.filter((a) => !a.startsWith('-'));
  const todas = pacotes().map((p) => (typeof p === 'string' ? p : p.nome ?? p.lang ?? p.codigo));
  const resumo = higienizar(pedidas.length ? pedidas : todas, { gravar: !check });
  for (const [lang, n] of Object.entries(resumo)) console.log(lang, JSON.stringify(n));
  if (!Object.keys(resumo).length) console.log('Nada a limpar.');
  else if (check) process.exit(1);
}
