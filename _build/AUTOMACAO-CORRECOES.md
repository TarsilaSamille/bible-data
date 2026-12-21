# Rodar as correções do Drive todo dia

Fluxo pensado para uma tarefa agendada (rotina do Claude) ou para rodar à mão.
Nada aqui publica: a publicação continua sendo `mise run apply-correcoes`
depois do merge, feita por uma pessoa.

1. **Baixar** da pasta `_completas` do Drive os `correcao-bible-data-<lang>.json`
   novos ou alterados desde a última vez (comparar id + modifiedTime com a
   lista da rodada anterior). Quando houver mais de um arquivo do mesmo idioma,
   o mais novo vale (nos lotes de 19/12 o mais novo continha os anteriores).
2. **Conferir**:
   `node _build/tools/validar-correcoes.mjs <pasta> --split <saida> --out <saida>/validacao.json`
   - `<saida>/aprovadas/`: entradas sem alerta que bloqueia;
   - `<saida>/revisar/`: glosa com " / ", glosa no idioma errado, POS inválido.
3. **Aplicar sem publicar**:
   `node _build/tools/apply-correcoes.mjs <saida>/aprovadas --no-publish --report <saida>/resumo.json`
4. **Verificar**: `node _build/tools/verificar.mjs` tem que terminar em `ok`.
5. **Abrir um PR** com `dict/` e índices regenerados, e o resumo + a lista de
   `revisar` na descrição. Nada vai para a `main` sem merge.
6. Depois do merge: `mise run apply-correcoes` na máquina da Tarsila publica
   tag/release e atualiza os submódulos do Web e do Mobile.
