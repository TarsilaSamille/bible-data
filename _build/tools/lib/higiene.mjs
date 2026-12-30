/**
 * Limpeza dos defeitos que se repetem em massa nos dicionários.
 *
 * Nenhum deles precisa de alguém para decidir: chave que é só número, palavra
 * com a pontuação do texto colada, marca de nome próprio em verbo, "(proper
 * noun)" dentro da tradução. Eles voltavam a cada relatório porque o
 * apply-correcoes só mexia nas palavras da correção.
 */

const LATINAS = new Set(['pt', 'en', 'es', 'fr', 'it', 'de', 'la', 'id', 'bju', 'gn']);
const TEM_LETRA = /\p{L}/u;
// Ficam: apóstrofos (dell’, κατ᾽, saꞌ) e os sinais do aparato grego (⸀⸁⸂⸃), que
// marcam uma ocorrência com glosa própria.
const FICA = "\\p{L}\\p{N}\\p{M}'’ꞌ`᾽᾿⸀-⸃";
const BORDA = new RegExp(`^[^${FICA}]+|[^${FICA}]+$`, 'gu');

/** 土（アダマ） fecha um parêntese aberto dentro da própria chave. */
function semPontuacao(lang, chave) {
  if (/[（(].*[）)]$/.test(chave) && (lang === 'ja' || lang === 'zh')) return chave;
  let s = lang === 'grc' ? chave.replace(/-V\)?-$/i, '') : chave;
  if (lang === 'ru') s = s.replace(/`/g, '');
  return s.replace(/ \([^)]*\)$/, '').replace(BORDA, '');
}
const GREGO = /\p{Script=Greek}/u;
// O russo e o grego vinham com chaves transliteradas ("krovʹ"), em espanhol
// ("confiesan") ou com número de versículo ("12a"): o texto nunca as procura.
const FORA_DO_ALFABETO = { grc: /^[^\p{Script=Greek}]+$/u, ru: /\p{Script=Latin}/u };
const PROPRIO = /PROPN/;
const METATEXTO = /\s*\((?:proper noun|nome próprio|nombre propio)\)\s*/giu;

const GR = { α: 'a', β: 'b', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'ē', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'ph', χ: 'ch', ψ: 'ps', ω: 'ō' };

/** ἐποίησεν → epoiēsen; ῥῆμα → rhēma; γγ → ng; αυ/ευ/ου → au/eu/ou. */
export function transliterarGrego(palavra) {
  const nfd = palavra.toLowerCase().normalize('NFD');
  let aspero = false;
  const letras = [];
  for (const c of nfd) {
    if (c === '\u0314') aspero = letras.length <= 2 || aspero;
    else if (c === '\u0308' && letras.length) letras[letras.length - 1] += '\u0308';
    else if (GR[c]) letras.push(c);
  }
  let s = letras
    .map((c, i) => {
      const prox = letras[i + 1]?.[0];
      if (c === 'γ' && prox && 'γκξχ'.includes(prox)) return 'n';
      if (c === 'υ' && i > 0 && 'αεοη'.includes(letras[i - 1][0])) return 'u';
      return GR[c[0]] ?? '';
    })
    .join('');
  if (aspero) s = letras[0] === 'ρ' ? `rh${s.slice(1)}` : `h${s}`;
  return s;
}

function limparGlosa(lang, texto) {
  let s = texto.replace(METATEXTO, ' ').replace(/\s+\/\s+/g, '; ').replace(/\s+/g, ' ').trim();
  // "kuatku (kuat): strong": a palavra e a raiz não fazem parte da tradução.
  if (lang === 'id') s = s.replace(/^[\p{L}-]+ \([\p{L}-]+\): (?=\S)/u, '');
  const partes = s.split(';').map((p) => p.trim());
  return partes.filter((p, i) => p && partes.indexOf(p) === i).join('; ');
}

/** Limpa `dados` (um livro) no lugar e devolve quantas mudanças de cada tipo fez. */
export function higienizarLivro(lang, dados) {
  const n = { semLetra: 0, pontuacao: 0, outroAlfabeto: 0, proprio: 0, metatexto: 0, translit: 0 };
  let minusculas;
  for (const chave of Object.keys(dados)) {
    const e = dados[chave];
    if (!e || typeof e !== 'object') continue;
    if (!TEM_LETRA.test(chave)) {
      delete dados[chave];
      n.semLetra++;
      continue;
    }
    if ((lang !== 'grc' && GREGO.test(chave)) || FORA_DO_ALFABETO[lang]?.test(chave)) {
      delete dados[chave];
      n.outroAlfabeto++;
      continue;
    }
    const limpa = semPontuacao(lang, chave);
    if (limpa !== chave && limpa && /\p{L}/u.test(limpa)) {
      minusculas ??= new Set(Object.keys(dados).map((k) => k.toLowerCase()));
      // Sem a forma limpa, o verbete é o único que temos: muda de chave.
      if (!(limpa in dados) && !minusculas.has(limpa.toLowerCase())) {
        dados[limpa] = e;
        minusculas.add(limpa.toLowerCase());
      }
      delete dados[chave];
      n.pontuacao++;
      if (dados[limpa] !== e) continue;
    }
    if (e.proper && e.pos && !PROPRIO.test(e.pos)) {
      delete e.proper;
      n.proprio++;
    }
    for (const campo of ['pt', 'en', 'es', 'id']) {
      if (typeof e[campo] !== 'string' || !e[campo]) continue;
      const nova = limparGlosa(lang, e[campo]);
      if (nova && nova !== e[campo]) {
        e[campo] = nova;
        n.metatexto++;
      }
    }
    if (!e.translit) {
      const t = LATINAS.has(lang) ? limpa : lang === 'grc' ? transliterarGrego(limpa) : '';
      if (t) {
        e.translit = t;
        n.translit++;
      }
    }
  }
  return n;
}

export const somar = (n) => Object.values(n).reduce((a, b) => a + b, 0);
