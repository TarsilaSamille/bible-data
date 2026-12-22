import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pacoteBollsMobile } from '../empacotar.mjs';

// O Android recusa o pacote que não tiver `<id>/<cap>.json` ("Pacote inválido").
test('o pacote sai no formato do Android, com o índice de busca', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pacote-'));
  try {
    const { livros, capitulos, indice } = pacoteBollsMobile('NVT', dir);
    assert.ok(livros === 66 && capitulos === 1189 && indice, JSON.stringify({ livros, capitulos, indice }));
    assert.ok(Array.isArray(JSON.parse(readFileSync(join(dir, '43', '3.json'), 'utf8'))));
    assert.equal(readFileSync(join(dir, 'search-index.bin')).subarray(0, 4).toString(), 'SIDX');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chinês fica sem índice: a varredura do app acha mais', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pacote-'));
  try {
    assert.equal(pacoteBollsMobile('CUV', dir).indice, false);
    assert.ok(!existsSync(join(dir, 'search-index.bin')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
