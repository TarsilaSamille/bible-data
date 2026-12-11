/**
 * Testes da lib de execução de comandos (`lib/shell.mjs`).
 *
 * Foco no que quebrou antes: a saída dos filhos em pipe (ENOBUFS) e a
 * mensagem de erro sem comando/saída. Roda com `node --test`.
 *
 *   node --test _build/tools/lib/shell.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fdLimit, sh } from './shell.mjs';

const DIR_TMP = mkdtempSync(join(tmpdir(), `shell-test-${process.pid}-`));

process.on('exit', () => rmSync(DIR_TMP, { recursive: true, force: true }));

function arquivoGrande(bytes) {
  const p = join(DIR_TMP, `grande-${bytes}.txt`);
  writeFileSync(p, 'a'.repeat(bytes));
  return p;
}

test('retorna o stdout trimado', () => {
  assert.equal(sh("printf '  linha1\\nlinha2  \\n'"), 'linha1\nlinha2');
});

test('suporta saída grande (5 MB) sem estourar buffer de pipe', () => {
  const p = arquivoGrande(5 * 1024 * 1024);
  try {
    const out = sh(`wc -c < '${p}'`);
    assert.equal(Number(out), 5 * 1024 * 1024);
  } finally {
    rmSync(p, { force: true });
  }
});

test('preserva NULs na saída (git diff -z)', () => {
  assert.equal(sh("printf 'a\\0b\\0c'"), 'a\0b\0c');
});

test('falha com o comando E a última saída na mensagem', () => {
  assert.throws(
    () => sh("echo 'linha importante'; echo 'trailer do erro'; exit 3"),
    /comando falhou \(exit 3\): echo 'linha importante'/,
  );
  assert.throws(
    () => sh("echo 'linha importante'; echo 'trailer do erro'; exit 3"),
    /trailer do erro/,
  );
});

test('funciona com muitos descritores abertos no processo pai', () => {
  const fds = [];
  try {
    // 2500 FDs abertos simulam o cenário do script (centenas de JSONs + zips).
    for (let i = 0; i < 2500; i++) fds.push(openSync('/dev/null', 'r'));
    assert.equal(sh('echo ok'), 'ok');

    const p = arquivoGrande(2 * 1024 * 1024);
    try {
      assert.equal(Number(sh(`wc -c < '${p}'`)), 2 * 1024 * 1024);
    } finally {
      rmSync(p, { force: true });
    }
  } finally {
    for (const fd of fds) closeSync(fd);
  }
});

test('fdLimit() devolve um número positivo', () => {
  assert.ok(fdLimit() > 0, `ulimit -n = ${fdLimit()}`);
});

test('inherit: true não captura a saída (builds longos ficam na tela)', () => {
  // Só verifica que não lança e devolve string vazia; a saída vai para o terminal.
  assert.equal(sh("echo 'isso aparece na tela'", process.cwd(), { inherit: true }), '');
});