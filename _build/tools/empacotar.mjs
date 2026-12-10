#!/usr/bin/env node
/**
 * Empacota os pacotes de dicionário para distribuição.
 *
 * Dois formatos, porque há dois consumidores com requisitos opostos:
 *
 *   dict-source-<lang>.zip   a fonte da verdade, campo a campo. É o que o web
 *                            serve e o que outra ferramenta pode consumir.
 *
 *   dict-mobile-<lang>.zip   o que o `DictPackStore` baixa e descompacta em
 *                            `filesDir/dict/<lang>/`.derivado de
 *                            `dict-source`, sem `verses` nem `pos_counts` (que
 *                            ocupam MB e o mobile não lê), com `def` preenchido
 *                            com a glosa do próprio idioma.
 *
 * O glossário PT vai na RAIZ de cada pacote mobile: o `DictPackStore.open()`
 * procura `dict/<arquivo>` em todos os pacotes instalados quando o caminho não
 * tem pasta de idioma, e é assim que uma tradução de glosa grega aparece sem o
 * pacote `pt` estar instalado.
 */

import { existsSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync, statSync, copyFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { availableParallelism } from 'node:os';
import { RAIZ, DICT_DIR, pacotes, livrosDo, lerJson, escreverJson } from './lib/io.mjs';
import { entradaMobile, glosaUtil } from './lib/schema.mjs';

const execFileAsync = promisify(execFile);

/** Cópia binária de um JSON: preserva byte a byte, sem passar por parse. */
const copiarJson = (de, para) => copyFileSync(de, para);

/**
 * Saída do empacotamento.
 *
 * Fica dentro de `_build/` e não na raiz porque a raiz deste repositório é
 * servida publicamente (o web entra com ele como submódulo em
 * `public/data/dict/`): um `dist/` na raiz viraria `/data/dict/dist/`.
 */
const DIST = join(RAIZ, '_build', 'dist');

/**
 * Pacotes que o mobile consome em runtime.
 *
 * Derivado do que a fonte tem, e não da lista de idiomas do web. `grc` e `heb`
 * não entram porque vão embutidos no APK (ver `BUNDLED_LANGS` do
 * `DictPackStore`).
 */
export const PACOTES_MOBILE = ['ar', 'de', 'en', 'es', 'fr', 'gn', 'id', 'it', 'ja', 'ko', 'la', 'pt', 'ru', 'zh'];

/** Diretório das traduções bíblicas (capítulos por livro). */
export const BOLLS_DIR = join(RAIZ, 'bolls');

/** Nomes dos 66 livros na ordem dos IDs bolls (1..66). */
const NOMES_LIVROS = [
  'Genesis',
  'Exodus',
  'Leviticus',
  'Numbers',
  'Deuteronomy',
  'Joshua',
  'Judges',
  'Ruth',
  '1 Samuel',
  '2 Samuel',
  '1 Kings',
  '2 Kings',
  '1 Chronicles',
  '2 Chronicles',
  'Ezra',
  'Nehemiah',
  'Esther',
  'Job',
  'Psalms',
  'Proverbs',
  'Ecclesiastes',
  'Song of Solomon',
  'Isaiah',
  'Jeremiah',
  'Lamentations',
  'Ezekiel',
  'Daniel',
  'Hosea',
  'Joel',
  'Amos',
  'Obadiah',
  'Jonah',
  'Micah',
  'Nahum',
  'Habakkuk',
  'Zephaniah',
  'Haggai',
  'Zechariah',
  'Malachi',
  'Matthew',
  'Mark',
  'Luke',
  'John',
  'Acts',
  'Romans',
  '1 Corinthians',
  '2 Corinthians',
  'Galatians',
  'Ephesians',
  'Philippians',
  'Colossians',
  '1 Thessalonians',
  '2 Thessalonians',
  '1 Timothy',
  '2 Timothy',
  'Titus',
  'Philemon',
  'Hebrews',
  'James',
  '1 Peter',
  '2 Peter',
  '1 John',
  '2 John',
  '3 John',
  'Jude',
  'Revelation',
];

/** Traduções que têm capítulos em `bolls/`. */
export function traducoesBolls() {
  if (!existsSync(BOLLS_DIR)) return [];
  return readdirSync(BOLLS_DIR).filter((n) => {
    const p = join(BOLLS_DIR, n);
    return statSync(p).isDirectory() && readdirSync(p).some((d) => /^\d+$/.test(d));
  }).sort();
}

/**
 * Pacote de texto de uma tradução no formato do bible-reader-web.
 *
 * O web usa `fflate.unzipSync` e abre `<nome do livro>/<cap>.json.gz` para cada
 * livro que a tradução cobre. Os releases antigos publicavam o formato do
 * Android (`<id do livro>/<cap>.json`, sem gzip), que o web não consegue ler:
 * por isso o download falhava em produção mesmo com o CSP correto.
 */
export function pacoteBollsMobile(trad, saidaDir) {
  const origem = join(BOLLS_DIR, trad);
  rmSync(saidaDir, { recursive: true, force: true });
  mkdirSync(saidaDir, { recursive: true });

  let livros = 0;
  let capitulos = 0;
  for (let b = 1; b <= NOMES_LIVROS.length; b++) {
    const dirLivro = join(origem, String(b));
    if (!existsSync(dirLivro)) continue;
    const nome = NOMES_LIVROS[b - 1];
    mkdirSync(join(saidaDir, nome), { recursive: true });
    let n = 0;
    for (const f of readdirSync(dirLivro)) {
      if (!/^\d+\.json$/.test(f)) continue;
      const cap = Number(f.replace('.json', ''));
      if (!Number.isInteger(cap) || cap < 1) continue;
      const dados = readFileSync(join(dirLivro, f));
      writeFileSync(join(saidaDir, nome, `${cap}.json.gz`), gzipSync(dados, { mtime: 0 }));
      capitulos++;
      n++;
    }
    if (n > 0) livros++;
  }
  return { livros, capitulos };
}

/**
 * Pacote mobile de um idioma: os mesmos livros, com o formato enxuto.
 *
 * @param {string} lang
 * @param {string} [saidaDir]
 * @returns {{livros: number, entradas: number}}
 */
export function pacoteMobile(lang, saidaDir = join(DIST, 'mobile', lang)) {
  const origem = join(DICT_DIR, lang);
  rmSync(saidaDir, { recursive: true, force: true });
  mkdirSync(saidaDir, { recursive: true });

  let entradas = 0;
  const livros = livrosDo(origem);
  for (const livro of livros) {
    const brutas = lerJson(join(origem, livro));
    const saida = {};
    for (const [surface, bruta] of Object.entries(brutas)) {
      // Entrada sem glosa nenhuma não serve para nada no mobile: o `glossOf`
      // dele a trata como ausente e a tela cai no tradutor online. Melhor não
      // escrever do que escrever um objeto que a UI lê como "dicionário vazio".
      const e = entradaMobile(bruta, lang);
      if (!glosaUtil(e.def)) continue;
      saida[surface] = e;
      entradas++;
    }
    escreverJson(join(saidaDir, livro), saida);
  }

  // `master.json`: união dos livros já no formato mobile, para a busca sem
  // contexto de livro não precisar abrir 66 arquivos.
  const master = {};
  for (const livro of livros) {
    for (const [surface, e] of Object.entries(lerJson(join(saidaDir, livro)))) {
      if (master[surface] === undefined) master[surface] = e.def;
    }
  }
  escreverJson(join(saidaDir, 'master.json'), master);

  // Índices e glossas temáticas do grego/hebraico: o `OfflineDictManager` os
  // abre por caminho (`dict/grc/lemma_master.json`), então precisam viajar.
  // O grc-index é o mesmo arquivo para todos os idiomas que o usam, então vai
  // na raiz do pacote em vez de dentro de `<lang>/`.
  for (const extra of extrasDo(origem)) {
    copiarJson(join(origem, extra), join(saidaDir, extra));
  }
  const indice = join(RAIZ, 'grc-index.json');
  if (existsSync(indice)) copiarJson(indice, join(saidaDir, 'grc-index.json'));

  return { livros: livros.length, entradas };
}

/**
 * Arquivos que não são livro mas são lidos pelo dicionário.
 *
 * `expanded_*.json` fica de fora: é artefato derivado (ver .gitignore), de
 * centenas de MB, e nenhum consumidor o lê — ir no zip só inflaria o asset.
 */
function extrasDo(dir) {
  return readdirSync(dir).filter((n) => !/^[0-9]{1,2}\.json$/.test(n) && n !== 'README.md' && !/^expanded_.*\.json$/.test(n));
}

/**
 * Zipa um diretório de forma assíncrona. A raiz do zip são os ARQUIVOS do pacote (sem a pasta do
 * idioma dentro): o `DictPackStore` descompacta direto em `filesDir/dict/<lang>/`.
 *
 * `expanded_*.json` é excluído: é artefato derivado de centenas de MB (ver
 * .gitignore) que nenhum consumidor lê — só inflaria o asset.
 */
export async function zipar(dir, destino) {
  rmSync(destino, { force: true });
  await execFileAsync('zip', ['-qr', destino, '.', '-x', 'expanded_*.json'], { cwd: dir, stdio: 'pipe' });
  return destino;
}

/**
 * Utilitário para executar tarefas assíncronas com concorrência limitada.
 */
async function asyncPool(limit, items, iteratorFn) {
  const ret = [];
  const executing = new Set();
  for (const item of items) {
    const p = Promise.resolve().then(() => iteratorFn(item));
    ret.push(p);
    executing.add(p);
    const clean = () => executing.delete(p);
    p.then(clean, clean);
    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }
  return Promise.all(ret);
}

/**
 * @param {{source?: boolean, mobile?: boolean, langs?: string[]}} [opcoes]
 */
export async function empacotar(opcoes = {}) {
  const { source = true, mobile = true, langs } = opcoes;
  const todos = pacotes(DICT_DIR);
  const alvos = langs ?? todos;
  if (!langs) {
    rmSync(DIST, { recursive: true, force: true });
  }
  mkdirSync(DIST, { recursive: true });

  const concurrency = Math.max(1, availableParallelism ? availableParallelism() : 4);
  const tarefas = [];

  // 1. Pacotes source (dict-source-<lang>.zip) - consumido por web e legado
  if (source) {
    for (const lang of alvos) {
      tarefas.push(async () => {
        const zip = await zipar(join(DICT_DIR, lang), join(DIST, `dict-source-${lang}.zip`));
        return { lang, tipo: 'source', zip };
      });
    }
  }

  // 2. Pacotes mobile enxutos (dict-mobile-<lang>.zip) - adicional seguro
  if (mobile) {
    const alvosMobile = alvos.filter((l) => PACOTES_MOBILE.includes(l));
    for (const lang of alvosMobile) {
      tarefas.push(async () => {
        const mobileDir = join(DIST, 'mobile', lang);
        const res = pacoteMobile(lang, mobileDir);
        const zip = await zipar(mobileDir, join(DIST, `dict-mobile-${lang}.zip`));
        return { lang, tipo: 'mobile', zip, entradas: res?.entradas };
      });
    }
  }

  // 3. Pacotes de texto (bolls-mobile-<TRAD>.zip) — consumidos pelo web.
  //    Formato: <nome do livro>/<cap>.json.gz (ver pacoteBollsMobile).
  if (mobile) {
    for (const trad of traducoesBolls()) {
      tarefas.push(async () => {
        const dir = join(DIST, 'bolls-mobile', trad);
        const res = pacoteBollsMobile(trad, dir);
        const zip = await zipar(dir, join(DIST, `bolls-mobile-${trad}.zip`));
        return { trad, tipo: 'bolls-mobile', zip, capitulos: res.capitulos };
      });
    }
  }

  const feitos = await asyncPool(concurrency, tarefas, (task) => task());
  return feitos;
}

if (process.argv[1] && process.argv[1].endsWith('empacotar.mjs')) {
  const langs = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const t0 = Date.now();
  empacotar(langs.length ? { langs } : {})
    .then((feitos) => {
      console.log(`${feitos.length} pacote(s) em dist/ em ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      for (const f of feitos) {
        const extra = f.entradas ? `${f.entradas} entradas` : (f.capitulos ? `${f.capitulos} capítulos` : '');
        console.log(`  ${f.zip.split('/').pop().padEnd(26)} ${extra}`);
      }
    })
    .catch((err) => {
      console.error('Erro ao empacotar:', err);
      process.exit(1);
    });
}
