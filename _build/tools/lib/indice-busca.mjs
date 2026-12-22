/**
 * Índice de busca que viaja DENTRO do pacote de cada tradução.
 *
 * Baixar a versão tem que bastar para a busca funcionar nela: o Android lê
 * `search-index.bin` da pasta do pacote (`SearchIndexBin.kt`) e responde sem
 * varrer os 1.189 capítulos. Antes só sete traduções tinham índice.
 *
 * Formato do `.bin` (o mesmo de `tools/search-index/build-bin.py` do mobile):
 *   "SIDX" 1 | u32 nLivros { u8 id, u16 n { u8 de, u8 até, i16 offset, i16 alt } }
 *   u32 nPartes { varint tam, utf8 parte, u8 tipo, refs | u32 n { varint, forma, refs } }
 *   refs = u32 n { u8 livro, u8 capítulo, u8 versículo }
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// As duas normalizações abaixo têm que bater, letra por letra, com
// `SearchIndex.normKey` (Android) e `build-search-index.mjs` (web).
const MARCAS = /[\u0300-\u036F\u1FD3\u1FDE\u0591-\u05C7\u064B-\u065F\u0670]/g;
const chave = (s) => s.normalize('NFD').replace(MARCAS, '').normalize('NFC').toLowerCase();
const limpar = (t) =>
  String(t || '')
    .replace(/<S>\d+<\/S>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Todos os versículos de uma tradução: `[livro, capítulo, versículo, texto]`. */
function* versiculos(dir) {
  for (let livro = 1; livro <= 66; livro++) {
    const d = join(dir, String(livro));
    if (!existsSync(d)) continue;
    const caps = readdirSync(d).filter((f) => /^\d+\.json$/.test(f)).map((f) => parseInt(f, 10)).sort((a, b) => a - b);
    for (const cap of caps) {
      const dados = JSON.parse(readFileSync(join(d, `${cap}.json`), 'utf8'));
      if (!Array.isArray(dados)) continue;
      for (const v of dados) {
        const texto = limpar(v.text);
        if (texto && Number.isInteger(v.verse)) yield [livro, cap, v.verse, texto];
      }
    }
  }
}

class Escritor {
  #b = Buffer.alloc(1 << 20);
  #n = 0;
  #cabe(k) {
    if (this.#n + k <= this.#b.length) return;
    const maior = Buffer.alloc(Math.max(this.#b.length * 2, this.#n + k));
    this.#b.copy(maior, 0, 0, this.#n);
    this.#b = maior;
  }
  u8(v) { this.#cabe(1); this.#n = this.#b.writeUInt8(v, this.#n); }
  u16(v) { this.#cabe(2); this.#n = this.#b.writeUInt16LE(v, this.#n); }
  i16(v) { this.#cabe(2); this.#n = this.#b.writeInt16LE(v, this.#n); }
  u32(v) { this.#cabe(4); this.#n = this.#b.writeUInt32LE(v, this.#n); }
  texto(s) {
    const t = Buffer.from(s, 'utf8');
    let k = t.length;
    while (k > 0x7f) { this.u8((k & 0x7f) | 0x80); k >>>= 7; }
    this.u8(k);
    this.#cabe(t.length);
    this.#n += t.copy(this.#b, this.#n);
  }
  refs(lista) {
    this.u32(lista.length);
    for (const [l, c, v] of lista) { this.u8(l); this.u8(c); this.u8(v); }
  }
  fim() { return this.#b.subarray(0, this.#n); }
}

function codificar(livros, partes) {
  const w = new Escritor();
  for (const c of 'SIDX') w.u8(c.charCodeAt(0));
  w.u8(1);
  const ids = Object.keys(livros).sort((a, b) => a - b);
  w.u32(ids.length);
  for (const id of ids) {
    w.u8(Number(id));
    w.u16(livros[id].length);
    for (const [, de, ate, offset, alt] of livros[id]) { w.u8(de); w.u8(ate); w.i16(offset); w.i16(alt); }
  }
  w.u32(partes.length);
  for (const [parte, formas] of partes) {
    w.texto(parte);
    if (Array.isArray(formas)) {
      w.u8(0);
      w.refs(formas);
    } else {
      const fs = Object.entries(formas);
      w.u8(1);
      w.u32(fs.length);
      for (const [forma, refs] of fs) { w.texto(forma); w.refs(refs); }
    }
  }
  return w.fim();
}

/**
 * O índice de uma tradução, ou `null` quando ele não serviria.
 *
 * Chinês e japonês não separam palavras: indexar por palavra acharia menos do
 * que a varredura do app, que já procura por sequência de ideogramas.
 */
export function indiceDeBusca(dirTexto, jsonDoWeb) {
  if (jsonDoWeb && existsSync(jsonDoWeb)) {
    const { books, idx } = JSON.parse(readFileSync(jsonDoWeb, 'utf8'));
    const partes = Object.entries(idx);
    if (!semEspacos(partes.map(([p]) => p))) return codificar(books, partes);
    return null;
  }
  const idx = new Map();
  const livros = {};
  for (const [livro, cap, verso, texto] of versiculos(dirTexto)) {
    if (cap > 255 || verso > 255) continue;
    const faixa = (livros[livro] ??= [['', cap, cap, 0, livro]])[0];
    faixa[2] = Math.max(faixa[2], cap);
    const vistas = new Set();
    for (const palavra of texto.match(/[\p{L}\p{M}]+/gu) ?? []) {
      const k = chave(palavra);
      if (!k || vistas.has(k)) continue;
      vistas.add(k);
      const refs = idx.get(k);
      if (refs) refs.push([livro, cap, verso]);
      else idx.set(k, [[livro, cap, verso]]);
    }
  }
  if (idx.size === 0 || semEspacos([...idx.keys()])) return null;
  return codificar(livros, [...idx]);
}

function semEspacos(palavras) {
  const n = palavras.filter((p) => /[\u3040-\u30FF\u3400-\u9FFF]/.test(p)).length;
  return n > palavras.length / 2;
}
