import test from 'node:test';
import assert from 'node:assert/strict';
import { higienizarLivro, transliterarGrego } from './higiene.mjs';

test('tira chave sem letra, pontuação colada e outro alfabeto', () => {
  const d = { 12: { pt: 'x' }, '-': { pt: 'x' }, 'disse-': { pt: 'velha' }, disse: { pt: 'disse' }, 'раз:': { pt: 'vez' }, ὡς: { pt: 'como' } };
  higienizarLivro('it', d);
  assert.deepEqual(Object.keys(d).sort(), ['disse', 'раз']);
  assert.equal(d.disse.pt, 'disse');
  assert.equal(d['раз'].pt, 'vez');
});

test('apóstrofo e oclusiva glotal são parte da palavra', () => {
  const d = { 'dell’': { pt: 'do', translit: 'dell' }, "sa'": { pt: 'para', translit: 'sa' }, saꞌ: { pt: 'para', translit: 'sa' } };
  higienizarLivro('it', d);
  assert.deepEqual(Object.keys(d), ['dell’', "sa'", 'saꞌ']);
});

test('parêntese da própria chave e apóstrofo grego ficam', () => {
  const ja = { '土（アダマ）': { pt: 'terra' } };
  higienizarLivro('ja', ja);
  assert.deepEqual(Object.keys(ja), ['土（アダマ）']);
  const grc = { 'κατ᾽': { pt: 'segundo' }, 'οὔ⸃': { pt: 'do qual' }, οὔ: { pt: 'não' } };
  higienizarLivro('grc', grc);
  assert.deepEqual(Object.keys(grc), ['κατ᾽', 'οὔ⸃', 'οὔ']);
});

test('nome próprio só quando a classe diz; metatexto e repetição saem', () => {
  const d = {
    llegó: { pos: 'VERB', proper: true, pt: 'chegou', translit: 'llegó' },
    noé: { pos: 'PROPN', proper: true, pt: '(nome próprio) Noé', en: 'Noah (proper noun)', es: 'Noé; Noé' },
  };
  higienizarLivro('es', d);
  assert.equal('proper' in d['llegó'], false);
  assert.deepEqual(d['noé'], { pos: 'PROPN', proper: true, pt: 'Noé', en: 'Noah', es: 'Noé', translit: 'noé' });
});

test('duas passadas dão o mesmo resultado', () => {
  const d = { 'kuatku-': { en: 'kuatku (kuat): strong', pos: 'ADJ' } };
  higienizarLivro('id', d);
  assert.deepEqual(d, { kuatku: { en: 'strong', pos: 'ADJ', translit: 'kuatku' } });
  assert.equal(Object.values(higienizarLivro('id', d)).some(Boolean), false);
});

test('transliteração do grego', () => {
  for (const [g, t] of [['ἐποίησεν', 'epoiēsen'], ['στερεώματος', 'stereōmatos'], ['ὁδός', 'hodos'], ['ῥῆμα', 'rhēma'], ['ἄγγελος', 'angelos'], ['οὐρανός', 'ouranos'], ['εὑρίσκω', 'heuriskō']])
    assert.equal(transliterarGrego(g), t);
});

test('russo sem chave em letra latina; grego sem palavra de outra língua nem número de versículo', () => {
  const ru = { 'krovʹ': { pt: 'sangue' }, кровь: { pt: 'sangue' } };
  higienizarLivro('ru', ru);
  assert.deepEqual(Object.keys(ru), ['кровь']);
  const grc = { confiesan: { pt: 'confessam' }, '12a': { pt: 'versículo' }, '⸀καὶ': { pt: 'e' } };
  higienizarLivro('grc', grc);
  assert.deepEqual(Object.keys(grc), ['⸀καὶ']);
});
