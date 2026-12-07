# Spec: Quadro 0.6 / 0.7 — confiança e produtividade

> Baseada em `docs/features/001-quadro-0.6/PRD.md` · Data: 2026-11-25 · Status: rascunho

## Overview
Três blocos sobre o Quadro 0.5.5. **0.6.0** (Fases 1–5): Node embutido com manifesto de integridade, E2E automatizado, build único no `test:int`, config pendente persistida, worktree por worker, aba "Mudanças" e limite de cota por time. **0.7.0** (Fases 6–9): índice FTS5 e log de eventos do projeto, paleta Ctrl+K, busca no painel e global, exportar em Markdown, modelos de time e linha do tempo.

## Decisões que fecham as dúvidas do PRD (§8)
| Dúvida | Decisão |
|---|---|
| Onde ficam as worktrees | Ao lado do repositório: `<raiz-do-repo>/../.quadro-worktrees/<nome-do-repo>/<n>-<slug>`. Mesmo disco do repo, fora da árvore do projeto e do vigia de arquivos. |
| Worktree sem `node_modules`/`.env` | O prompt do worker isolado avisa (texto fixo em inglês em `masterPrompt.ts`). Não copiamos arquivos ignorados. |
| Sandbox do Codex/agy na worktree | O `cwd` do agente passa a ser a worktree, então o `workspace-write` cobre a pasta. A Fase 3 tem um spike com o CLI real para confirmar que não há pedido de aprovação a cada escrita. Se houver, o worker isolado do Codex recebe `--add-dir`/`writable_roots` com a worktree (registrar no progress). |
| Limite por time x cota por conta | O limite é `{agent, windowId, threshold}`, com `agent` padrão = CLI do líder. Texto fixo na UI: "A cota é da conta: outros times do mesmo CLI consomem a mesma janela". Times cujo CLI não reporta cota (agy) mostram "Limite indisponível para Antigravity" e o controle fica desabilitado. |
| Formato dos erros de cota | Classificação em duas camadas (Fase 5): (1) sinal estruturado quando existe (Codex `codexErrorInfo`/`error.code` de limite de uso; Claude `rate_limit_event` com `used ≥ 1` na janela ativa nos últimos 60 s); (2) regex no texto do erro (`/usage limit|rate limit|limit reached|quota|too many requests|429/i`). O spike da Fase 5 captura uma amostra real de cada CLI em `tests/fixtures/<cli>/quota-*.jsonl` quando a conta permitir. Sem captura, ficam só as amostras sintéticas e isso vai para o Test-Plan. |
| Diff de agente não isolado | Snapshot no início do turno = `git stash create` (ou `HEAD` se a árvore estiver limpa) + a lista de `git ls-files --others --exclude-standard`. Diff = `git diff <snap>` + arquivos não rastreados que não estavam na lista. Aviso fixo na aba: "Pasta compartilhada: mostra tudo que mudou no projeto desde o início do turno, inclusive mudanças de outros agentes". |
| FTS sobre `json` | Tabelas FTS5 **contentless** (`content='', contentless_delete=1`), uma por fonte, com o mesmo `rowid` da tabela de origem. O trecho é montado em JS a partir do texto original (`snippet()` não funciona sem conteúdo). Os gatilhos extraem `json_extract(json,'$.text')`. O custo de escrita é medido no teste de carga da Fase 6. |
| Ctrl+K dentro do xterm | Com foco num terminal, o Ctrl+K fica com o shell. A paleta abre por **Ctrl+Shift+K** (que funciona em qualquer lugar) ou pelo botão na barra de título. |
| Versão do Node embutido | **24.13.0**, a mesma validada no sistema (`node:sqlite` + FTS5 conferidos em 2026-11-25). Fica numa constante em `tools/node-version.json`, e trocar de versão vira uma linha + um teste. |
| Releases | 0.6.0 = Fases 1–5 (blocos A+B). 0.7.0 = Fases 6–9 (bloco C). |
| Paralelismo do `test:int` (RF5) | O `globalSetup` monta o `out/` uma vez. Liga `fileParallelism: true` **só se** 3 execuções seguidas de `npm run test:int` passarem. Se não passarem, mantém `false` com o comentário atualizado (a causa passa a ser outra e fica registrada). |
| Linha do tempo (C5) | O transcript não guarda "painel fechado" (o `ON DELETE CASCADE` apaga tudo) nem "aprovação respondida" de forma consultável. Por isso a v4 cria a tabela `project_events` (append-only, limitada a 5000 por projeto), gravada pelo daemon. Isso desvia do texto do PRD ("montada a partir do que já está") e é intencional. |
| E2E com CLI falso no app empacotado | `agent.<kind>.path` só aceita `.exe`. O daemon passa a aceitar a variável de ambiente `QUADRO_TEST_AGENT_SCRIPTS=1`: com ela, um `agent.<kind>.path` terminado em `.mjs` é lançado como `process.execPath <script>`. Sem a variável, `.mjs` é recusado como hoje. A variável só é lida no processo do daemon e não fica salva em lugar nenhum. |
| Worker isolado fechado com mudanças | Pela UI, um diálogo com "Remover mesmo assim" ou "Manter a pasta". Pelo `close_worker` (líder), uma worktree suja **nunca** é apagada: o painel fecha, a pasta e o branch ficam, e a resposta traz `{kept: path, branch}`. |

## Spikes executados (2026-11-25)
Base antes de qualquer mudança: `typecheck` ok, 413 unitários e 60 de integração verdes (Node 24.13.0, git 2.52.0, SQLite 3.50.4 no `node:sqlite`).

| Spike | Resultado | Efeito na Spec |
|---|---|---|
| FTS5 contentless + gatilho com `json_extract` | Funciona: `contentless_delete=1` existe, "acao" acha "ação", prefixo ok, linha sem `$.text` não entra, apagar a origem remove do índice. `snippet()` devolve `null` (confirmado). | Fica como na Fase 6. O trecho é montado em JS (`makeSnippet`). |
| Custo do gatilho | 200 mil inserts: 11,6 s com gatilho contra 0,9 s sem (~58 µs a mais por item). | Aceitável para a escrita ao vivo (poucos itens por segundo). O backfill de 200 mil leva ~10 s em lotes. |
| Velocidade da busca (200 mil itens) | `ORDER BY rank`: 170–255 ms com termos comuns e 1,25 s com prefixo de 2 letras. `ORDER BY rowid DESC`: ~1 ms com termos comuns e 440 ms com prefixo de 2 letras. | **Mudança:** a busca ordena por recência (`rowid DESC`) e não por `rank`. `toMatchQuery` só usa prefixo (`*`) em termos com 3 letras ou mais. Termos menores viram busca exata. |
| `git stash create` / `restore` / worktree | Limpo → saída vazia (usar `HEAD`). Sujo → hash sem mexer na árvore nem na lista de stashes. `restore --source=<snap>` volta o arquivo. A worktree não leva `node_modules`. `worktree remove` sem `--force` recusa pasta suja. Branch com commits sobrevive à remoção. | Confirma as Fases 3 e 4. **Atenção:** o git escreve avisos de CRLF no stderr com código 0, então o `runGit` decide pelo código de saída e nunca pelo stderr. |
| Codex 0.170 real em worktree fora do repo (`-s workspace-write -C <wt>`) | Criou um arquivo e editou outro na worktree sem pedido de aprovação. | Não precisa de `writable_roots`/`--add-dir`. O item de spike da Fase 3 fica feito (falta só conferir pelo `app-server` dentro do Quadro, no uso). |
| Erro de cota real (Claude/Codex) | Não executado: não há como forçar o limite sem esgotar a conta. | Continua como está na Fase 5 (amostras sintéticas + item no Test-Plan). |

## Libs
Nenhuma dependência nova. A paleta difusa, o parser de diff, o snippet do FTS e o Markdown são feitos à mão. O E2E usa `ws` (já é dependência) direto no protocolo CDP. Playwright fica de fora.

---

## Fase 1: Node embutido e manifesto de integridade (A1, A2)

### `tools/node-version.json` (CRIAR)
- `{ "version": "24.13.0", "zip": "node-v24.13.0-win-x64.zip" }`. É a fonte única da versão.

### `tools/fetch-node.mjs` (CRIAR)
- Baixa `https://nodejs.org/dist/v<ver>/<zip>` e `SHASUMS256.txt` para `build/node-cache/`, só se ainda não estiverem no cache.
- Confere o SHA-256 do zip contra a linha do `SHASUMS256.txt` e para com um erro se não bater.
- Extrai `node.exe` e `LICENSE` com `tar -xf` (bsdtar, que vem no Windows) para `build/node-cache/<ver>/`.
- Funções puras exportadas e testadas: `parseShasums(text, file) → string | undefined`.
- É o **único** ponto de rede do build. O app nunca baixa nada.

### `tools/stage-node.mjs` (CRIAR)
- Monta `build/node-stage/` com o layout final de `resources/node/`: `daemon/`, `mcp/`, `assets/` (de `out/`), `node_modules/node-pty` (com o mesmo filtro que hoje está no `electron-builder.yml`), `node.exe` e `LICENSE`.
- Gera `out/main/node-manifest.json` com `{ version: 1, node: "24.13.0", files: { "<caminho/relativo>": "<sha256>" } }`. Os caminhos usam `/` e ficam ordenados.
- Como o manifesto é gerado do mesmo stage que o electron-builder copia, os dois são iguais por construção. O `out/main/` vai para dentro do asar, então a validação de integridade do asar cobre o manifesto.
- Funções exportadas e testadas: `nodePtyFilter(relPath) → boolean` e `buildManifest(dir) → Manifest`.

### `electron-builder.yml` (MODIFICAR)
- `extraResources` vira uma entrada só: `from: build/node-stage`, `to: node`. O filtro do node-pty sai daqui e vai para o `stage-node.mjs`.
- Atualizar os comentários ("system Node" → "Node embutido").

### `package.json` (MODIFICAR)
- `"package": "npm run build && node tools/fetch-node.mjs && node tools/stage-node.mjs && electron-builder --dir"`.

### `.gitignore` (MODIFICAR)
- Adicionar `build/node-cache/` e `build/node-stage/`.

### `src/main/nodeManifest.ts` (CRIAR)
- `verifyNodeDir(resourcesNodeDir, manifest) → Promise<{ ok: true } | { ok: false, mismatched: string[], missing: string[], extra: string[] }>`. Faz o hash em stream (`createReadStream` + `createHash`), com até 4 arquivos em paralelo.
- `loadManifest()` lê `node-manifest.json` ao lado do bundle do main (`import.meta.dirname`).
- `extra` (arquivo a mais em `resources/node/`) também falha.

### `src/main/daemonLauncher.ts` (MODIFICAR)
- `resolveNode(resourcesPath, isPackaged)`: empacotado, devolve `join(resourcesPath, 'node', 'node.exe')` e lança `DaemonStartError` com uma mensagem clara se faltar. **Não** cai no Node do sistema. Em dev, usa o `findNode()` atual.
- No `ensureDaemon`, quando estiver empacotado e não houver daemon rodando: `verifyNodeDir` antes do `spawn`. Se falhar, `DaemonStartError` com a lista (até 10 arquivos) e "Reinstale o Quadro".
- Se já houver um daemon rodando (`readEndpoint`), não confere de novo (o custo fica só na primeira abertura).

### `src/main/daemonLauncher.test.ts` / `src/main/nodeManifest.test.ts` (MODIFICAR / CRIAR)
- `resolveNode`: empacotado com e sem o arquivo, e dev.
- `verifyNodeDir`: ok, um byte alterado, arquivo faltando e arquivo a mais (em uma pasta temporária).

### `tools/smoke-package.mjs` (MODIFICAR)
- Confere que o daemon roda com `resources/node/node.exe` (o processo filho tem esse `ExecutablePath`, via `Get-CimInstance Win32_Process` ou via o `process.execPath` que o daemon expõe no `daemon.json`).
- Um segundo cenário na cópia: alterar 1 byte de `resources/node/daemon/index.mjs`, abrir, conferir que **nenhum** daemon sobe (sem `daemon.json` em 10 s) e fechar o app.
- Rodar com o `PATH` sem nenhum Node (`env.PATH` filtrado), para provar o RF1.

### `src/daemon/server/*` ou onde `daemon.json` é escrito (MODIFICAR)
- Incluir `execPath: process.execPath` no `daemon.json` (só diagnóstico, sem segredo).

### `installer/Quadro.iss` (MODIFICAR, se preciso)
- Conferir se o `[Files]` copia `resources\node\node.exe` (normalmente o `recursesubdirs` já cobre). Ajustar o texto de pré-requisitos: o Node não é mais necessário.

### `README.md` / `CLAUDE.md` (MODIFICAR)
- README: remover "requer Node 24". CLAUDE.md, seção Stack: "Daemon em Node.js 24 **embutido no instalador** (em dev, o Node do sistema)".

### Verificação Fase 1
- [x] `npm run typecheck` e `npm test` verdes.
- [x] `npm run package` gera `dist/win-unpacked/resources/node/node.exe` e `out/main/node-manifest.json`, e o manifesto está dentro do `app.asar` (`npx asar list`).
- [x] O `node tools/smoke-package.mjs` passa, inclusive com o PATH sem Node e com o cenário do byte alterado.
- [ ] Medido: abrir o app empacotado sem daemon rodando leva no máximo +1 s em relação à 0.5.5 (RNF1). Anotar o tempo no progress. **Parcial (2026-11-26):** aberturas seguidas +~200 ms (ok); a 1ª abertura de uma cópia nova +1,8 s (fora). Ver progress.
- [x] Rodar `fetch-node.mjs` duas vezes: a segunda não baixa nada (cache).

---

## Fase 2: E2E automatizado, build único no `test:int` e Test-Plan (A3, A4, A6)

### `src/daemon/harnesses/exe.ts` (MODIFICAR)
- `resolveAgentCommand(kind, deps) → { exe: string, prefixArgs: string[] }`, que envolve o `resolveAgentExe`. Se o setting terminar em `.mjs` e `deps.env.QUADRO_TEST_AGENT_SCRIPTS === '1'`, devolve `{ exe: process.execPath, prefixArgs: [setting] }`. Se terminar em `.mjs` sem a variável, lança "only .exe paths are supported".
- Os chamadores (`agentManager.ts` e harnesses) passam a usar `exe` + `prefixArgs`.
- Testes unitários dos três casos.

### `tests/e2e/cdp.mjs` (CRIAR)
- Um cliente CDP mínimo sobre `ws`: `connect(port)`, `evaluate(expr)`, `waitFor(expr, timeoutMs)`, `click(selector)`, `type(selector, text)` (via `Input.insertText`) e `key(name, modifiers)`. Sem libs.

### `tests/e2e/run.mjs` (CRIAR)
- Copia `dist/win-unpacked` para `mkdtemp` fora do repo (o mesmo motivo do smoke) e cria `QUADRO_DATA_DIR`, `--user-data-dir` e uma pasta de projeto temporários.
- Grava os settings antes de abrir: `agent.claude.path = <repo>/tests/fakes/fake-claude.mjs` (e codex/agy). Abre com `QUADRO_TEST_AGENT_SCRIPTS=1` e `--remote-debugging-port=<livre>`.
- Cenários, cada um com PASS/FAIL na saída:
  1. A janela abre e o canvas renderiza.
  2. Cria um terminal, digita `echo quadro-e2e` e a saída aparece.
  3. Cria um agente Claude (falso) e envia uma mensagem. A resposta do fake aparece no transcript.
  4. O fake pede uma permissão (`FAKE_MODE` correspondente), o e2e clica em "Permitir" e o turno termina.
  5. Fecha e reabre a janela (o daemon continua). Os painéis e o transcript continuam lá.
  6. `daemon.shutdown`, e nenhum processo que o e2e criou fica vivo.
- Guarda os PIDs que ele mesmo criou (app, daemon pelo `daemon.json`, filhos) e só mata esses no `finally`. Nunca `taskkill /im`.
- Os seletores usam `data-testid` (próximo item).

### `src/renderer/**` (MODIFICAR)
- Adicionar `data-testid` só onde o e2e precisa: botões de novo terminal/agente, composer, botão enviar, item de transcript, botão "Permitir" e corpo do terminal.

### `package.json` (MODIFICAR)
- `"test:e2e": "node tests/e2e/run.mjs"`.

### `tools/publish.ps1` (MODIFICAR)
- Depois do `smoke-package.mjs`: `npm run test:e2e`. Se falhar, para.

### `tests/globalSetup.ts` (CRIAR)
- Monta `out/` uma vez (o mesmo comando que hoje está no `beforeAll` de cada arquivo) e exporta `teardown` vazio.

### `tests/*.int.test.ts` (MODIFICAR)
- Remover o build do `beforeAll`. Cada arquivo mantém só o seu `QUADRO_DATA_DIR`/daemon.

### `vitest.config.ts` (MODIFICAR)
- Projeto `integration`: `globalSetup: ['tests/globalSetup.ts']`. Depois testar `fileParallelism: true` (ver Decisões).

### `docs/Test-Plan.md` (MODIFICAR)
- Nova seção "0.6 — roteiro consolidado": todos os itens "manual pendente" do `docs/progress.md` (fases 4–11, U1–C5, 0.5.x), cada um com: ID, passo, resultado esperado e "coberto pelo E2E? sim/não". O que precisa de CLI real, reiniciar o PC ou atualizar a partir de uma versão publicada continua manual.

### Verificação Fase 2
- [x] `npm run test:e2e` passa nos 6 cenários contra o pacote da Fase 1.
- [x] `npm run test:int` monta o `out/` uma vez só (log do globalSetup) e passa. Anotar no progress o tempo antes e depois e se o paralelismo ficou ligado.
- [x] Testes de `resolveAgentCommand` verdes. Com `.mjs` e sem a variável, é recusado.
- [x] O `Test-Plan.md` lista todos os pendentes do progress (conferido com `grep -i "manual\|pendente" docs/progress.md`).

---

## Fase 3: Config pendente persistida e worktree por worker (A5, B1)

### `src/daemon/orchestration/pendingConfig.ts` (CRIAR)
- O mesmo padrão do `leadQueue.ts`: settings `coordinator.pendingConfig.<projectId>` = `Record<paneId, PendingConfig>`. Funções `readPendingConfig`, `setPendingConfig`, `takePendingConfig` e `dropPendingConfig`, com validação de forma na leitura.

### `src/daemon/orchestration/coordinatorTools.ts` (MODIFICAR)
- Trocar o `Map` `pendingConfig` pelas funções acima. Ao apagar o painel, `dropPendingConfig`.

### `src/daemon/orchestration/pendingConfig.test.ts` (CRIAR)
- Ida e volta, valor corrompido ignorado. Em `coordinatorTools.test.ts`: a config sobrevive a uma nova instância de `CoordinatorTools` com o mesmo settings.

### `src/shared/types.ts` (MODIFICAR)
- `WorktreeSchema = z.object({ path, branch, base /* sha */, repoRoot, subdir /* projeto relativo ao repo, '' se for a raiz */ })`.
- `AgentConfigSchema` ganha `worktree: WorktreeSchema.optional()`.

### `src/daemon/git/git.ts` (CRIAR)
- `runGit(args, { cwd, timeoutMs = 15_000, maxBytes = 4 MiB }) → { stdout, stderr, code, truncated }`: `execFile('git', args)` sem shell, com `windowsHide`. Um cap maior que `maxBytes` mata o processo e marca `truncated`. O sucesso depende só de `code === 0`, porque o git escreve avisos de CRLF no stderr mesmo quando dá certo.
- `gitAvailable()` faz cache de `git --version`.
- `repoRoot(dir)` (`rev-parse --show-toplevel`, normalizado), `headSha(dir)` e `isDirty(dir)` (`status --porcelain`).

### `src/daemon/git/worktrees.ts` (CRIAR)
- `slugify(title) → string`: `[a-z0-9-]`, até 30 caracteres.
- `worktreeDirFor(repoRoot, n, slug)` → `<dirname(repoRoot)>/.quadro-worktrees/<basename(repoRoot)>/<n>-<slug>`.
- `createWorktree(projectPath, n, title) → Worktree`: falha com `NOT_A_REPO` ou `GIT_MISSING`. Branch `quadro/<n>-<slug>` e, se já existir, sufixo `-2`, `-3`… `git worktree add -b <branch> <dir> HEAD`.
- `removeWorktree(wt, { force }) → { removed: true } | { kept: true, reason: 'dirty' }`: sem `force` e suja, mantém. Com `force`: `git worktree remove --force` e `git branch -D` **só se** o branch não tiver commits além do `base` (senão o branch fica, porque o líder pode ainda não ter feito o merge).
- `pruneOrphans(projects) → string[]`: `git worktree prune` em cada repo de projeto e lista as pastas em `.quadro-worktrees/<repo>/` que nenhum painel usa (só registra no log, não apaga).
- Todo caminho recebido é conferido: precisa estar dentro de `.quadro-worktrees/<repo>/` (`relative` sem `..`).

### `src/daemon/git/worktrees.int.test.ts` → `tests/worktrees.int.test.ts` (CRIAR)
- Um repo git temporário: criar, colisão de branch, remover limpa, suja mantém, `force`, branch com commits preservado, `pruneOrphans`, `NOT_A_REPO`.

### `src/daemon/agents/agentManager.ts` (MODIFICAR)
- Na linha ~192, `cwd = config.worktree ? join(config.worktree.path, config.worktree.subdir) : project.path`.

### `src/shared/mcpSchemas.ts` (MODIFICAR)
- `spawn_worker` ganha `isolate: z.boolean().optional()`. A descrição em inglês explica: "creates a git worktree and branch for this worker; you merge its branch yourself with git".

### `src/daemon/orchestration/orchestrator.ts` (MODIFICAR)
- `spawnWorker`: com `isolate`, `createWorktree` antes de criar o painel e guarda em `config.worktree`. Erro claro para o líder: "project is not a git repository" / "git not found".
- `listWorkers`/`readWorkerOutput`: incluir `{ worktree: path, branch, base }` quando houver (RF8).
- `closeWorker`: `removeWorktree` sem `force`. Se suja, a resposta traz `{ closed: true, kept: path, branch }`.
- `spawnTerminal` (linha ~416): o `cwd` também é aceito se estiver dentro da worktree de um worker do próprio líder.

### `src/daemon/orchestration/masterPrompt.ts` (MODIFICAR)
- Um parágrafo em inglês sobre `isolate`: quando usar, como fazer o merge (`git merge <branch>` no projeto) e que a worktree não tem `node_modules`/`.env`.
- O briefing inicial de um worker isolado ganha uma linha em inglês: "You are working in a separate git worktree at <path> (branch <branch>). Ignored files such as node_modules or .env are not there; install or ask if needed."

### `src/daemon/panes/deletePane.ts` (MODIFICAR)
- Recebe `worktreePolicy: 'keep-if-dirty' | 'force' | 'keep'`. A UI manda a escolha do usuário e o `close_worker` manda `keep-if-dirty`.

### Protocolo (`src/shared/protocol.ts`, `src/daemon/handlers.ts`) (MODIFICAR)
- `pane.delete` aceita `worktree?: 'force' | 'keep'`.
- Novo `git.worktreeStatus { paneId } → { dirty: boolean, path, branch } | null`, que a UI chama antes de fechar para decidir se mostra o diálogo.
- `agent.create` aceita `isolate?: boolean`.

### `src/renderer/panes/agent/NewAgentDialog.tsx` (MODIFICAR)
- Checkbox "Isolar em worktree git (pasta e branch próprios)". Desabilitado com tooltip quando o projeto não é repo ou não há git (consulta `git.available { projectId }`, um método novo e barato).

### `src/renderer/panes/agent/AgentChrome.tsx` (MODIFICAR)
- Um selo "worktree · <branch>" no cabeçalho quando isolado. Tooltip com o caminho.
- Ao fechar: se `git.worktreeStatus.dirty`, diálogo "Este agente tem mudanças não commitadas em <path>" com as opções [Remover mesmo assim] [Manter a pasta] [Cancelar].

### `src/daemon/index.ts` (MODIFICAR)
- Na inicialização, `pruneOrphans` em background, com as órfãs no log.

### Verificação Fase 3
- [x] Unitários e `tests/worktrees.int.test.ts` verdes.
- [x] Integração (fake): o líder chama `spawn_worker {isolate:true}` e o worker inicia com o `cwd` na worktree (o fake ecoa o `cwd`). `list_workers` traz o branch. `close_worker` com arquivo sujo devolve `kept`.
- [x] RF6: a config pendente de um líder ocupado sobrevive a reiniciar o daemon (teste de integração) e é aplicada no fim do turno.
- [x] Spike com o Codex real numa worktree: uma edição sem pedido de aprovação (2026-11-25, `codex exec`, ver "Spikes executados").
- [x] Um projeto que não é repo: o checkbox fica desabilitado e o `spawn_worker {isolate:true}` falha com uma mensagem clara.

---

## Fase 4: Aba "Mudanças" (B2)

### `src/shared/diff.ts` (CRIAR)
- `parseUnifiedDiff(text) → DiffFile[]`, com `DiffFile = { path, oldPath?, status: 'A'|'M'|'D'|'R', binary: boolean, hunks: { header, lines: { kind: '+'|'-'|' ', text }[] }[], truncated: boolean }`.
- `newFileDiff(path, content) → string`: um diff sintético de arquivo novo (todas as linhas `+`), usado para os não rastreados.
- Caps exportados: `DIFF_FILE_CAP = 256 KiB`, `DIFF_TOTAL_CAP = 2 MiB`, `DIFF_MAX_FILES = 300`.

### `src/shared/diff.test.ts` (CRIAR)
- Modificado, novo, apagado, renomeado, binário, `\ No newline at end of file`, CRLF e truncamento.

### `src/daemon/git/changes.ts` (CRIAR)
- `TurnSnapshots`: um `Map<paneId, { rev: string, untracked: Set<string> }>` em memória.
- `snapshot(paneId, dir)`: `git stash create` (vazio → `rev-parse HEAD`) + `ls-files --others --exclude-standard`. É chamado no `turn.start`/`status: working` de agentes **não isolados** em projetos git.
- `changesFor(pane) → { mode: 'worktree'|'turn'|'none', files: DiffFile[], truncated, note? }`:
  - isolado: `git -C <wt> diff <base>` + não rastreados (`newFileDiff`, lendo cada arquivo até `DIFF_FILE_CAP`);
  - não isolado com snapshot: `git diff <rev>` + não rastreados que não estavam no snapshot;
  - sem snapshot (daemon reiniciado): `git diff HEAD` com `note: 'desde o último commit'`;
  - projeto que não é repo ou sem git: `mode: 'none'`.
- `revertFile(pane, path)`: confere o caminho (dentro do repo/worktree, sem `..`). Rastreado na base: `git restore --source=<base|rev> --worktree -- <path>`. Novo (não existia na base): `unlink`. Nunca mexe no índice nem em outros arquivos.

### `tests/changes.int.test.ts` (CRIAR)
- Um repo temporário: worktree com M/A/D, snapshot de turno, não rastreado novo vs. preexistente, `revertFile` de modificado e de novo, caminho com `..` recusado e cap.

### Protocolo + handlers (MODIFICAR)
- `git.changes { paneId } → ChangesResult` e `git.revertFile { paneId, path } → { ok }`.
- Broadcast `git.changed { paneId }` no fim de cada turno do agente (a UI recarrega se a aba estiver aberta).

### `src/renderer/panes/agent/ChangesView.tsx` (CRIAR)
- Abas no painel de agente: "Conversa" | "Mudanças (n)". Lista de arquivos com A/M/D à esquerda e diff com cores à direita (classes `.diff-add/.diff-del/.diff-hunk`, tokens de `theme.css`).
- Botões "Atualizar" e "Reverter arquivo" (o confirm do app, não `window.confirm`). O aviso de pasta compartilhada aparece no modo `turn`, e "diff truncado" quando aplicável.
- Renderiza linhas com virtualização simples (só as visíveis) quando um arquivo passa de 2000 linhas.

### `src/renderer/panes/agent/AgentPane.tsx` (MODIFICAR)
- Integra as abas. A aba "Mudanças" só existe quando o `mode` é diferente de `none`.

### Verificação Fase 4
- [x] `diff.test.ts` e `tests/changes.int.test.ts` verdes.
- [x] Visual (pelo CDP, com fake que edita arquivos): a aba mostra os arquivos certos depois do turno, "Reverter" volta o arquivo, o aviso de pasta compartilhada aparece. (Cenário 5 do E2E, 7/7.)
- [x] `node tools/perf-panes.mjs` continua passando (RNF5): 67 fps de média.
- [x] Um diff de 5 MB: a UI não trava e mostra "diff truncado" (lista em ~0,7 s, 64 linhas no DOM, pior quadro rolando 17 ms).

---

## Fase 5: Limite de cota por time e evento de cota (B3, B4) → release 0.6.0

### `src/shared/types.ts` (MODIFICAR)
- O evento `error` ganha `reason: z.enum(['quota']).optional()` e `resetsAt: z.number().optional()`.
- `LeadEventKindSchema` ganha `'quota'`. `LeadEventSchema` ganha `resetsAt?: number`.
- `TeamLimitSchema = z.object({ agent: AgentIdSchema, windowId: z.string(), threshold: z.number().min(0.05).max(1) })`.

### `src/daemon/harnesses/quotaError.ts` (CRIAR)
- `classifyQuotaError({ agent, message, structured?, recentWindows?, now }) → { quota: true, resetsAt?: number } | { quota: false }`, pura. Segue a regra das Decisões. O `resetsAt` vem da janela com `used ≥ 1` (ou a de maior `used`).

### `src/daemon/harnesses/quotaError.test.ts` (CRIAR)
- Textos reais/sintéticos de cada CLI, falsos positivos ("rate" num texto comum de erro de ferramenta não conta: só o erro de **fim de turno** é classificado), `resetsAt`.

### `src/daemon/harnesses/claude/claudeEvents.ts`, `codex/mapEvents.ts` (MODIFICAR)
- No ponto em que geram o `error` de fim de turno, chamam `classifyQuotaError` (o estado guarda as últimas janelas vistas pelo `rate_limit_event`/`account/rateLimits/updated`).
- agy: sem mudança (não há sinal de cota da conta).

### `src/daemon/orchestration/leadEvents.ts` (MODIFICAR)
- `leadEventOf`: `error` com `reason: 'quota'` → `{ kind: 'quota', text, resetsAt }`. `quota` entra no `COALESCE`.
- O texto para o líder/Coordenador (em inglês), no formatador atual: "<worker> hit the <CLI> usage limit (resets at HH:MM). Options: wait until then, or recreate it on another CLI (configure_team_lead / spawn_worker with a different agent). Quadro will not switch CLIs on its own."

### `src/daemon/orchestration/teamLimits.ts` (CRIAR)
- Settings `team.limit.<paneId>` = `TeamLimit` e `team.hold.<paneId>` = `{ since, windowId, resetsAt?, released?: { until } }`.
- Pura: `evaluateHold(limit, windows, hold, now) → 'hold' | 'release' | 'none'`. Passou do limite e não há liberação vigente → `hold`. A janela renovou (`resetsAt` no passado ou `used < threshold`) → `release`. "Liberar" grava `released.until = resetsAt` da janela, para não reter de novo na mesma janela.
- `TeamLimitGuard` (classe): ouve o `usageService` (`usage.update`), avalia todo líder com limite e o Coordenador. Em `hold`: toast (`notify`), um item de status no transcript do líder, um evento para o Coordenador e um broadcast `team.hold { paneId, held }`. Em `release`: entrega as filas.
- `isHeld(teamLeadPaneId)` e `teamOf(paneId)` (worker → líder pelo `ownerPaneId`).

### `src/daemon/orchestration/leadQueue.ts` (MODIFICAR)
- Generalizar o prefixo da chave: `readQueue(settings, scope, projectId)` com `scope` `'coordinator.leadQueue'` (atual, sem mudar a chave existente) ou `'team.heldQueue'`. As funções antigas viram wrappers (sem migração de dados).

### Pontos de retenção (MODIFICAR)
- `handlers.ts` `agent.send` (do usuário): se o time do painel estiver retido, enfileira em `team.heldQueue` e devolve `{ held: true, position }`.
- `coordinatorTools.ts` `send_message`: retido → enfileira (a mesma resposta de "queued" que já existe, com `reason: 'quota limit'`).
- `orchestrator.ts` `send_to_worker`: retido → enfileira e devolve `{ held: true }`. `spawn_worker`: retido → `fail('QUOTA_HOLD', 'team is paused by its quota limit; wait or ask the user to release it')`.
- O turno em andamento nunca é interrompido.

### Protocolo (MODIFICAR)
- `team.getLimit` / `team.setLimit { paneId, limit | null }` / `team.release { paneId }`, broadcast `team.hold`.

### `src/renderer/panes/agent/TeamLimitControl.tsx` (CRIAR)
- No rodapé do líder e no `CoordinatorPanel`: seletor de janela (das janelas do CLI do time no `usage`) + % (50–100, passo 5) + o texto sobre a cota ser da conta. Desabilitado para agy.
- Com o time retido: uma faixa "Time pausado pelo limite (Claude 5 h ≥ 80%) · libera às HH:MM" + botão "Liberar". As mensagens retidas aparecem no composer com o selo "retido por limite".

### Testes (CRIAR/MODIFICAR)
- `teamLimits.test.ts`: cruzar o limite, liberar, renovação da janela, liberação não reter de novo na mesma janela, worker herda o time do líder.
- `leadEvents.test.ts`: kind `quota` e coalescência.
- Integração (fake): o fake emite um evento de cota acima do limite → o próximo `agent.send` fica retido, `team.release` entrega. O fake termina o turno com o erro de cota → o líder recebe o evento `quota`.

### Release 0.6.0
- `package.json` 0.6.0, entrada em `docs/progress.md`, `pwsh tools/publish.ps1` (typecheck → testes → package → smoke → e2e → Setup) e o release no GitHub do jeito das versões anteriores.

### Verificação Fase 5
- [x] Unitários e integração verdes. `npm run test:e2e` verde.
- [x] Spike: amostras reais de erro de cota de Claude/Codex em `tests/fixtures` (ou registrado no Test-Plan que não foi possível). (Não foi possível: Test-Plan M28.)
- [x] `artifacts/Quadro-Setup.exe` gerado (132 MB, abaixo da estimativa de ~140–150 MB). Instalado numa conta/máquina sem Node no PATH, o app abre e roda um agente (manual, item do Test-Plan).

---

## Fase 6: Índice de busca e log de eventos do projeto (C2 dados, C5 dados)

### `src/daemon/store/migrations.ts` (MODIFICAR)
- v4 (0.7.0):
```sql
CREATE VIRTUAL TABLE transcript_fts USING fts5(text, content='', contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE archive_fts    USING fts5(text, content='', contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE notes_fts      USING fts5(text, content='', contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER transcript_fts_ai AFTER INSERT ON transcript
  WHEN json_extract(new.json,'$.text') IS NOT NULL
  BEGIN INSERT INTO transcript_fts(rowid, text) VALUES (new.rowid, json_extract(new.json,'$.text')); END;
CREATE TRIGGER transcript_fts_ad AFTER DELETE ON transcript
  BEGIN DELETE FROM transcript_fts WHERE rowid = old.rowid; END;
-- idem para transcript_archive e notes (notes: AFTER INSERT/UPDATE OF body/DELETE, texto = body)
CREATE TABLE project_events (
  project_id TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL,
  pane_id TEXT, pane_number INTEGER, pane_title TEXT, team_id TEXT, json TEXT NOT NULL);
CREATE INDEX idx_project_events ON project_events(project_id, ts);
INSERT INTO settings(key, json) VALUES ('search.backfill',
  json_object('transcript', (SELECT IFNULL(MAX(rowid),0) FROM transcript),
              'archive',    (SELECT IFNULL(MAX(rowid),0) FROM transcript_archive),
              'notes',      (SELECT IFNULL(MAX(rowid),0) FROM notes)));
```
- Primeiro passo da fase: um spike de 10 linhas para conferir que `contentless_delete=1` e `json_extract` em gatilho funcionam no `node:sqlite` 24.13. Se `contentless_delete` não existir, usar FTS5 normal (com conteúdo) e registrar o custo de disco.

### `src/daemon/store/searchIndexer.ts` (CRIAR)
- Indexa o histórico em lotes de 2000 linhas, do `search.backfill.<fonte>` para baixo, com `setImmediate` entre os lotes (o daemon responde durante a indexação). Grava o progresso no settings e remove a chave ao terminar.
- `status() → { pending: boolean, done, total }` para a UI mostrar "indexando histórico…".

### `src/daemon/store/repos/searchRepo.ts` (CRIAR)
- `toMatchQuery(input) → string | null`: separa em termos, tira aspas e operadores e monta `"termo"*` (termos com 3 letras ou mais) ou `"termo"` (menores) com AND. Vazio → null.
- `search(projectId, input, limit = 50) → SearchHit[]`: faz `UNION ALL` das três FTS com `JOIN` na origem por `rowid` e filtra por projeto (`panes.project_id`), ordenando por `ts DESC` (cada FTS por `rowid DESC LIMIT 50` antes do JOIN). Não usa `rank`, que mediu 170 ms–1,2 s nos spikes. `SearchHit = { source: 'transcript'|'archive'|'note', paneId, paneNumber, paneTitle, seq?, sessionId?, ts, snippet }`.
- `makeSnippet(text, terms, radius = 60) → { text, ranges: [start,end][] }`, pura, que compara sem acento e sem caixa (`normalize('NFD')` + remover `\p{M}`).

### `src/daemon/store/repos/eventsRepo.ts` (CRIAR)
- `append(e)`: depois de cada insert, apaga o excedente de 5000 por projeto (a cada 100 inserts, para não pesar).
- `list(projectId, { before?, limit = 500, paneId?, teamId?, kinds? })`.
- Tipos (`ProjectEventKind`): `pane.created`, `pane.closed`, `turn.started`, `turn.completed`, `turn.interrupted`, `approval.requested`, `approval.resolved`, `error`, `quota`, `team.held`, `team.released`.

### Gravação dos eventos (MODIFICAR)
- `agentManager.ts` (onEvent central: status working/idle, turn.end, approval.*, error), `panes` create/delete (`handlers.ts`/`deletePane.ts`) e `TeamLimitGuard`. Tudo passa por uma função `recordEvent(store, pane, kind, extra)` em `src/daemon/store/projectEvents.ts` (CRIAR), que preenche número, título e `team_id` (o líder ou o próprio).

### Protocolo (MODIFICAR)
- `search.query { projectId, q } → { hits, indexing }` e `events.list { projectId, before?, paneId?, teamId?, kinds? }`.

### Testes (CRIAR)
- `searchRepo.test.ts` (com sqlite em memória e as migrações reais): acento ("acao" acha "ação"), prefixo, aspas/operadores na entrada não quebram, apagar uma linha remove do índice, arquivar move entre fontes, filtro por projeto.
- `makeSnippet`/`toMatchQuery` unitários. `eventsRepo.test.ts`: corte em 5000 e paginação.
- Carga: um script (`tools/perf-search.mjs`, CRIAR) insere 200 mil itens, mede a busca (< 300 ms, RNF2), o custo extra de insert com gatilhos vs. sem (registrar no progress) e o tempo de indexação do backfill.

### Verificação Fase 6
- [ ] Unitários verdes. A migração v4 roda sobre um banco v3 com dados (teste de migração) e o backfill termina.
- [ ] `tools/perf-search.mjs`: busca < 300 ms com 200 mil itens, números no progress.
- [ ] O daemon responde a `ping` enquanto o backfill de 200 mil roda.

---

## Fase 7: Paleta de comandos e busca (C1, C2 UI)

### `src/renderer/palette/fuzzy.ts` (CRIAR)
- `fuzzyScore(query, text) → number | null`: subsequência sem acento e sem caixa. Bônus para começo de palavra, sequência contínua e prefixo do texto. Null se não casar.
- `rankItems(query, items, recents) → PaletteItem[]`: número exato do painel (`"12"` → painel 12) fica primeiro. Com a consulta vazia, mostra os recentes e depois a ordem natural. Limite de 50.

### `src/renderer/palette/paletteItems.ts` (CRIAR)
- Monta os itens a partir do `store`: painéis visíveis (`#n título · CLI`), projetos, times (líderes), prompts salvos (`prompts.library`), modelos de time (Fase 8, entra vazio por enquanto) e as ações: Novo agente, Novo terminal, Nova nota, Novo time a partir de modelo, Buscar no projeto, Linha do tempo (Fase 9), Exportar conversa (do painel em foco) e Configurações.
- Cada item tem `{ id, kind, label, detail?, run() }`.

### `src/renderer/palette/CommandPalette.tsx` (CRIAR)
- Modal centralizado: input + lista. Setas, Enter, Esc. Fecha ao clicar fora. `role="listbox"`/`aria-activedescendant`.
- Recentes guardados em settings `ui.palette.recent` (os últimos 20 ids) pelo `settings.set` existente.

### `src/renderer/App.tsx` (MODIFICAR)
- Atalhos: Ctrl+Shift+K sempre abre a paleta. Ctrl+K abre se o foco **não** estiver dentro de `.xterm`. Ctrl+Shift+F abre a busca global. Botão de lupa/paleta na `titlebar`.

### `src/renderer/search/inPaneSearch.ts` (CRIAR)
- `findInItems(items, query) → { itemIndex, start, end }[]`, sem acento e sem caixa, sobre o texto visível dos itens já carregados.

### `src/renderer/panes/agent/AgentPane.tsx` + `ItemView.tsx` (MODIFICAR)
- Ctrl+F com foco no painel abre uma barra de busca no topo ("n de m", ↑/↓, Enter/Shift+Enter, Esc). Destaca com `<mark>` nos itens e rola até a ocorrência atual.

### `src/renderer/search/GlobalSearch.tsx` (CRIAR)
- Um modal com input (debounce 150 ms) e resultados agrupados por painel: título, trecho com `<mark>` (de `ranges`) e data relativa. Mostra "indexando histórico…" enquanto `indexing`.
- Clique: `focusPane` + enquadrar, depois carregar o item. Transcript atual → paginar com a paginação existente do `useTranscript` até o `seq` e rolar. `archive` → abrir o histórico de sessões (`sessionHistory`) daquela sessão. Nota → focar a nota.

### `src/renderer/state/store.ts` (MODIFICAR)
- `revealItem(paneId, seq)` (pedido pendente que o `AgentPane` consome) e estado do modal da paleta/busca.

### Testes (CRIAR)
- `fuzzy.test.ts` (ordem esperada para casos fixos: "12", "comp" → "Compras", acento), `inPaneSearch.test.ts`, `paletteItems.test.ts` (ações presentes, painéis ocultos fora).

### Verificação Fase 7
- [x] Unitários verdes.
- [x] Visual (CDP): Ctrl+K → "12" → Enter foca o painel 12. Com foco no terminal, o Ctrl+K não abre a paleta e o Ctrl+Shift+K abre. A busca global por um termo de um fake abre o painel no item certo. O Ctrl+F navega entre 3 ocorrências.
- [x] E2E ganha o cenário 7: "Ctrl+Shift+F acha o texto da resposta do fake".
- [x] `perf-panes.mjs` passa.

---

## Fase 8: Exportar em Markdown e modelos de time (C3, C4)

### `src/shared/exportMarkdown.ts` (CRIAR)
- `transcriptToMarkdown(meta, items) → string`, pura. Frontmatter YAML `{pane, agent, model, project, exported_at, first_item, last_item}` (datas ISO, strings com aspas escapadas).
- Corpo: `## Usuário` / `## Mensagem do líder de time` (usa o `from`) / `## <CLI>` com o texto. Ferramentas viram uma linha `> ferramenta: <rótulo de toolLabels> — ok|falhou`. Status do líder vira uma linha resumida. Imagens viram `[imagem]`. Blocos de código preservados.
- `defaultExportName(project, n, date)` → `<projeto>-painel-<n>-<aaaa-mm-dd>.md` (nome do projeto sanitizado para nome de arquivo).
- Cap: 16 MB. Acima disso, corta e acrescenta "(exportação truncada)".
- `toolLabels.ts` vai para `src/shared/` se precisar ser importado aqui (sem duplicar).

### `src/shared/exportMarkdown.test.ts` (CRIAR)
- Snapshot de um transcript com cada tipo de item, frontmatter com título contendo `:` e `"`, imagem, remetente.

### Daemon (MODIFICAR)
- `agent.exportMarkdown { paneId } → { markdown, defaultName }`: lê **todo** o transcript atual do painel (não só a página carregada), monta e devolve.

### `src/main/daemonBridge.ts` + `src/preload/index.ts` (MODIFICAR)
- `saveTextFile(defaultName, content) → string | null`, com o mesmo padrão do `pickFolder` (MessagePort): `dialog.showSaveDialog` com `defaultPath = join(lastDir ?? Documents, defaultName)` e filtro `Markdown (*.md)`, depois `writeFile`. Grava `export.lastDir` em settings (pelo daemon).

### UI (MODIFICAR)
- Menu do painel de agente e do `CoordinatorPanel`: "Exportar conversa (Markdown)…". Toast "Exportado para <caminho>".

### `src/daemon/panes/teamTemplates.ts` (CRIAR)
- `TeamTemplate = { id, name, createdAt, lead: { agent, model?, permissionMode, briefing? , title }, workers: { agent, model?, title, briefing? }[] }`, validado com zod. Settings `team.templates` (até 50, e passar disso dá erro claro).
- `templateFromTeam(store, leadPaneId)` (reaproveita a leitura que o `duplicateTeam.ts` já faz), `createFromTemplate(ops, projectId, template)` (reaproveita `createTeam` e `rectForFirstLead`), `renameTemplate` e `deleteTemplate`.
- Na criação, valida CLI e modelo contra o catálogo (a mesma função do `create_team_lead`). Modelo que não existe mais vira o padrão do CLI, com aviso na resposta.

### `src/daemon/panes/teamTemplates.test.ts` (CRIAR)
- Ida e volta, sem transcript, limite de 50, modelo inválido → padrão + aviso.

### Protocolo + UI (MODIFICAR)
- `team.saveTemplate { leadPaneId, name }`, `team.listTemplates`, `team.createFromTemplate { projectId, templateId }`, `team.renameTemplate` e `team.deleteTemplate`.
- Menu do líder: "Salvar como modelo…". Explorador (`sidebar/Explorer.tsx`): seção "Modelos de time" com criar/renomear/apagar. A paleta passa a listar os modelos ("Novo time: <nome>").

### Verificação Fase 8
- [x] Unitários verdes.
- [ ] Exportar um painel real abre o "Salvar como", o arquivo abre no Obsidian com o frontmatter reconhecido (manual), e a pasta é lembrada na segunda vez.
- [x] Salvar modelo num projeto e criar a partir dele em outro projeto: o líder e os workers são recriados com CLI, modelo, título e briefing, e sem transcript (integração com fake).

---

## Fase 9: Linha do tempo (C5) → release 0.7.0

### `src/renderer/timeline/Timeline.tsx` (CRIAR)
- Uma aba lateral (ao lado do Explorador) com a lista cronológica decrescente de `events.list`: ícone por tipo, `#n título`, texto curto e hora. Agrupa por dia.
- Filtros: painel, time e tipo (chips). Rolar ao fim pagina com `before`. Escuta um broadcast `events.appended { projectId, event }` para inserir ao vivo.
- Clique → `focusPane` (painel fechado: o item fica desabilitado com "painel fechado").

### `src/renderer/timeline/timelineModel.ts` (CRIAR)
- `groupByDay(events, now)` e `eventLabel(e) → string` (pt-BR), puras.

### Daemon (MODIFICAR)
- Broadcast `events.appended` no `recordEvent`.

### Testes (CRIAR)
- `timelineModel.test.ts`. Integração: criar agente fake, rodar um turno e fechar → `events.list` traz `pane.created`, `turn.started`, `turn.completed`, `pane.closed` em ordem.

### Release 0.7.0
- `package.json` 0.7.0, progress, `Test-Plan.md` com os itens manuais do bloco C e `publish.ps1`.

### Verificação Fase 9
- [x] Unitários, integração e e2e verdes.
- [x] Visual (CDP): a linha do tempo mostra os eventos de um turno ao vivo, os filtros funcionam e o clique foca o painel.
- [x] `perf-panes.mjs` passa e o Setup 0.7.0 é gerado.

---

## Testes
- [ ] Unitário: `parseShasums`, `nodePtyFilter`, `buildManifest`, `verifyNodeDir`, `resolveNode`, `resolveAgentCommand`, `pendingConfig`, `slugify`/`worktreeDirFor`, `parseUnifiedDiff`/`newFileDiff`, `classifyQuotaError`, `evaluateHold`, `leadEventOf(quota)`, `toMatchQuery`/`makeSnippet`, `eventsRepo`, `fuzzyScore`/`rankItems`, `findInItems`, `transcriptToMarkdown`, `teamTemplates`, `timelineModel`.
- [ ] Integração (repo git temporário + fakes): worktrees, changes/revert, spawn isolado pelo líder, config pendente após restart, retenção por limite e liberação, evento `quota`, migração v4 + backfill, modelos de time e eventos do projeto.
- [x] E2E (`npm run test:e2e`, app empacotado): os 6 cenários da Fase 2 + o cenário de busca da Fase 7 + a linha do tempo da Fase 9 (9/9).
- [ ] Carga: `tools/perf-search.mjs` (RNF2) e `tools/perf-panes.mjs` (RNF5).
- [ ] Manual: o roteiro consolidado do `docs/Test-Plan.md` (executado pelo Bruno).

## Ordem de implementação
1. Fase 1 (Node embutido + manifesto) → 2. Fase 2 (E2E + globalSetup + Test-Plan) → 3. Fase 3 (config pendente + worktree) → 4. Fase 4 (Mudanças) → 5. Fase 5 (cota) → **release 0.6.0** → 6. Fase 6 (FTS + eventos) → 7. Fase 7 (paleta + busca) → 8. Fase 8 (exportar + modelos) → 9. Fase 9 (linha do tempo) → **release 0.7.0**.

A Fase 2 depende da 1 (o E2E roda contra o pacote com Node embutido). As Fases 3–5 usam o E2E como rede de proteção. A Fase 7 depende da 6, e a 9 depende da 6 e da 5 (os eventos `team.held`).

## Notas / Não fazer
- **Nenhuma lib nova** (nem Playwright, fuse.js, diff2html ou simple-git). O `git` é chamado só por `src/daemon/git/git.ts` (`execFile`, sem shell, timeout de 15 s, cap de bytes).
- O app **nunca** baixa o Node nem acessa a rede. O download acontece só no `tools/fetch-node.mjs`, durante o build.
- Não cair silenciosamente no Node do sistema no app empacotado.
- O Quadro não faz merge, rebase, push nem PR de worktree. Também não troca de CLI quando a cota acaba.
- O `close_worker` nunca apaga uma worktree suja nem um branch com commits que ainda não estão na base.
- O turno em andamento nunca é interrompido pelo limite de cota.
- Textos automáticos para os agentes em inglês. A UI em pt-BR.
- Seguir os padrões de `leadQueue.ts` (estado em settings), `duplicateTeam.ts` (criar times), `daemonBridge.ts` `pickFolder` (diálogos nativos), `smoke-package.mjs` (rodar a cópia fora do repo) e `perf-panes.mjs` (scripts de medição).
- As migrações são append-only: a v4 é nova e nunca edita v1–v3.
- O E2E e o smoke só matam os PIDs que eles mesmos criaram.
- Commits em Conventional Commits, **sem** Co-Authored-By. Parar ao fim de cada fase e esperar a revisão.
