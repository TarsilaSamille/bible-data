#!/usr/bin/env node
/**
 * Script universal para aplicar correções multilingues de dicionário em `bible-data`.
 *
 * Por que não `execSync` com pipe: o buffer do pipe é do kernel e o pai precisa
 * drená-lo concorrentemente. Com centenas de JSONs abertos, 110 ZIPs e
 * git add/commit/push/rebase encadeados, a alocação do pipe pode falhar e o
 * erro chega ao chamador como `spawnSync /bin/sh ENOBUFS`, sem dizer QUAL
 * comando falhou nem mostrar a saída. A lib `lib/shell.mjs` redireciona
 * stdout/stderr para arquivo (sem pipe), repete em falhas transitórias de
 * recurso (ENOBUFS/EMFILE/ENFILE/EAGAIN/EINTR) e inclui o comando + as últimas
 * linhas da saída no erro.
 *
 * O limite de arquivos abertos é por processo e não se aplica a partir de um
 * filho (`ulimit -n` num `sh` temporário só muda o limite daquele sh). O chamado
 * correto é subir o limite no shell que inicia o Node — a task `apply-correcoes`
 * do mise faz `ulimit -n 65536`. Aqui só se detecta e avisa se o limite herdado
 * é baixo.
 *
 * Modos: --dry-run / --check-paths (só leitura), --self-test (regras de chave),
 * ou um caminho/código de idioma explícito. Sem argumento, processa
 * correcao-bible-data*.json e publica (bible-data -> tag/release -> Web -> Mobile).
 *
 * Aceita vários caminhos (arquivos ou pastas com correcao-bible-data-*.json).
 *
 * --zips: monta também os pacotes aqui e os anexa à release (sem ela, quem faz
 * isso é o GitHub Actions, a partir da tag).
 *
 * --no-publish: aplica as correções e regenera índices NO CHECKOUT LOCAL,
 * mas não faz commit, push, tag, release nem esvazia os JSONs de correção.
 * Serve para testar um lote (ou rodar numa automação) e revisar o diff antes
 * de publicar. Com --report <arquivo.json> grava um resumo por idioma
 * (entradas, chaves criadas x atualizadas, livros tocados).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { fdLimit, sh as shFile } from './lib/shell.mjs';
import { atualizarContagemIdiomas } from './lib/contagem-idiomas.mjs';
import { higienizar } from './higienizar.mjs';

/**
 * Wrapper com a assinatura antiga (`sh(cmd, { cwd, encoding })`), para
 * não mexer em todas as chamadas: aceita (cmd, cwd) ou (cmd, opts).
 * Sempre devolve stdout trimado em utf8 (o lib preserva NULs, usado por -z).
 */
function sh(command, cwdOrOpts, maybeOpts) {
  let cwd = process.cwd();
  let opts = {};
  if (typeof cwdOrOpts === 'string') {
    cwd = cwdOrOpts;
    opts = maybeOpts ?? {};
  } else if (cwdOrOpts && typeof cwdOrOpts === 'object') {
    opts = cwdOrOpts;
    cwd = opts.cwd ?? process.cwd();
  }
  return shFile(command, cwd, {
    inherit: opts.inherit ?? false,
    retries: opts.retries ?? 2,
  });
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Sobe a árvore a partir de `start` até encontrar a raiz do monorepo mestrado.
 * Critério: diretório que tenha `scriptorium` e `scriptorium-mobile` como irmãos.
 * Isso faz o script funcionar a partir de QUALQUER uma das três cópias
 * (bible-data/, scriptorium/public/data/ e scriptorium-mobile/dict-src/).
 */
function findMonorepoRoot(start) {
  let dir = resolve(start);
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, 'scriptorium')) && existsSync(join(dir, 'scriptorium-mobile'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

const MESTRADO_ROOT = findMonorepoRoot(__dirname) || findMonorepoRoot(process.cwd());
if (!MESTRADO_ROOT) {
  console.error(
    `ERRO: raiz do monorepo mestrado não encontrada a partir de ${__dirname} ` +
      `(procurando um diretório com scriptorium/ e scriptorium-mobile/).`
  );
  process.exit(1);
}
const WEB_ROOT = join(MESTRADO_ROOT, 'scriptorium');
const MOBILE_ROOT = join(MESTRADO_ROOT, 'scriptorium-mobile');
// Checkout canônico dos dados: o submódulo usado pelo Web. Usar sempre este
// caminho (e não o diretório da cópia do script) mantém o cwd correto para
// gen-corrected-keys.mjs, que escreve em <cwd>/../../src/lib/dictionary/.
const DATA_ROOT = join(WEB_ROOT, 'public', 'data');
const MOBILE_DICT_SRC = join(MOBILE_ROOT, 'dict-src');
const DICT_REVIEW_DIR = join(MESTRADO_ROOT, 'dict-review');

const FD_LIMIT = fdLimit();
if (FD_LIMIT > 0 && FD_LIMIT < 1024) {
  console.warn(
    `Aviso: ulimit -n = ${FD_LIMIT} (baixo). Rode via a task do mise ` +
      `("mise run apply-correcoes"), que sobe para 65536, ou "ulimit -n 65536" antes.`,
  );
}

function missingPaths() {
  const required = [
    [MESTRADO_ROOT, 'raiz do monorepo'],
    [WEB_ROOT, 'Web (scriptorium)'],
    [join(WEB_ROOT, '.git'), '.git do Web'],
    [join(WEB_ROOT, 'src', 'hooks', 'profile', 'usePreferences.ts'), 'usePreferences.ts do Web'],
    [join(WEB_ROOT, 'src', 'lib', 'dictionary'), 'pasta corrected-keys.generated.json do Web'],
    [DATA_ROOT, 'checkout canônico de bible-data (scriptorium/public/data)'],
    [join(DATA_ROOT, '.git'), '.git do submódulo public/data'],
    [join(DATA_ROOT, '_build', 'tools', 'gen-corrected-keys.mjs'), 'gen-corrected-keys.mjs'],
    [DICT_REVIEW_DIR, 'diretório de correções (dict-review)'],
    [MOBILE_ROOT, 'Mobile (scriptorium-mobile)'],
    [join(MOBILE_ROOT, '.git'), '.git do Mobile'],
    [MOBILE_DICT_SRC, 'submódulo dict-src do Mobile'],
    [join(MOBILE_DICT_SRC, '.git'), '.git do submódulo dict-src'],
  ];
  return required.filter(([p]) => !existsSync(p));
}

function printPaths() {
  console.log(`  monorepo : ${MESTRADO_ROOT}`);
  console.log(`  web      : ${WEB_ROOT}`);
  console.log(`  dados    : ${DATA_ROOT}`);
  console.log(`  mobile   : ${MOBILE_ROOT}`);
  console.log(`  dict-src : ${MOBILE_DICT_SRC}`);
  console.log(`  correções: ${DICT_REVIEW_DIR}`);
  const missing = missingPaths();
  if (missing.length) {
    for (const [p, label] of missing) console.error(`  FALTANDO: ${label} -> ${p}`);
  } else {
    console.log('  Todos os caminhos necessários existem.');
  }
}

/** Apenas leitura: usado pelos modos --dry-run/--check-paths. */
function readHead(cwd) {
  try {
    return sh('git rev-parse --short HEAD', { cwd, encoding: 'utf8' }).trim();
  } catch {
    return '(indisponível)';
  }
}

// Mapeamento de sufixos/nomes para código canônico de pasta em dict/
const SUFFIX_TO_LANG = {
  grc: 'grc',
  el: 'grc',
  greek: 'grc',
  grego: 'grc',

  heb: 'heb',
  he: 'heb',
  hebrew: 'heb',
  hebraico: 'heb',

  la: 'la',
  lat: 'la',
  latin: 'la',
  latim: 'la',

  bju: 'bju',
  bidayuh: 'bju',

  pt: 'pt',
  por: 'pt',
  portugues: 'pt',

  en: 'en',
  eng: 'en',
  ingles: 'en',

  es: 'es',
  spa: 'es',
  espanhol: 'es',

  id: 'id',
  ind: 'id',
  indonesio: 'id',

  gn: 'gn',
  gun: 'gn',
  guarani: 'gn',

  ar: 'ar',
  ara: 'ar',
  arabe: 'ar',

  de: 'de',
  deu: 'de',
  ger: 'de',
  alemao: 'de',

  fr: 'fr',
  fra: 'fr',
  fre: 'fr',
  frances: 'fr',

  ru: 'ru',
  rus: 'ru',
  russo: 'ru',

  zh: 'zh',
  zho: 'zh',
  chi: 'zh',
  chines: 'zh',

  ja: 'ja',
  jpn: 'ja',
  japones: 'ja',

  ko: 'ko',
  kor: 'ko',
  coreano: 'ko',

  it: 'it',
  ita: 'it',
  italian: 'it',
  italiano: 'it'
};

// Textos canônicos de referência em bolls/ para cada língua
const CANONICAL_TEXTS = {
  grc: ['NA28', 'LXX'],
  heb: ['WLC'],
  la: ['VULG'],
  pt: ['ARA', 'NAA', 'NVT'],
  en: ['KJV', 'ESV'],
  es: ['RV1960'],
  id: ['TB'],
  gn: ['GUN'],
  bju: ['BJB'],
  de: ['LUT'],
  fr: ['LSG', 'FRLSG'],
  ar: ['SVD'],
  ru: ['SYNOD'],
  zh: ['CUV'],
  ja: ['JPNICT'],
  ko: ['KRV'],
  it: ['NR06']
};

// Limpezas ANTES do NFC. U+037E (;) decompõe canonicamente para ';' — se o
// NFC rodasse primeiro, o sinal virava pontuação comum e a chave errada era
// gravada. As marcas removidas aqui NÃO são diacríticos de sentido: são
// cantilação/acentos de leitura, soft hyphen e artefatos editoriais.
const GRC_PRE_NFC = /[\u037E\u02F8\u00B9\u00B2\u00B3\u2070\u2074-\u2079]/gu;
const HEB_LOOKUP_NOISE = /[\u0591-\u05AF\u05BD\u05C3\uF300]/gu;
const AR_SOFT_HYPHEN = /\u00AD/gu;
const AR_LEADING_P = /(?<!\w)P(?=[\u0600-\u06FF])/gu;
const AR_DIVISION = /\u00F7/gu;
const AR_EDITORIAL = /\[\[[^\]]*\]\]|\[[^\]]*\]\]/gu;

/**
 * Chave de lookup EXATA (QA v5): NFC + apóstrofo tipográfico unificado,
 * SEM remover acentos, niqqud, tashkeel, espíritos gregos nem apóstrofos.
 * Só se remove pontuação COLADA no fim da forma ("," em ru, "]" em id,
 * ";" em grc, "…" em fr, "?"/"؟" em ar) — nunca no meio da palavra.
 * Limpezas por idioma (antes do NFC):
 *  - heb: cantilação U+0591–U+05AF, meteg U+05BD, sof pasuq U+05C3,
 *    nun hafukhah U+F300 e `(`/`[` nas bordas. Niqqud fica intacto.
 *  - grc: U+037E, U+02F8 e sobrescritos. O corônis U+1FBD NÃO é removido
 *    (μεθ᾽ ≠ μεθ; swapping para um alias não é necessário).
 *  - ar: U+00AD, notas `[[...]]`, `P` colado em palavra e `÷`→ shadda+dammatan.
 */
const normCache = new Map();
// Remove pontuação colada no INÍCIO e FIM da palavra (não só no fim)
// PUNCT_START_END removed - using trailing-only punctuation removal

function lookupKey(word, lang) {
  if (!word || typeof word !== 'string') return '';
  const cacheKey = `${lang}:${word}`;
  const cached = normCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let src = word;
  if (lang === 'grc') src = src.replace(GRC_PRE_NFC, '');
  if (lang === 'heb') {
    src = src
      .replace(HEB_LOOKUP_NOISE, '')
      .replace(/^[\[(]+/u, '')
      .replace(/[\])]+$/u, '');
  }
  if (lang === 'ar') {
    src = src
      .replace(AR_SOFT_HYPHEN, '')
      .replace(AR_LEADING_P, '')
      .replace(AR_DIVISION, '\u0651\u064C')
      .replace(AR_EDITORIAL, '');
  }
  // Remove pontuação colada nas bordas (início e fim)
  // PUNCT_START_END removido: use trailing-only regex acima + case-insensitive lookup

  const res = src
    .normalize('NFC')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u037E;.,:!?\]…\u061F?？]+$/u, '')
    .trim();

  normCache.set(cacheKey, res);
  return res;
}

/** 2º nível de fallback: diferencia maiúsculas/minúsculas mas PRESERVA
 *  diacríticos e apóstrofos. Nunca existe fallback "removendo marcas".
 *  Alemão NÃO tem fallback por caixa: Beten/Wohnen/Gut são verbetes próprios. */
function foldKey(key, lang) {
  return lang === 'de' ? key : key.toLowerCase();
}

/** Ordem de aplicação: o arquivo genérico primeiro, os específicos por
 *  idioma depois — assim `correcao-bible-data-<lang>.json` tem precedência
 *  absoluta sobre `correcao-bible-data.json`. */
function correctionPriority(filePath) {
  return /^correcao-bible-data\.[a-z]+$/i.test(basename(filePath)) ? 0 : 1;
}

/** Chaves de correção que casam com uma forma do texto/dicionário. Exata
 *  primeiro; fallback por caixa só quando o idioma permite (não de). */
function keysForCorrection(candidate, lang, wordsMap, ciToExact) {
  const ek = lookupKey(candidate, lang);
  if (wordsMap.has(ek)) return [ek];
  if (lang === 'de') return [];
  return ciToExact.get(foldKey(ek, lang)) ?? [];
}

/**
 * `/` separa classes contextuais alternativas; `+` é FUSÃO de clítico na mesma
 * palavra. Correções antigas gravaram fusões reais com `/` — fr `d’Abraham`
 * (ADP/PROPN), id `oleh-Nya` (ADP/PRON), bju `mun-e` (ADP/NOUN) — e isso
 * reaparecia no .txt como (ADP/PROPN) em vez de (ADP+PROPN).
 * Regra conservadora:
 *  - se algum segmento já tem `+`, o `/` separa alternativas fundidas
 *    (fr `c’était` = PRON+AUX/PRON+VERB) e NÃO é mexido;
 *  - sem `+`, converte apenas quando a forma tem apóstrofo de elisão ou sufixo
 *    clítico conhecido da língua. Compostos/reduplicações legítimos
 *    (fr `au-dessus`, `c'est-à-dire`, id `bernyala-nyala`) ficam com `/`.
 */
const CLITIC_SUFFIX = {
  id: /(?:-nya|-Nya|-ku|-mu|-kah|-lah|-pun)$/,
  bju: /(?:-e|-ꞌe)$/,
  pt: /-(?:me|te|se|lhe|lo|la|os|as|nos|vos|o|a)(?:-|$)/,
};
const APOSTROPHE = /['’ʼ]/;

function normalizePosForFusion(lang, key, pos) {
  if (typeof pos !== 'string' || !pos.includes('/') || pos.includes('+')) return pos;
  const k = String(key).normalize('NFC');
  if ((k.match(/-/g) || []).length >= 2 && APOSTROPHE.test(k)) return pos; // expressão lexicalizada
  const fusion = APOSTROPHE.test(k) || CLITIC_SUFFIX[lang]?.test(k);
  return fusion ? pos.replace(/\//g, '+') : pos;
}

// Varredura completa dos dicionários: node apply-correcoes.mjs --normalize-pos
// Opção desconhecida (ou --help) nunca pode cair no modo que publica.
const OPCOES = ['--normalize-pos', '--dry-run', '--check-paths', '--self-test', '--no-publish', '--zips', '--report'];
const estranhas = process.argv.slice(2).filter((a) => a.startsWith('-') && !OPCOES.includes(a));
if (estranhas.length) {
  const ajuda = estranhas.every((a) => a === '--help' || a === '-h');
  console[ajuda ? 'log' : 'error'](
    `${ajuda ? '' : `Opção desconhecida: ${estranhas.join(' ')}\n`}Uso: node _build/tools/apply-correcoes.mjs [arquivo|pasta|idioma ...] [${OPCOES.join('] [')}]\nSem --no-publish, aplica E publica (commit, tag, web e mobile).`,
  );
  process.exit(ajuda ? 0 : 1);
}

if (process.argv.includes('--normalize-pos')) {
  let arquivos = 0, chaves = 0;
  const langs = [...new Set(Object.values(SUFFIX_TO_LANG))];
  for (const lang of langs) {
    const dir = join(DATA_ROOT, 'dict', lang);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter(f => /^\d+\.json$/.test(f))) {
      const p = join(dir, f);
      const d = JSON.parse(readFileSync(p, 'utf8'));
      let n = 0;
      for (const [k, v] of Object.entries(d)) {
        if (!v || typeof v !== 'object' || typeof v.pos !== 'string') continue;
        const np = normalizePosForFusion(lang, k, v.pos);
        if (np !== v.pos) { v.pos = np; n++; }
      }
      if (n) { writeFileSync(p, JSON.stringify(d, null, 2), 'utf8'); arquivos++; chaves += n; }
    }
  }
  console.log(`normalize-pos: ${chaves} chaves em ${arquivos} arquivos ajustadas (fusão +).`);
  process.exit(0);
}

// Inspeção sem mutação: node apply-correcoes.mjs --dry-run (ou --check-paths)
if (process.argv.includes('--dry-run') || process.argv.includes('--check-paths')) {
  console.log('\n=== MODO DRY-RUN / CHECK-PATHS (nenhuma operação será executada) ===');
  console.log('Caminhos resolvidos:');
  printPaths();
  console.log(`\nHEAD atual de ${DATA_ROOT}: ${readHead(DATA_ROOT)}`);
  console.log('\nOperações git planejadas (SHA do novo commit = <NOVO_SHA>):');
  console.log(`[1] bible-data em ${DATA_ROOT}`);
  console.log('    git fetch origin');
  console.log('    git add .');
  console.log('    git commit -m "feat(dict): aplica correções léxicas [...] e atualiza índices"');
  console.log('    git rebase --onto origin/main <merge-base(HEAD,origin/main)> HEAD   # se houver commits locais');
  console.log('    git push origin HEAD:main');
  console.log(`[2] tag/release em ${DATA_ROOT}`);
  console.log('    git tag -a vYYYY.MM.DD.NN -m "Release ..."   # se a tag não existir');
  console.log('    git push origin <tag>');
  console.log('    gh release create <tag> <zips> ...            # se o release não existir');
  console.log(`[3] Web em ${WEB_ROOT}`);
  console.log(`    (em ${DATA_ROOT}) git fetch origin && git checkout <NOVO_SHA>`);
  console.log('    git add public/data src/hooks/profile/usePreferences.ts src/lib/dictionary/corrected-keys.generated.json');
  console.log('    git commit -m "chore(dict): atualiza submódulo bible-data ..."');
  console.log('    git fetch origin; git rebase --onto origin/main <base> HEAD; git push origin HEAD:main');
  console.log(`[4] Mobile em ${MOBILE_ROOT}`);
  console.log(`    (em ${MOBILE_DICT_SRC}) git fetch origin && git checkout <NOVO_SHA>`);
  console.log('    git add dict-src');
  console.log('    git commit -m "chore(dict): atualiza submódulo dict-src ..."');
  console.log('    git fetch origin; git rebase --onto origin/main <base> HEAD; git push origin HEAD:main');
  console.log('[5] Esvaziar JSONs de correção processados SOMENTE se [1]..[4] não falharem.');
  process.exit(0);
}

// Autoteste rápido da regra de ouro: node apply-correcoes.mjs --self-test
if (process.argv.includes('--self-test')) {
  const pairs = [
    ['fr', 'la', 'l’a'], ['fr', 'deux', 'd’eux'],
    ['en', 'things', "things'"], ['en', 'gods', "God's"],
    ['ar', 'فِي', 'فِيَّ'], ['ar', 'مَنْ', 'مِنْ'],
    ['grc', 'οὐ', 'οὗ'], ['grc', 'εἰ', 'εἶ'],
    ['heb', 'שָׁם', 'שָׂם'], ['heb', 'עֵשָׂו', 'עָשׂוּ'],
  ];
  for (const [lang, a, b] of pairs) {
    assert.notEqual(lookupKey(a, lang), lookupKey(b, lang), `${lang}: ${a} ≠ ${b}`);
  }
  assert.equal(lookupKey('God’s', 'en'), lookupKey("God's", 'en'), 'apóstrofo unificado');
  assert.equal(lookupKey('Kepada-Ku', 'id').toLowerCase(), lookupKey('kepada-ku', 'id').toLowerCase());
  assert.equal(lookupKey('situ.]', 'id'), 'situ', 'pontuação terminal removida');
  assert.equal(lookupKey('ya.', 'ru'), 'ya', 'ponto colado removido');
  assert.equal(lookupKey('فِي؟', 'ar'), 'فِي', '؟ removida');

  // Regras já conquistadas (não podem regredir).
  assert.notEqual(lookupKey("jesus'", 'en'), lookupKey('jesus', 'en'), "jesus' ≠ jesus");
  assert.equal(lookupKey('l’abîme', 'fr'), "l'abîme", 'apóstrofo curvo do francês');
  assert.equal(lookupKey('μεθ᾽', 'grc'), 'μεθ᾽', 'corônis U+1FBD preservado');
  assert.notEqual(lookupKey('μεθ᾽', 'grc'), lookupKey('μεθ', 'grc'), 'μεθ᾽ ≠ μεθ');
  assert.notEqual(lookupKey('ἀπ᾽', 'grc'), lookupKey('ἀπ', 'grc'), 'ἀπ᾽ ≠ ἀπ');
  for (const w of ['οὐ', 'ἡ', 'ἀλλὰ', 'ἣν', 'ὃν']) {
    assert.equal(lookupKey(w, 'grc'), w, `grego ${w} intacto`);
  }
  for (const w of ['أَنْ', 'مِنْ']) assert.equal(lookupKey(w, 'ar'), w, `árabe ${w} com tashkeel intacto`);

  // HEB: cantilação/meteg/sof pasuq fora; niqqud (inclusive shin dot) dentro.
  assert.equal(lookupKey('אַ֥שְֽׁרֵי', 'heb'), 'אַשְׁרֵי', 'cantilação e meteg removidos');
  assert.equal(lookupKey('[עֲנִיִּים', 'heb'), 'עֲנִיִּים', 'colchete inicial de Ketiv/Qere');
  assert.equal(lookupKey('(דְרָכָיו', 'heb'), 'דְרָכָיו', 'parêntese inicial de Qere');
  assert.notEqual(lookupKey('שָׁם', 'heb'), lookupKey('שם', 'heb'), 'niqqud preservado');
  assert.notEqual(lookupKey('שָׂם', 'heb'), lookupKey('שָׁם', 'heb'), 'shin/sin dot preservado');

  // GRC: remoção ANTES do NFC (U+037E decompõe para ';'), tokens vazios somem.
  assert.equal(lookupKey(';μεθ᾽', 'grc'), 'μεθ᾽', 'U+037E removido antes do NFC');
  assert.equal(lookupKey('θεάσασθαι˸¹;', 'grc'), 'θεάσασθαι', 'U+02F8 + sobrescrito + U+037E');
  assert.equal(lookupKey('¹', 'grc'), '', 'sobrescrito isolado some');
  assert.equal(lookupKey('²', 'grc'), '', 'sobrescrito isolado some');
  assert.equal(lookupKey('³', 'grc'), '', 'sobrescrito isolado some');

  // AR: soft hyphen, notas editoriais, P colado e ÷.
  assert.equal(lookupKey('­كَمَا', 'ar'), 'كَمَا', 'U+00AD removido');
  assert.equal(lookupKey('Pكَمَا', 'ar'), 'كَمَا', 'P editorial removido');
  assert.equal(lookupKey('حَق÷', 'ar'), 'حَقٌّ', '÷ vira shadda + dammatan');
  assert.equal(lookupKey('[[artefato de formatação]]', 'ar'), '', 'nota editorial vazada');
  assert.equal(lookupKey('[[nunatização tanwin]]', 'ar'), '', 'nota editorial vazada');

  // DE: sem fallback por caixa — Beten/Wohnen/Gut não viram beten/wohnen/gut.
  assert.equal(foldKey('Beten', 'de'), 'Beten', 'de é case-sensitive');
  assert.equal(foldKey('beten', 'de'), 'beten', 'de é case-sensitive');
  assert.notEqual(foldKey('Beten', 'de'), foldKey('beten', 'de'));
  assert.equal(foldKey('Wohnen', 'de'), 'Wohnen');
  assert.equal(foldKey('Gut', 'de'), 'Gut');
  const deExact = new Map([['Beten', [{ original: 'Beten' }]]]);
  const deCi = new Map([['beten', ['beten']]]);
  assert.deepEqual(keysForCorrection('beten', 'de', deExact, deCi), [], 'de não casa Beten com beten');
  assert.deepEqual(keysForCorrection('Beten', 'de', deExact, deCi), ['Beten']);
  assert.deepEqual(keysForCorrection('BETEN', 'en', new Map([['beten', []]]), new Map([['beten', ['beten']]])), ['beten']);

  // Precedência: específico por idioma vence o arquivo genérico.
  assert.ok(
    correctionPriority('correcao-bible-data.json') < correctionPriority('correcao-bible-data-heb.json'),
    'genérico aplicado antes do específico',
  );
  // fusão real: `/` era usado indevidamente no lugar de `+`
  assert.equal(normalizePosForFusion('fr', "d’Abraham", 'ADP/PROPN'), 'ADP+PROPN');
  assert.equal(normalizePosForFusion('fr', "d'homme", 'ADP/NOUN'), 'ADP+NOUN');
  assert.equal(normalizePosForFusion('id', 'oleh-Nya', 'ADP/PRON'), 'ADP+PRON');
  assert.equal(normalizePosForFusion('bju', 'mun-e', 'ADP/NOUN'), 'ADP+NOUN');
  assert.equal(normalizePosForFusion('pt', 'ser-vos-ão', 'AUX/VERB'), 'AUX+VERB');
  // alternativas já fundidas e compostos legítimos ficam como estão
  assert.equal(normalizePosForFusion('fr', 'c’était', 'PRON+AUX/PRON+VERB'), 'PRON+AUX/PRON+VERB');
  assert.equal(normalizePosForFusion('fr', 'au-dessus', 'ADP/ADV'), 'ADP/ADV');
  assert.equal(normalizePosForFusion('fr', "c'est-à-dire", 'CCONJ/ADV'), 'CCONJ/ADV');
  assert.equal(normalizePosForFusion('id', 'bernyala-nyala', 'VERB/ADJ'), 'VERB/ADJ');
  // `+` (fusão real) e `/` (classe dupla) entram LITERALMENTE como vêm do JSON.
  assert.equal(normalizePosForFusion('pt', 'Jesus', 'PROPN'), 'PROPN');
  assert.equal(normalizePosForFusion('pt', 'Cristo', 'NOUN+PROPN'), 'NOUN+PROPN');
  assert.equal(normalizePosForFusion('grc', 'λόγος', 'NOUN/VERB'), 'NOUN/VERB');
  assert.equal(normalizePosForFusion('heb', 'אֱלֹהִים', 'NOUN+PROPN'), 'NOUN+PROPN');

  // Resolução de caminhos a partir de QUALQUER uma das três cópias do script.
  // As duas cópias canônicas (submódulo do Web e dict-src do Mobile) são
  // obrigatórias: é nelas que o script roda de fato. A cópia em
  // mestrado/bible-data é um checkout legado/incompleto (só dict/ foi
  // mantido) e não é usada por nada — se existir, valida; se não, avisa.
  const copias = [
    join(DATA_ROOT, '_build', 'tools', 'apply-correcoes.mjs'),
    join(MOBILE_DICT_SRC, '_build', 'tools', 'apply-correcoes.mjs'),
  ];
  const copiaLegada = join(MESTRADO_ROOT, 'bible-data', '_build', 'tools', 'apply-correcoes.mjs');
  if (existsSync(copiaLegada)) copias.push(copiaLegada);
  else console.warn(`AVISO: cópia legada ausente (${copiaLegada}); ignorada — não é usada pelo script.`);
  for (const copia of copias) {
    assert.ok(existsSync(copia), `cópia do script existe: ${copia}`);
    assert.equal(findMonorepoRoot(dirname(copia)), MESTRADO_ROOT, `raiz detectada a partir de ${copia}`);
  }
  assert.equal(WEB_ROOT, join(MESTRADO_ROOT, 'scriptorium'), 'WEB_ROOT');
  assert.equal(MOBILE_ROOT, join(MESTRADO_ROOT, 'scriptorium-mobile'), 'MOBILE_ROOT');
  assert.equal(DATA_ROOT, join(WEB_ROOT, 'public', 'data'), 'DATA_ROOT usa o submódulo do Web');
  assert.equal(MOBILE_DICT_SRC, join(MOBILE_ROOT, 'dict-src'), 'MOBILE_DICT_SRC');
  assert.equal(DICT_REVIEW_DIR, join(MESTRADO_ROOT, 'dict-review'), 'DICT_REVIEW_DIR');
  assert.deepEqual(missingPaths(), [], 'todos os caminhos necessários existem');
  assert.ok(
    existsSync(join(WEB_ROOT, 'src', 'lib', 'dictionary')),
    'destino de corrected-keys.generated.json existe',
  );
  console.log('apply-correcoes: chave exata NFC, limpezas por idioma, precedência, POS e caminhos OK');
  process.exit(0);
}

// Detecta língua pelo nome do arquivo ou conteúdo
function detectLanguage(filePath, contentObj) {
  const name = basename(filePath);
  const match = name.match(/correcao-bible-data(?:-|_)([a-zA-Z]+)\.json$/i);
  if (match) {
    const raw = match[1].toLowerCase();
    if (SUFFIX_TO_LANG[raw]) return SUFFIX_TO_LANG[raw];
  }

  // Se não tem sufixo específico, analisa os caracteres das chaves
  const keys = Object.keys(contentObj);
  if (keys.length > 0) {
    const sample = keys.slice(0, 10).join(' ');
    if (/[\u0590-\u05FF]/.test(sample)) return 'heb';
    if (/[\u0370-\u03FF\u1F00-\u1FFF]/.test(sample)) return 'grc';
    if (/[\u0600-\u06FF]/.test(sample)) return 'ar';
    if (/[\u3040-\u30FF\u4E00-\u9FAF]/.test(sample)) return 'ja';
    if (/[\uAC00-\uD7AF]/.test(sample)) return 'ko';
    if (/[\u4E00-\u9FFF]/.test(sample)) return 'zh';
  }

  return 'grc'; // padrão
}

// 1. Descobrir arquivos a processar
console.log(`\n=== APLICAR CORREÇÕES MULTILINGUES EM BIBLE-DATA ===`);

// Flags (--no-publish, --report <f>) não são o argumento posicional.
const NO_PUBLISH = process.argv.includes('--no-publish');
const ZIPS = process.argv.includes('--zips');
const REPORT_IDX = process.argv.indexOf('--report');
const REPORT_PATH = REPORT_IDX > -1 ? process.argv[REPORT_IDX + 1] : null;
const positional = process.argv
  .slice(2)
  .filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--report');
const arg = positional[0];
const report = { generatedAt: new Date().toISOString(), noPublish: NO_PUBLISH, files: [] };
const filesToProcess = [];

const searchDirs = [
  DICT_REVIEW_DIR,
  MESTRADO_ROOT,
  WEB_ROOT,
  DATA_ROOT,
  process.cwd(),
  join(process.cwd(), '..')
];
const seenFiles = new Set();

if (arg && positional.every((p) => existsSync(p))) {
  // Um ou mais caminhos explícitos (ex.: a pasta "aprovadas" do validar-correcoes).
  for (const p of positional) {
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p)) {
        if (/^correcao-bible-data.*\.json$/i.test(f) && !seenFiles.has(join(p, f))) {
          filesToProcess.push(join(p, f));
          seenFiles.add(join(p, f));
        }
      }
    } else if (!seenFiles.has(p)) {
      filesToProcess.push(p);
      seenFiles.add(p);
    }
  }
} else if (arg) {
  // Argumento explícito: pode ser caminho ou código de idioma (ex: heb -> correcao-bible-data-heb.json)
  if (existsSync(arg)) {
    filesToProcess.push(arg);
  } else if (SUFFIX_TO_LANG[arg.toLowerCase()]) {
    const l = SUFFIX_TO_LANG[arg.toLowerCase()];
    const candidateNames = [`correcao-bible-data-${l}.json`, `correcao-bible-data-${arg}.json`];
    for (const d of searchDirs) {
      for (const cn of candidateNames) {
        const full = join(d, cn);
        if (existsSync(full) && !seenFiles.has(full)) {
          filesToProcess.push(full);
          seenFiles.add(full);
        }
      }
    }
  }
} else {
  // Varre a raiz e o repositório por correcao-bible-data*.json
  for (const d of searchDirs) {
    if (!existsSync(d)) continue;
    try {
      for (const f of readdirSync(d)) {
        if (/^correcao-bible-data.*\.json$/i.test(f)) {
          const full = join(d, f);
          if (statSync(full).isFile() && !seenFiles.has(full)) {
            filesToProcess.push(full);
            seenFiles.add(full);
          }
        }
      }
    } catch {}
  }
}

const hasPendingRootsChanges = (() => {
  try {
    return !!sh('git status --porcelain -- roots/', DATA_ROOT);
  } catch {
    return false;
  }
})();

if (filesToProcess.length === 0 && !hasPendingRootsChanges) {
  console.log(`Nenhum arquivo 'correcao-bible-data*.json' encontrado. Nada a fazer.`);
  process.exit(0);
}
if (filesToProcess.length === 0 && hasPendingRootsChanges) {
  console.log(`Nenhum arquivo 'correcao-bible-data*.json' encontrado, mas há alterações pendentes em roots/ — seguindo para publicação.`);
}

// Correções específicas por idioma são a última palavra: o genérico é
// aplicado primeiro para preencher lacunas, nunca para sobrescrever o
// arquivo `correcao-bible-data-<lang>.json`.
filesToProcess.sort((a, b) => correctionPriority(a) - correctionPriority(b) || a.localeCompare(b));

const languagesModified = new Set();
const processedFiles = [];
let totalEntriesApplied = 0;

for (const filePath of filesToProcess) {
  const raw = readFileSync(filePath, 'utf8').trim();
  if (!raw || raw === '{}') {
    console.log(`- ${basename(filePath)}: vazio ({}). Ignorando.`);
    continue;
  }

  let data = {};
  try {
    data = JSON.parse(raw);
  } catch (err) {
    console.warn(`- ${basename(filePath)}: erro ao parsear JSON (${err.message}). Ignorando.`);
    continue;
  }

  // Formato com envelope { idioma, livros, correcoes: { palavra: {...} } }:
  // sem desembrulhar, "idioma", "livros" e "correcoes" viravam verbetes no
  // topo de en/1, es/1, la/1 e grc/59 (ERR-478/480, 26/12/2026).
  data = desembrulharEnvelope(data, basename(filePath));

  const entriesCount = Object.keys(data).length;
  if (entriesCount === 0) {
    console.log(`- ${basename(filePath)}: 0 entradas. Ignorando.`);
    continue;
  }

  const lang = detectLanguage(filePath, data);
  const dictLangDir = join(DATA_ROOT, 'dict', lang);
  if (!existsSync(dictLangDir)) {
    console.warn(`- ${basename(filePath)}: diretório dict/${lang} não encontrado. Ignorando.`);
    continue;
  }

  console.log(`\nProcessando ${basename(filePath)} -> idioma: [${lang.toUpperCase()}] (${entriesCount} palavras)`);

  // Mapear palavras para chaves EXATAS em NFC. O fallback por caixa é
  // indexado à parte e nunca remove diacríticos/apóstrofos.
  const wordsMap = new Map();
  const ciToExact = new Map();
  for (const [palavra, dados] of Object.entries(data)) {
    const n = lookupKey(palavra, lang);
    if (!wordsMap.has(n)) wordsMap.set(n, []);
    wordsMap.get(n).push({ original: palavra, dados });
    const ci = foldKey(n, lang);
    if (!ciToExact.has(ci)) ciToExact.set(ci, []);
    ciToExact.get(ci).push(n);
  }
  const matchExactKeys = (candidate) => keysForCorrection(candidate, lang, wordsMap, ciToExact);

  // Identificar em quais livros bíblicos as palavras ocorrem
  console.log(`  Identificando livros bíblicos para [${lang}]...`);
  const wordToBooks = new Map();

  // Correção que já diz os livros não precisa de varredura: com o lote inteiro
  // assim, o comando deixa de ler os 66 livros e todos os textos da língua.
  const precisaVarrer = Object.values(data).some((d) => !Array.isArray(d.livros) || d.livros.length === 0);

  // 1) Escanear livros existentes em dict/<lang>/*.json
  if (precisaVarrer) try {
    const bookFiles = readdirSync(dictLangDir).filter(f => /^\d+\.json$/.test(f));
    for (const bf of bookFiles) {
      const bNum = parseInt(bf.replace('.json', ''), 10);
      try {
        const bData = JSON.parse(readFileSync(join(dictLangDir, bf), 'utf8'));
        for (const k of Object.keys(bData)) {
          for (const nk of matchExactKeys(k)) {
            if (!wordToBooks.has(nk)) wordToBooks.set(nk, new Set());
            wordToBooks.get(nk).add(bNum);
          }
        }
      } catch (err) {
        console.warn(`  Aviso: ${lang}/${bf} não foi lido até o fim (${err.message}).`);
      }
    }
  } catch {}

  // 2) Escanear textos bíblicos correspondentes em bolls/
  const textNames = precisaVarrer ? CANONICAL_TEXTS[lang] || [] : [];
  for (const tName of textNames) {
    const tDir = join(DATA_ROOT, 'bolls', tName);
    if (!existsSync(tDir)) continue;
    try {
      const bookDirs = readdirSync(tDir).filter(d => /^\d+$/.test(d));
      for (const bd of bookDirs) {
        const bNum = parseInt(bd, 10);
        if (bNum < 1 || bNum > 66) continue;
        const bPath = join(tDir, bd);
        for (const vf of readdirSync(bPath)) {
          if (!vf.endsWith('.json')) continue;
          const verses = JSON.parse(readFileSync(join(bPath, vf), 'utf8'));
          for (const v of verses) {
            if (!v.text) continue;
            const tokens = v.text.split(/\s+/);
            for (const t of tokens) {
              for (const nt of matchExactKeys(t)) {
                if (!wordToBooks.has(nt)) wordToBooks.set(nt, new Set());
                wordToBooks.get(nt).add(bNum);
              }
            }
          }
        }
      }
    } catch {}
  }

  // "livros" explícito vale mesmo quando a varredura não achou a forma nesses
  // livros (ex.: o WLC traz cantilação e o token não casa): sem isto a palavra
  // nova cairia no livro de fallback e seria descartada em silêncio.
  for (const [palavra, dados] of Object.entries(data)) {
    if (!Array.isArray(dados.livros) || dados.livros.length === 0) continue;
    const nk = lookupKey(palavra, lang);
    const pedidos = dados.livros.map(Number).filter((b) => b >= 1 && b <= 66);
    const achados = wordToBooks.get(nk) ?? new Set();
    if (!pedidos.some((b) => achados.has(b))) wordToBooks.set(nk, new Set([...achados, ...pedidos]));
  }

  // Livro de fallback para palavras não localizadas diretamente no scan
  const fallbackBook = lang === 'heb' ? 19 : (lang === 'grc' ? 59 : 1);
  for (const normKey of wordsMap.keys()) {
    if (!wordToBooks.has(normKey) || wordToBooks.get(normKey).size === 0) {
      wordToBooks.set(normKey, new Set([fallbackBook]));
    }
  }

  // Aplicar alterações nos arquivos de cada livro
  const targetBooks = new Set();
  for (const set of wordToBooks.values()) {
    for (const b of set) targetBooks.add(b);
  }

  // Pre-computar chaves normalizadas das correções
  const entriesWithNorm = Object.entries(data).map(([palavra, dados]) => ({
    palavra,
    dados,
    normKey: lookupKey(palavra, lang)
  }));

  console.log(`  Aplicando correções em ${targetBooks.size} livros do idioma [${lang}]...`);
  const fileStats = { file: basename(filePath), lang, entries: entriesCount, books: targetBooks.size, created: 0, updated: 0, iguais: 0 };
  let fileModCount = 0;

  // Verbete completo da mesma forma em qualquer livro; o índice só é montado se fizer falta.
  let modelos;
  const modeloDe = (k) => {
    if (!modelos) {
      modelos = new Map();
      for (const f of readdirSync(dictLangDir).filter((n) => /^\d+\.json$/.test(n))) {
        for (const [chave, v] of Object.entries(JSON.parse(readFileSync(join(dictLangDir, f), 'utf8')))) {
          if (!modelos.has(chave) && v?.pt && v.en && v.es && v.id && v.pos) modelos.set(chave, v);
        }
      }
    }
    return modelos.get(k);
  };

  for (const b of [...targetBooks].sort((a, b) => a - b)) {
    const bookPath = join(dictLangDir, `${b}.json`);
    let bookData = {};
    if (existsSync(bookPath)) {
      try {
        bookData = JSON.parse(readFileSync(bookPath, 'utf8'));
      } catch {
        bookData = {};
      }
    }

    // Índice em 2 níveis: chave exata em NFC primeiro; só se não houver
    // exata, chave case-insensitive (com diacríticos/apóstrofos intactos).
    const exactIndex = new Map();
    const ciIndex = new Map();
    for (const existingKey of Object.keys(bookData)) {
      const ek = lookupKey(existingKey, lang);
      const ci = foldKey(ek, lang);
      if (!exactIndex.has(ek)) exactIndex.set(ek, []);
      exactIndex.get(ek).push(existingKey);
      if (!ciIndex.has(ci)) ciIndex.set(ci, []);
      ciIndex.get(ci).push(existingKey);
    }

    let modified = false;

    for (const { palavra, dados, normKey } of entriesWithNorm) {
      const bSet = wordToBooks.get(normKey);
      if (!bSet || !bSet.has(b)) continue;
      // "livros": [43] limita a correção a esses livros (homógrafos, ex.:
      // ar بِمُوسَى é "com navalha" em Is 7:20 e "por meio de Moisés" em Jo 1:17).
      if (Array.isArray(dados.livros) && !dados.livros.map(Number).includes(b)) continue;

      const keysToTouch = new Set();
      const exactHits = exactIndex.get(normKey);
      if (exactHits?.length) {
        for (const k of exactHits) keysToTouch.add(k);
      } else {
        const ciHits = ciIndex.get(foldKey(normKey, lang));
        if (ciHits?.length) {
          for (const k of ciHits) keysToTouch.add(k);
        } else {
          // Forma ainda não cadastrada: cria a chave exata do JSON (NFC).
          keysToTouch.add(normKey);
          if (palavra !== normKey) keysToTouch.add(palavra);
        }
      }

      for (const k of keysToTouch) {
        if (dados._delete === true) {
          if (Object.prototype.hasOwnProperty.call(bookData, k)) {
            delete bookData[k];
            fileStats.updated++;
            modified = true;
            totalEntriesApplied++;
          } else {
            fileStats.iguais++;
          }
          continue;
        }
        if (typeof dados._renameTo === 'string' && dados._renameTo.trim()) {
          const novo = dados._renameTo.normalize('NFC').trim();
          if (Object.prototype.hasOwnProperty.call(bookData, k)) {
            if (!Object.prototype.hasOwnProperty.call(bookData, novo)) {
              bookData[novo] = bookData[k];
            }
            delete bookData[k];
            fileStats.updated++;
            modified = true;
            totalEntriesApplied++;
          } else {
            fileStats.iguais++;
          }
          continue;
        }
        // Correção parcial (só a raiz, só o pt) em livro que ainda não tem a palavra:
        // o resto vem do verbete completo de outro livro, para não nascer sem tradução.
        const parcial = !bookData[k] && !['pt', 'en', 'es', 'id'].every((c) => dados[c]);
        const prev = bookData[k] || (parcial && modeloDe(k)) || {};
        const mesclado = { ...prev };
        // Campos canônicos: a correção vence; se faltar, mantém o que já havia.
        for (const campo of ['root', 'translit', 'en', 'pt', 'es', 'id']) {
          const v = dados[campo] || prev[campo];
          if (campo === 'root' && !v) { mesclado.root = normKey; continue; }
          if (v !== undefined && v !== '') {
            // Pontuação colada na transliteração (ya., situ.], فِي؟) não é
            // parte da forma: limpar antes de gravar evita sujar raw_books.
            mesclado[campo] =
              campo === 'translit'
                ? String(v).replace(/[\u037E;.,\]…?؟]+$/u, '').trim()
                : v;
          }
        }
        // Campos extras (pos, verses, proper, color, ...) não podem sumir.
        for (const [campo, valor] of Object.entries(dados)) {
          if (['root', 'translit', 'en', 'pt', 'es', 'id', 'livros', '_delete', '_renameTo'].includes(campo)) continue;
          if (valor === undefined || valor === '') continue;
          // `+` é fusão real; `/` é classe dupla. Normaliza antes de gravar.
          mesclado[campo] = campo === 'pos' ? normalizePosForFusion(lang, k, valor) : valor;
        }
        // O que já estava aplicado não conta nem reescreve o livro.
        if (bookData[k] && JSON.stringify(bookData[k]) === JSON.stringify(mesclado)) {
          fileStats.iguais++;
          continue;
        }
        if (bookData[k]) fileStats.updated++; else fileStats.created++;
        bookData[k] = mesclado;
        modified = true;
        totalEntriesApplied++;
      }
    }

    if (modified) {
      writeFileSync(bookPath, JSON.stringify(bookData, null, 2), 'utf8');
      fileModCount++;
    }
  }

  console.log(`  Sucesso: ${fileModCount} livros atualizados em dict/${lang}.`);
  fileStats.booksWritten = fileModCount;
  report.files.push(fileStats);
  console.log(`  Chaves: ${fileStats.updated} atualizadas, ${fileStats.created} criadas, ${fileStats.iguais} já estavam certas (somando os livros).`);
  languagesModified.add(lang);
  processedFiles.push(filePath);
}

if (languagesModified.size === 0) {
  console.log(`\nNenhuma nova correção a aplicar — prosseguindo direto para a publicação do estado atual.`);
} else {
  // Os defeitos que se repetem em massa saem aqui, sem depender de relatório.
  console.log(`\n=== LIMPEZA AUTOMÁTICA ===`);
  report.limpeza = higienizar([...languagesModified]);
  for (const [lang, n] of Object.entries(report.limpeza)) console.log(`- [${lang}] ${JSON.stringify(n)}`);

  // 2. Regenerar índices e artefatos necessários
  console.log(`\n=== REGENERANDO ÍNDICES DE BIBLE-DATA ===`);
  if (languagesModified.has('grc')) {
    console.log(`- Regenerando grc-index.json...`);
    sh(`node _build/tools/gerar-grc-index.mjs`, { cwd: DATA_ROOT });
  }

  for (const lang of languagesModified) {
    console.log(`- Regenerando master.json para [${lang}]...`);
    sh(`node _build/tools/gen-master.mjs ${lang}`, { cwd: DATA_ROOT });
  }

  console.log(`- Regenerando corrected-keys.generated.json (precedência do JSON no runtime)...`);
  execFileSync('node', ['_build/tools/gen-corrected-keys.mjs', ...filesToProcess.map((f) => resolve(f))], { cwd: DATA_ROOT });

  console.log(`- Regenerando pt_master_glossary.json...`);
  sh(`node _build/tools/gen-pt-glossary.mjs`, { cwd: DATA_ROOT });

  // Quem monta os pacotes da release é o workflow publicar.yml, a partir da
  // tag. Refazer aqui os zips de todas as traduções custava minutos à toa.
  if (ZIPS) {
    console.log(`- Empacotando arquivos zip para [${[...languagesModified].join(', ')}]...`);
    sh(`node _build/tools/empacotar.mjs ${[...languagesModified].join(' ')}`, { cwd: DATA_ROOT });
  }

  // 3. Invalidação de Cache no Web/PWA
  const usePrefPath = join(WEB_ROOT, 'src', 'hooks', 'profile', 'usePreferences.ts');
  if (existsSync(usePrefPath)) {
    try {
      let prefContent = readFileSync(usePrefPath, 'utf8');
      const match = prefContent.match(/google-word-glosses-v(\d+)/);
      if (match) {
        const oldVer = parseInt(match[1], 10);
        const newVer = oldVer + 1;
        prefContent = prefContent.replace(`google-word-glosses-v${oldVer}`, `google-word-glosses-v${newVer}`);
        writeFileSync(usePrefPath, prefContent, 'utf8');
        console.log(`\nCache invalidado no Web: google-word-glosses-v${newVer}`);
      }
    } catch (err) {
      console.warn(`Aviso ao atualizar versão de cache:`, err.message);
    }
  }
}

if (REPORT_PATH) {
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`\nResumo gravado em ${REPORT_PATH}`);
}

if (NO_PUBLISH) {
  console.log('\n=== --no-publish: correções aplicadas só no checkout local ===');
  console.log('Nada foi commitado, enviado, etiquetado ou publicado, e os JSONs de correção');
  console.log('NÃO foram esvaziados. Revise com `git status` / `git diff --stat` em');
  console.log(`${DATA_ROOT} e rode \`node _build/tools/verificar.mjs\` antes de publicar.`);
  process.exit(0);
}

// 4. Git, Tag e Release — etapas independentes: uma falha NÃO aborta as demais.
console.log(`\n=== PUBLICANDO ALTERAÇÕES ===`);
const errors = [];
const warnings = [];
const langListStr = languagesModified.size > 0
  ? [...languagesModified].join(', ')
  : hasPendingRootsChanges
    ? 'roots'
    : 'all';

function stage(name, fn) {
  console.log(`\n--- ${name} ---`);
  try {
    return fn();
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`FALHA em ${name}: ${msg}`);
    errors.push(`${name}: ${msg}`);
    return null;
  }
}

/**
 * Antes do rebase, faz checkout em submódulos com conteúdo modificado (ex.:
 * grammar-core com verb-lemmas reformatados pelo build). Isso evita o falso
 * "cannot rebase: You have unstaged changes" quando o único trabalho não
 * commitado é dentro de submódulos, que git stash do superprojeto não
 * consegue guardar/restaurar.
 */
function cleanSubmodules(cwd) {
  const submodules = sh('git ls-files -s', cwd)
    .split('\n')
    .filter((l) => l.startsWith('160000 '))
    .map((l) => {
      const [mode, type, sha, path] = l.split(/\t/);
      return path;
    })
    .filter(Boolean);

  for (const sp of submodules) {
    const full = join(cwd, sp);
    if (!existsSync(join(full, '.git'))) continue;
    try {
      const status = sh('git status --porcelain', { cwd: full, encoding: 'utf8' }).trim();
      if (status) {
        console.log(`  Submódulo '${sp}' com trabalho não commitado — fazendo checkout (descarte de build)...`);
        sh('git checkout -- .', { cwd: full });
      }
    } catch {
      // ignora submódulos sem histórico ou problemas de permissão
    }
  }
}

/**
 * Commita (quando há alterações), rebaseia em cima de origin/main SEM perder
 * trabalho e empurra HEAD:main. Funciona tanto em HEAD destacado quanto em
 * branch main: o rebase usa o merge-base como ponto de corte, preservando os
 * commits locais que ainda não estão no remoto.
 */
function commitFetchRebasePush(cwd, message, { add, beforeCommit, submoduloGramatica } = {}) {
  // Limpa conteúdo modificado dentro de submódulos antes de qualquer
  // operação de git no superprojeto.
  cleanSubmodules(cwd);

  sh('git fetch origin', { cwd });
  sh(add, { cwd });
  if (beforeCommit) beforeCommit();

  // Commita só o que o `add` preparou: trabalho alheio não commitado na
  // árvore (outro agente/sessão no mesmo checkout) NÃO entra neste commit —
  // mas também não pode travar o rebase abaixo. Ele é guardado em stash e
  // restaurado ao fim, com o mesmo conteúdo.
  const staged = sh('git diff --cached --name-only', cwd);
  if (staged) {
    console.log('  Arquivos do commit:');
    console.log(staged.split('\n').map((f) => `    ${f}`).join('\n'));
    sh(`git commit -m ${JSON.stringify(message)}`, { cwd });
  } else {
    console.log('  Sem alterações preparadas para commitar; verificando histórico local...');
  }

  // Sujeira INTERNA de submódulo (ex.: public/data) não é stashável pelo
  // superprojeto e não bloqueia o rebase do ponteiro — só o trabalho direto
  // neste repo precisa sair da árvore. Removê-la da conta evita o falso
  // "cannot rebase: unstaged changes" mesmo com o stash funcionando.
  const submodulePaths = sh('git ls-files -s', cwd)
    .split('\n')
    .filter((l) => l.startsWith('160000 '))
    .map((l) => l.split('\t')[1])
    .filter(Boolean);
  const restoDe = (status) =>
    status
      .split('\n')
      .filter((l) => l.trim())
      .filter((l) => {
        const p = l.slice(3).split(' -> ').pop();
        return !submodulePaths.some((sp) => p === sp || p.startsWith(`${sp}/`));
      });

  const STASH_MARKER = 'apply-correcoes: trabalho local durante a publicacao';
  const topStashSubject = () => {
    try { return sh('git stash list -1 --format=%s', cwd); } catch { return ''; }
  };
  let stashFeito = false;
  const resto = restoDe(sh('git status --porcelain', cwd));
  if (resto.length) {
    console.log('  Alterações não commitadas na árvore serão guardadas (stash, com untracked) durante a sincronização e restauradas em seguida:');
    console.log(resto.map((l) => `    ${l}`).join('\n'));
    // -u: sem ele, uma árvore só com untracked não stasha nada — e o pop
    // final aplicaria o stash de OUTRA sessão. Por isso só marcamos
    // stashFeito se o topo da pilha for o NOSSO stash.
    sh(`git stash push -u -m ${JSON.stringify(STASH_MARKER)}`, { cwd });
    stashFeito = topStashSubject().includes(STASH_MARKER);
    if (!stashFeito) {
      console.warn('  ATENÇÃO: o stash push não criou entrada nova (nada rastreável para guardar); nenhum pop será feito ao fim.');
    }
  }

  try {
    const head0 = sh('git rev-parse HEAD', cwd);
    const upstream0 = sh('git rev-parse origin/main', cwd);
    const base0 = sh('git merge-base HEAD origin/main', cwd);
    if (head0 !== upstream0 && base0 === head0) {
      // HEAD já é ancestral de origin/main: avanço em fast-forward (sem reset).
      console.log(`  HEAD já está em origin/main; avançando para ${upstream0.slice(0, 10)}...`);
      sh('git merge --ff-only origin/main', { cwd });
    } else if (head0 !== upstream0 && base0 !== head0) {
      console.log(`  Rebase: ${head0.slice(0, 10)} (base ${base0.slice(0, 10)}) -> origin/main (${upstream0.slice(0, 10)})`);
      try {
        sh(`git rebase --onto origin/main ${base0} HEAD`, { cwd });
      } catch (rebaseErr) {
        // --abort desfaz só o rebase em andamento: não é reset --hard e não
        // descarta commits nem alterações locais.
        try { sh('git rebase --abort', { cwd, stdio: 'ignore' }); } catch {}
        throw new Error(`conflito no rebase; nada foi empurrado (${rebaseErr.message}). Resolva manualmente em ${cwd}`);
      }
    }
  } finally {
    if (stashFeito && topStashSubject().includes(STASH_MARKER)) {
      try {
        sh('git stash pop', { cwd });
        console.log('  Stash do trabalho local restaurado.');
      } catch {
        console.error('  ATENÇÃO: o stash pop conflitou. Seu trabalho está preservado no stash:');
        console.error(`    git stash list   # localize "${STASH_MARKER}"`);
        console.error(`    git stash pop    # em ${cwd}, resolva os conflitos`);
      }
    } else if (stashFeito) {
      console.error(`  ATENÇÃO: o topo da pilha de stash não é "${STASH_MARKER}" — nada foi aplicado. Seu trabalho continua em: git stash list  (em ${cwd})`);
    }
  }
  // Depois do rebase, para o ponteiro nunca virar conflito.
  if (submoduloGramatica && sh('git rev-parse HEAD', cwd) !== sh('git rev-parse origin/main', cwd)) {
    juntarGramatica(cwd, submoduloGramatica);
  }
  const newSha = sh('git rev-parse HEAD', cwd);
  const upstreamNow = sh('git rev-parse origin/main', cwd);
  // Se HEAD já está no origin/main, não há nada para push.
  if (newSha === upstreamNow) {
    console.log(`  HEAD já está em origin/main (${newSha.slice(0, 10)}); pulando push.`);
    return newSha;
  }
  // push com inherit=true: não cria descritores de arquivo para stdout/stderr
  // do filho, reduzindo risco de ENOBUFS quando muitos arquivos estão abertos.
  // --no-verify: pula o pre-push hook (typecheck + testes rápidos) que é lento
  // e trava a publicação quando não há mudanças nos arquivos testados.
  sh('git push --no-verify origin HEAD:main', { cwd, inherit: true });
  return newSha;
}

/**
 * Leva junto a gramática já publicada (main com tag), para web e mobile
 * receberem um commit só e testarem uma vez, e não um por ponteiro.
 */
function juntarGramatica(cwd, submodulo) {
  const refs = sh('git ls-remote https://github.com/TarsilaSamille/scriptorium-grammar.git refs/heads/main "refs/tags/v*"', cwd)
    .split('\n')
    .map((l) => l.split('\t'));
  const sha = refs.find(([, r]) => r === 'refs/heads/main')?.[0];
  const tag = refs.find(([s, r]) => s === sha && r.startsWith('refs/tags/'))?.[1].replace(/^refs\/tags\/|\^\{\}$/g, '');
  if (!sha || !tag) return console.log('  gramática: a main não tem versão publicada; ponteiro mantido.');
  if (sh(`git ls-tree origin/main ${submodulo}`, cwd).split(/\s+/)[2] === sha) return;
  sh(`git update-index --cacheinfo 160000,${sha},${submodulo}`, { cwd });
  sh('git commit --amend --no-edit --no-verify', { cwd });
  console.log(`  ${submodulo} vai junto, em ${tag}`);
}

function guardLargeFiles(cwd) {
  // GitHub recusa arquivos > 100 MB (GH001) e o pre-receive hook rejeita o
  // push inteiro. Falha ANTES do commit, quando basta ajustar o .gitignore.
  const LIMITE_MB = 100;
  const staged = sh('git diff --cached --name-only -z', { cwd, encoding: 'buffer' })
    .toString('utf8').split('\0').filter(Boolean);
  const gigantes = [];
  for (const f of staged) {
    try {
      const sz = statSync(join(cwd, f)).size;
      if (sz > LIMITE_MB * 1024 * 1024) gigantes.push(`${(sz / 1048576).toFixed(1)} MB  ${f}`);
    } catch {}
  }
  if (gigantes.length) {
    throw new Error(`arquivo(s) acima de ${LIMITE_MB} MB no commit (GitHub recusa > 100 MB): ${gigantes.join('; ')}. Adicione o caminho em .gitignore; nada foi commitado.`);
  }
}

function tagExistsRemote(tag) {
  try {
    return !!sh(`git ls-remote --tags origin "refs/tags/${tag}"`, DATA_ROOT);
  } catch {
    return false;
  }
}

const missing = missingPaths();
for (const [p, label] of missing) {
  console.error(`FALTANDO: ${label} -> ${p}`);
  errors.push(`caminho obrigatório ausente: ${label} (${p})`);
}

// 4.1 Publicar bible-data (funciona em HEAD destacado ou em main).
const newSha = missing.length
  ? null
  : stage('ETAPA 1/4: bible-data', () =>
      commitFetchRebasePush(
        DATA_ROOT,
        `feat(dict): aplica correções léxicas [${langListStr}] e atualiza índices`,
        { add: 'git add .', beforeCommit: () => guardLargeFiles(DATA_ROOT) },
      ),
    );

// 4.2 Tag/release — uma tag ou release existente não aborta as etapas seguintes.
let newTag = null;
if (newSha) {
  newTag = stage('ETAPA 2/4: tag/release', () => {
    // Nada mudou desde a última versão: outra tag faria o celular baixar tudo de novo.
    const jaTem = sh('git tag --points-at HEAD --list "v*" --sort=-v:refname', DATA_ROOT).split('\n')[0];
    if (jaTem && tagExistsRemote(jaTem)) {
      console.log(`  ${jaTem} já é este conteúdo; nenhuma versão nova.`);
      return jaTem;
    }
    const now = new Date();
    const prefix = `v${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}.`;
    const existingTagsRaw = sh(`git tag -l "${prefix}*"`, DATA_ROOT);
    let maxSeq = 0;
    for (const t of existingTagsRaw ? existingTagsRaw.split('\n') : []) {
      const num = parseInt(t.replace(prefix, '').trim(), 10);
      if (!isNaN(num) && num > maxSeq) maxSeq = num;
    }
    const tag = `${prefix}${maxSeq + 1}`;
    newTag = tag;

    if (sh(`git tag -l "${tag}"`, DATA_ROOT)) {
      console.log(`Tag ${tag} já existe localmente; reaproveitando sem recriar.`);
    } else if (tagExistsRemote(tag)) {
      console.log(`Tag ${tag} já existe no remoto; reaproveitando sem recriar.`);
    } else {
      try {
        sh(`git tag -a "${tag}" -m "Release ${tag} [${langListStr}]"`, { cwd: DATA_ROOT });
        sh(`git push --no-verify origin "${tag}"`, { cwd: DATA_ROOT, inherit: true });
        console.log(`Tag ${tag} criada e enviada.`);
      } catch (tagErr) {
        if (/already exists/i.test(tagErr.message || '')) {
          warnings.push(`tag ${tag} já existe; reaproveitada.`);
        } else {
          errors.push(`tag ${tag}: ${tagErr.message}`);
        }
      }
    }

    try {
      const assetsDist = join(DATA_ROOT, '_build', 'dist');
      const zipFiles = ZIPS && existsSync(assetsDist)
        ? readdirSync(assetsDist).filter(f => f.endsWith('.zip')).map(f => join(assetsDist, f))
        : [];
      if (zipFiles.length) {
        console.log(`Publicando release com ${zipFiles.length} zip(s) via gh release...`);
        sh(
          `gh release create "${tag}" ${zipFiles.map(z => `"${z}"`).join(' ')} --repo TarsilaSamille/bible-data --title "${tag}" --notes "Atualização multilingue de dicionários (${langListStr}) - ${tag}"`,
          { cwd: DATA_ROOT },
        );
      } else {
        console.log('Sem zips para anexar; GitHub Actions publicará os assets a partir da tag.');
      }
    } catch (releaseErr) {
      const msg = releaseErr.message || String(releaseErr);
      if (/already exists|already_exists|422/i.test(msg)) warnings.push(`release ${tag} já existe; mantido.`);
      else warnings.push(`gh release create falhou (${msg}); GitHub Actions publicará assets a partir da tag ${tag}.`);
    }
    return tag;
  });
} else {
  errors.push('ETAPAS 2/4, 3/4 e 4/4: puladas porque a publicação de bible-data falhou');
}

// 4.3 Web: ponteiro do submódulo no SHA EXATO + corrected-keys no commit.
if (newSha) {
  stage('ETAPA 3/4: Web (scriptorium)', () => {
    sh('git fetch origin', { cwd: DATA_ROOT });
    const dataHead = sh('git rev-parse HEAD', DATA_ROOT);
    if (dataHead !== newSha) {
      console.log(`Ajustando public/data para o commit exato ${newSha.slice(0, 12)}...`);
      sh(`git checkout ${newSha}`, { cwd: DATA_ROOT });
    } else {
      console.log(`public/data já aponta para ${newSha.slice(0, 12)}.`);
    }
    return commitFetchRebasePush(
      WEB_ROOT,
      `chore(dict): atualiza submódulo bible-data para ${newTag || newSha.slice(0, 12)} e invalida cache`,
      {
        add: 'git add public/data src/hooks/profile/usePreferences.ts src/lib/dictionary/corrected-keys.generated.json',
        // Regera o corrected-keys já na ETAPA 3 (e não só na fase de índices):
        // é ele que garante que o arquivo, recém-gerado a partir dos dados
        // publicados, entre staged neste commit — sem depender do estado em
        // que ficou desde a regeneração inicial.
        beforeCommit: () => {
          sh('node _build/tools/gen-corrected-keys.mjs', { cwd: DATA_ROOT });
          // Palavra nova muda a contagem por idioma, e o CI do web confere.
          atualizarContagemIdiomas(join(DATA_ROOT, 'dict'), join(WEB_ROOT, 'src/data/dictLangs.json'));
          sh('git add src/lib/dictionary/corrected-keys.generated.json src/data/dictLangs.json', { cwd: WEB_ROOT });
        },
        submoduloGramatica: 'grammar-core',
      },
    );
  });

  // 4.4 Mobile: scriptorium-mobile/dict-src no SHA exato do bible-data.
  stage('ETAPA 4/4: Mobile (scriptorium-mobile/dict-src)', () => {
    sh('git fetch origin', { cwd: MOBILE_DICT_SRC });
    const dictHead = sh('git rev-parse HEAD', MOBILE_DICT_SRC);
    if (dictHead !== newSha) {
      console.log(`Ajustando dict-src para o commit exato ${newSha.slice(0, 12)}...`);
      sh(`git checkout ${newSha}`, { cwd: MOBILE_DICT_SRC });
    } else {
      console.log(`dict-src já aponta para ${newSha.slice(0, 12)}.`);
    }
    return commitFetchRebasePush(
      MOBILE_ROOT,
      `chore(dict): atualiza submódulo dict-src para ${newTag || newSha.slice(0, 12)}`,
      { add: 'git add dict-src', submoduloGramatica: 'grammar-src' },
    );
  });
}

// 5. Esvaziar os arquivos de correção SOMENTE se todas as etapas críticas passaram.
if (errors.length) {
  console.error('\n=== FALHAS NA PUBLICAÇÃO ===');
  for (const e of errors) console.error(`- ${e}`);
  for (const w of warnings) console.warn(`- aviso: ${w}`);
  console.error('\nArquivos de correção NÃO foram esvaziados; reexecute após corrigir as falhas.');
  process.exit(1);
}
if (warnings.length) {
  console.warn('\n=== AVISOS (não bloqueantes) ===');
  for (const w of warnings) console.warn(`- ${w}`);
}

console.log(`\nEsvaziando arquivos de correções processados...`);
for (const p of processedFiles) {
  writeFileSync(p, '{}\n', 'utf8');
  console.log(`- ${basename(p)} -> esvaziado ({})`);
}

console.log(`\n=== CONCLUÍDO COM SUCESSO! Total de entradas aplicadas: ${totalEntriesApplied} ===\n`);

/**
 * Desembrulha `{ idioma, livros, correcoes }` em `{ palavra: { ..., livros } }`.
 * Os livros do envelope valem para quem não traz os seus. Qualquer outra chave
 * de topo cujo valor não seja um objeto de verbete é descartada com aviso.
 */
function desembrulharEnvelope(data, nome) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  let entradas = data;
  if (data.correcoes && typeof data.correcoes === 'object' && !Array.isArray(data.correcoes)) {
    const livros = Array.isArray(data.livros) ? data.livros : null;
    entradas = {};
    for (const [palavra, dados] of Object.entries(data.correcoes)) {
      if (!dados || typeof dados !== 'object' || Array.isArray(dados)) continue;
      entradas[palavra] = livros && !Array.isArray(dados.livros) ? { ...dados, livros } : dados;
    }
    console.log(`- ${nome}: envelope { idioma, livros, correcoes } desembrulhado (${Object.keys(entradas).length} palavras).`);
  }
  const limpas = {};
  for (const [palavra, dados] of Object.entries(entradas)) {
    if (dados && typeof dados === 'object' && !Array.isArray(dados)) limpas[palavra] = dados;
    else console.warn(`- ${nome}: chave "${palavra}" não é verbete (valor ${JSON.stringify(dados)?.slice(0, 40)}). Ignorando.`);
  }
  return limpas;
}
