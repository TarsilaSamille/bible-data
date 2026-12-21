#!/usr/bin/env node
/**
 * Confere um lote de correcao-bible-data-<lang>.json ANTES do apply-correcoes.
 *
 * Os arquivos vêm de uma auditoria feita por IA e podem trazer erro: glosa
 * em inglês no campo pt, sentidos de palavras diferentes colados com " / ",
 * classe gramatical (POS) inválida ou trocada. Nada aqui altera dados: o
 * script só lê os JSONs de correção e o dicionário atual e lista o que
 * merece revisão humana.
 *
 * Uso:
 *   node _build/tools/validar-correcoes.mjs <arquivo.json|pasta> [...] [--out relatorio.json] [--strict]
 *
 * Saída: resumo por arquivo + exemplos. Com --out grava todos os alertas.
 * Com --strict sai com código 1 se houver alerta de nível "erro" (JSON
 * inválido, campo obrigatório vazio, POS fora do conjunto UD).
 *
 * --split <pasta>: separa cada arquivo em dois, com o mesmo nome:
 *   <pasta>/aprovadas/correcao-bible-data-<lang>.json  entradas sem alerta que bloqueia
 *   <pasta>/revisar/correcao-bible-data-<lang>.json    entradas com alerta que bloqueia
 * Bloqueiam: os de nível "erro", glosa com " / " (sentidos de palavras
 * diferentes colados) e glosa no idioma errado. Os demais (troca de POS,
 * pt igual a en, nome próprio sem maiúscula) só informam: a troca de POS,
 * na amostra conferida em 21/12/2026, era quase sempre correção de erro antigo.
 * A pasta "aprovadas" é a que o apply-correcoes pode consumir direto.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = join(__dirname, '..', '..');

const UPOS = new Set([
  'ADJ', 'ADP', 'ADV', 'AUX', 'CCONJ', 'DET', 'INTJ', 'NOUN', 'NUM', 'PART',
  'PRON', 'PROPN', 'PUNCT', 'SCONJ', 'SYM', 'VERB', 'X',
]);
const CAMPOS = ['root', 'translit', 'en', 'pt', 'es', 'id', 'pos'];
const LANG_OF = (name) => (name.match(/correcao-bible-data-([a-z]+)\.json$/i) || [])[1]?.toLowerCase();
const ALIAS = { el: 'grc', he: 'heb', hebrew: 'heb', greek: 'grc' };

// Palavras-função do inglês que não deveriam aparecer numa glosa em pt/es.
// Limites de palavra com \p{L}: \b do JS é ASCII e casaria "her" em "herói".
const palavras = (lista) => new RegExp(`(?<!\\p{L})(?:${lista.join('|')})(?!\\p{L})`, 'iu');
const EN_FUNC = palavras(['the', 'and', 'you', 'your', 'she', 'they', 'them', 'his', 'her', 'with', 'which', 'who', 'shall', 'will', 'been', 'from', 'unto', 'thee', 'thou', 'thy']);
// Em es, "he/has/ha" são o auxiliar haber: não entram na lista do espanhol.
const EN_FUNC_ES = EN_FUNC;
const EN_FUNC_PT = palavras(['the', 'and', 'you', 'your', 'he', 'she', 'they', 'them', 'his', 'her', 'with', 'which', 'who', 'shall', 'will', 'has', 'have', 'been', 'from', 'unto', 'thee', 'thou', 'thy']);
// … e do português que não deveriam aparecer em en.
const PT_FUNC = palavras(['você', 'vós', 'não', 'está', 'então', 'também', 'são', 'seu', 'sua', 'dele', 'dela', 'para o', 'para a', 'com o', 'com a']);

function carregarDict(lang) {
  const dir = join(DATA_ROOT, 'dict', lang);
  const idx = new Map();
  if (!existsSync(dir)) return idx;
  for (const f of readdirSync(dir).filter((f) => /^\d+\.json$/.test(f))) {
    try {
      const d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      for (const [k, v] of Object.entries(d)) {
        const nk = k.normalize('NFC');
        if (!idx.has(nk)) idx.set(nk, v);
      }
    } catch {}
  }
  return idx;
}

function validarArquivo(path) {
  const nome = basename(path);
  const raw = readFileSync(path, 'utf8').trim();
  const out = { arquivo: nome, lang: null, entradas: 0, alertas: [], contagem: {} };
  const add = (nivel, tipo, chave, detalhe) => {
    out.alertas.push({ nivel, tipo, chave, detalhe });
    out.contagem[tipo] = (out.contagem[tipo] || 0) + 1;
  };
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch (e) {
    add('erro', 'json-invalido', null, e.message);
    return out;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    add('erro', 'formato', null, 'esperado objeto { forma: { root, translit, en, pt, es, id, pos } }');
    return out;
  }
  let lang = LANG_OF(nome);
  lang = ALIAS[lang] || lang;
  out.lang = lang;
  out.entradas = Object.keys(data).length;
  const dict = lang ? carregarDict(lang) : new Map();

  for (const [chave, e] of Object.entries(data)) {
    if (!e || typeof e !== 'object') { add('erro', 'entrada-nao-objeto', chave, typeof e); continue; }
    for (const c of CAMPOS) {
      if (e[c] === undefined || String(e[c]).trim() === '') add('erro', `campo-vazio:${c}`, chave, null);
    }
    const pos = String(e.pos || '');
    const tags = pos.split(/[+/]/).map((t) => t.trim()).filter(Boolean);
    const invalidas = tags.filter((t) => !UPOS.has(t));
    if (invalidas.length) add('erro', 'pos-invalido', chave, pos);

    // Sentidos de palavras diferentes colados (ex.: "cinge por favor / cru").
    for (const c of ['pt', 'en']) {
      if (/\s\/\s/.test(String(e[c] || ''))) add('revisar', `glosa-com-barra:${c}`, chave, e[c]);
    }
    // Glosa no idioma errado.
    if (EN_FUNC_PT.test(String(e.pt || ''))) add('revisar', 'pt-parece-ingles', chave, e.pt);
    if (EN_FUNC_ES.test(String(e.es || ''))) add('revisar', 'es-parece-ingles', chave, e.es);
    if (PT_FUNC.test(String(e.en || ''))) add('revisar', 'en-parece-portugues', chave, e.en);
    if (lang !== 'pt' && e.pt && e.en && e.pt.trim().toLowerCase() === e.en.trim().toLowerCase() && tags[0] !== 'PROPN' && e.pt.length > 3) {
      add('revisar', 'pt-igual-en', chave, e.pt);
    }
    // PROPN com glosa toda minúscula, ou glosa capitalizada sem PROPN.
    if (tags.length === 1 && tags[0] === 'PROPN' && e.en && !/\p{Lu}/u.test(String(e.en))) add('revisar', 'propn-sem-maiuscula', chave, e.en);

    // Comparação com o que já está no dicionário.
    const atual = dict.get(chave.normalize('NFC')) || dict.get(chave.normalize('NFC').toLowerCase());
    if (atual?.pos && pos) {
      // Só alerta quando nenhuma classe do POS novo existia no atual
      // (ADJ/PROPN -> PROPN/ADJ é só reordenação; NOUN -> VERB é troca real).
      const velhas = new Set(String(atual.pos).split(/[+/]/).map((t) => t.trim()));
      if (!tags.some((t) => velhas.has(t))) add('revisar', 'pos-mudou-de-classe', chave, `${atual.pos} -> ${pos}`);
    }
    // Glosa en/pt sem tradução: igual à própria forma (fora de nomes próprios).
    if (lang && !['en'].includes(lang) && e.en && e.en.trim() === chave.trim() && tags[0] !== 'PROPN') add('revisar', 'en-igual-a-forma', chave, e.en);
  }
  return out;
}

const BLOQUEIA = (a) =>
  a.nivel === 'erro' ||
  a.tipo.startsWith('glosa-com-barra') ||
  /-parece-/.test(a.tipo);

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outPath = outIdx > -1 ? args[outIdx + 1] : null;
const strict = args.includes('--strict');
const splitIdx = args.indexOf('--split');
const splitDir = splitIdx > -1 ? args[splitIdx + 1] : null;
const alvos = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--out' && args[i - 1] !== '--split');
const arquivos = [];
for (const a of alvos) {
  if (!existsSync(a)) { console.error(`não existe: ${a}`); continue; }
  if (statSync(a).isDirectory()) {
    for (const f of readdirSync(a)) if (/^correcao-bible-data.*\.json$/i.test(f)) arquivos.push(join(a, f));
  } else arquivos.push(a);
}
if (!arquivos.length) { console.error('Nenhum arquivo correcao-bible-data*.json informado.'); process.exit(2); }

const resultados = arquivos.sort().map(validarArquivo);
let erros = 0;
for (const r of resultados) {
  const n = r.alertas.length;
  const e = r.alertas.filter((a) => a.nivel === 'erro').length;
  erros += e;
  console.log(`\n${r.arquivo} [${r.lang ?? '?'}] ${r.entradas} entradas — ${e} erro(s), ${n - e} para revisar`);
  for (const [tipo, q] of Object.entries(r.contagem).sort((a, b) => b[1] - a[1])) {
    const ex = r.alertas.filter((a) => a.tipo === tipo).slice(0, 3).map((a) => `${a.chave}${a.detalhe ? ` (${a.detalhe})` : ''}`);
    console.log(`  ${String(q).padStart(6)}  ${tipo}  ex.: ${ex.join(' | ')}`);
  }
}
if (splitDir) {
  for (const sub of ['aprovadas', 'revisar']) mkdirSync(join(splitDir, sub), { recursive: true });
  for (const [i, r] of resultados.entries()) {
    let data;
    try { data = JSON.parse(readFileSync(arquivos[i], 'utf8')); } catch { continue; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    const bloqueadas = new Map();
    for (const a of r.alertas) {
      if (a.chave == null || !BLOQUEIA(a)) continue;
      if (!bloqueadas.has(a.chave)) bloqueadas.set(a.chave, []);
      bloqueadas.get(a.chave).push(a.tipo);
    }
    const ok = {}, rev = {};
    for (const [k, v] of Object.entries(data)) {
      if (bloqueadas.has(k)) rev[k] = { ...v, _alertas: bloqueadas.get(k) };
      else ok[k] = v;
    }
    writeFileSync(join(splitDir, 'aprovadas', r.arquivo), JSON.stringify(ok, null, 2) + '\n', 'utf8');
    writeFileSync(join(splitDir, 'revisar', r.arquivo), JSON.stringify(rev, null, 2) + '\n', 'utf8');
    console.log(`split ${r.arquivo}: ${Object.keys(ok).length} aprovadas, ${Object.keys(rev).length} para revisar`);
  }
}
if (outPath) {
  writeFileSync(outPath, JSON.stringify(resultados, null, 2) + '\n', 'utf8');
  console.log(`\nRelatório completo: ${outPath}`);
}
process.exit(strict && erros ? 1 : 0);
