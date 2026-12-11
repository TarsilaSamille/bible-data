/**
 * Execução de comandos externos com stdout/stderr em ARQUIVO — nunca em pipe.
 *
 * Por que não `execSync`/`spawnSync` com pipe para o filho:
 *
 * - O pipe do filho tem um buffer de kernel fixo e o pai precisa drená-lo
 *   concorrentemente. Quando o processo já tem muita coisa aberta/rodando
 *   (dezenas de JSONs grandes, 110 ZIPs, `git add`/`commit`/`push`/`rebase`
 *   encadeados), a alocação do pipe pode falhar com ENOBUFS — e o erro que
 *   chega ao chamador é só `spawnSync /bin/sh ENOBUFS`, sem dizer QUAL
 *   comando falhou nem mostrar a saída que o git/gh produziu.
 * - Com descritor de arquivo regular não existe buffer de pipe nem `maxBuffer`:
 *   a saída vai direto para o disco e é lida de volta só no fim (os comandos
 *   do publish são rápidos; os lentos usam `inherit: true` e aparecem na tela).
 * - A mensagem de erro inclui o comando E as últimas linhas da saída, então
 *   uma falha de push/rebase é diagnóstica em vez de um código de erro solto.
 *
 * Uso:
 *   sh('git status --porcelain', '/caminho/repo')        -> stdout trimado
 *   sh('node build.mjs', '/caminho', { inherit: true })  -> na tela, retorna ''
 *
 * O limite de arquivos abertos é por PROCESSO e não dá para aumentá-lo a
 * partir de um filho (`ulimit -n N` num `sh` temporário só muda o limite daquele
 * sh). O chamado correto é subir o limite no shell que inicia o Node
 * (`ulimit -n 65536 && node ...`, como faz a task `apply-correcoes` do mise).
 * Aqui só se detecta e avisa quando o limite herdado é baixo.
 */

import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOG_DIR = mkdtempSync(join(tmpdir(), 'apply-correcoes-'));
process.on('exit', () => rmSync(LOG_DIR, { recursive: true, force: true }));

/** Erros que costumam ser transitórios de alocação de recurso do SO. */
const TRANSIENT = new Set(['ENOBUFS', 'EMFILE', 'ENFILE', 'EAGAIN', 'EINTR']);

const MAX_LINHAS_LOG = 40;

function tail(output) {
  const linhas = output.trim().split('\n');
  return linhas.slice(-MAX_LINHAS_LOG).join('\n');
}

function falhar(command, res, output) {
  const motivo = res.signal ? `signal ${res.signal}` : `exit ${res.status}`;
  const detalhe = output.trim() ? `\n--- última saída ---\n${tail(output)}` : '';
  throw new Error(`comando falhou (${motivo}): ${command}${detalhe}`);
}

/**
 * Executa `command` em `/bin/sh -c` com `cwd`.
 *
 * @param {string} command
 * @param {string} [cwd] diretório de trabalho (herdado se omitido)
 * @param {{ inherit?: boolean, retries?: number }} [options]
 *   inherit: mostra a saída na tela (builds/zips longos) em vez de capturar.
 *   retries: tentativas novatas em ENOBUFS/EMFILE/ENFILE/EAGAIN/EINTR (padrão 2).
 * @returns {string} stdout trimado (vazio com inherit)
 */
export function sh(command, cwd, { inherit = false, retries = 2 } = {}) {
  let lastError = null;

  for (let tentativa = 0; tentativa <= retries; tentativa++) {
    if (inherit) {
      const res = spawnSync('/bin/sh', ['-c', command], {
        cwd,
        env: process.env,
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      if (res.error) {
        lastError = res.error;
        if (TRANSIENT.has(res.error.code) && tentativa < retries) continue;
        throw new Error(`falha ao executar \`${command}\`: ${res.error.code || res.error.message}`);
      }
      if (res.status !== 0 || res.signal) falhar(command, res, '');
      return '';
    }

    // Dois descritores distintos (um para stdout, um para stderr) apontando para
    // o MESMO arquivo: a ordem entre eles fica preservada e não há pipe.
    const logPath = join(LOG_DIR, `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
    const out = openSync(logPath, 'w');
    const err = openSync(logPath, 'a');
    const res = spawnSync('/bin/sh', ['-c', command], {
      cwd,
      env: process.env,
      stdio: ['ignore', out, err],
    });
    closeSync(out);
    closeSync(err);

    const output = readFileSync(logPath, 'utf8');
    rmSync(logPath, { force: true });

    if (res.error) {
      lastError = res.error;
      if (TRANSIENT.has(res.error.code) && tentativa < retries) continue;
      throw new Error(`falha ao executar \`${command}\`: ${res.error.code || res.error.message}`);
    }
    if (res.status !== 0 || res.signal) falhar(command, res, output);
    return output.trim();
  }

  throw lastError ?? new Error(`falha ao executar \`${command}\``);
}

/** Limite de arquivos abertos do processo (ulimit -n), ou 0 se não der para ler. */
export function fdLimit() {
  const n = Number.parseInt(sh('ulimit -n', process.cwd(), { retries: 0 }), 10);
  return Number.isFinite(n) ? n : 0;
}