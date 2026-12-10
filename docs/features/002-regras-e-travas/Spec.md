# Spec: Quadro 0.8 — regras e travas para os times de agentes

> Baseada em `docs/features/002-regras-e-travas/PRD.md` · Data: 2026-12-10 · Status: rascunho

## Overview
Seis módulos sobre o Quadro 0.7.5 (`2f06520`), entregues em 7 fases: teto de correções por worker (M1), função do worker (M2), regras em três camadas (M6), trava e flagrante nos caminhos protegidos (M3), recibo de comandos no resumo do líder (M4) e alarme de ausência (M5). Toda decisão é aplicada pelo daemon ou pelos flags dos CLIs, nunca só pelo prompt. Release única: **0.8.0** no fim da Fase 7.

## Spikes executados (2026-12-10)
Base: Claude Code 2.1.341, Codex 0.170.0, Node 24.13.0. Pasta de teste: repositório git descartável no scratchpad.

| Spike | Resultado | Efeito na Spec |
|---|---|---|
| `--disallowedTools=Edit(/tests/**)` e `Edit(/CLAUDE.md)` no `claude -p`, modo `auto` | `Edit` em `tests/a.test.ts` e em `CLAUDE.md` recusados; `src/b.ts` editado. O agente não tentou contornar. | Confirma a decisão 1 do PRD. |
| O mesmo em `bypassPermissions` | Mesmo resultado: a negação vale em bypass. | A trava do Claude vale nos 4 modos. |
| `Write` de arquivo novo em `tests/` | Recusado pela mesma regra `Edit(...)`. | Uma regra `Edit(<glob>)` por glob cobre Edit, MultiEdit e Write. |
| `echo hi > tests/redir.txt` pelo Bash | Recusado: `Permission to use Bash with command ... has been denied.` | Redirecionamento simples também é barrado. Script que abre o arquivo sozinho continua passando (o flagrante cobre). |
| Texto da recusa | Edit/Write: `<tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>` (`is_error: true`). Bash: `Permission to use Bash with command <cmd> has been denied.` | `isDenialText` reconhece os dois (regex nas Fixtures da Fase 4). |
| Código de saída no Bash do Claude | Comando que sai com 3: `tool_result` com `is_error: true` e texto `Exit code 3\nout`. Saída 0: `is_error: false`, sem a linha. | `parseClaudeExitCode`: `/^Exit code (\d+)\n?/` → número; sem a linha e `ok` → 0; senão `undefined` (ok/erro). |
| `--permission-mode plan` no `-p` | Não editou o projeto. O `ExitPlanMode` não existe no `-p` (não trava esperando aprovação). **Gravou um plano em `~/.claude/plans/`** (fora do projeto). | Revisor/investigador Claude em `plan` serve. O prompt da função pede a resposta direto no texto, sem plano. A escrita em `~/.claude/plans` é aceita (fora do repo). |
| `codex exec -s read-only` | Não editou; o comando `node -e "process.exit(3)"` rodou e o Codex viu o código 3. | Revisor/investigador Codex usa `sandbox: 'read-only'` + `approvalPolicy: 'never'`. Comandos de leitura funcionam. |
| `path.matchesGlob` (Node 24.13) | Funciona sem aviso de experimental. Aceita `\` em `path.win32`. **Diferencia maiúsculas mesmo em win32** (`Tests/x.ts` não casa `**/tests/**`). Padrão sem `**/` casa só na raiz. | Sem lib nova. `matchesProtected` normaliza caminho e glob para `/` + minúsculas antes de casar (RNF2). Os padrões de `CLAUDE.md`/`AGENTS.md` viram `**/CLAUDE.md` e `**/AGENTS.md`. |

**Fica para a Fase 4 (spike curto, registrar no progress):** (a) `Edit(/<glob>)` quando o `cwd` do Claude é uma subpasta do repositório (projeto em subpasta, worktree com `subdir`) — se o `/` ancorar na raiz do git e não no `cwd`, prefixar o `subdir` no glob; (b) `Edit(/**/*.test.*)` com `**` no início; (c) maiúsculas no Windows (`Tests/x.test.ts`). Se (c) diferenciar, o flagrante da Fase 5 cobre e o texto fica no Guia.

## Decisões que fecham pontos abertos do PRD
| Ponto | Decisão |
|---|---|
| Formato das regras | Grupos nomeados de caminhos (`testes`, `ci`, `instrucoes`, `quadro`) para o aviso dizer "regra *testes*". Formato em `RulesFileSchema` (Fase 1). |
| Âncora dos globs | Relativos à raiz do projeto (`project.path`), que no worker isolado é `worktree.path/subdir` (o `agentCwd`). No Claude viram `Edit(/<glob>)`. |
| `.quadro/**` | Sempre protegido. O grupo `quadro` não sai nem pelo arquivo nem pelo ajuste do time (só a liberação pontual do Bruno). |
| Quando o worker fica "no teto" | Só depois de uma recusa (`capped = true`). Um worker com exatamente N correções que terminou bem pode ser fechado normalmente. `close_worker` é recusado só com `capped`. |
| A primeira instrução conta? | Não. O `spawn_worker` zera o contador; cada `send_to_worker` aceito soma 1. |
| Persistência do contador | `settings` `worker.retries.<paneId>` = `{count, capped}`. Sobrevive a reinício do daemon; apagado ao fechar o painel. |
| "Liberar mais N" | Pela faixa no painel do worker (botão) e pelo aviso dentro do app (botão no notice). O toast do Windows só foca o painel (não há ação no toast). |
| Liberar caminho no Claude | Grava o nome da regra em `config.releasedRules` do worker. Ocioso: reinicia já com `--resume`. Ocupado: reinicia quando o turno acabar. Vale até o painel fechar. |
| Agy no modo `auto`/`ask`/`acceptEdits` | Edição em caminho protegido vira aprovação "Bloqueado pela regra *X*. Liberar?" (a aprovação nativa do agy). `allow` libera a regra no worker até fechar. Em `bypass` só flagra. |
| Codex | Só flagra (o `workspace-write` não pede aprovação para editar dentro da pasta). |
| Comandos no recibo | Ferramentas de shell: Claude `Bash`, Codex `shell` (`commandExecution`), agy `execute`/`input.command`. `tool.end` ganha `exitCode` opcional. |
| Onde o recibo fica | Item `receipt` no transcript do líder, gravado logo depois do `turn.end` do líder. Persistido e pesquisável como o resto. |
| Janela do recibo | Do `status: working` ao `turn.end` do líder: comandos do próprio líder e dos workers dele que **começaram** nessa janela. Limite 50 comandos e 32 KB por recibo; cauda de 20 linhas / 2 KB por comando. |
| "Verde suspeito" | Algum worker do time (ou o líder) teve flagrante de caminho protegido dentro da janela. |
| Regras sugeridas | Na criação do primeiro líder num projeto sem `.quadro/regras.json` e sem regras no banco, o daemon detecta e guarda um rascunho em `settings` `project.rulesDraft.<projectId>`, avisa por `notify` e não aplica nada até o Bruno confirmar. O padrão vale enquanto isso. |
| Libs | Nenhuma nova. Globs com `path.matchesGlob` do Node 24. |

## Formato do arquivo `.quadro/regras.json`
```json
{
  "version": 1,
  "retryCap": 3,
  "protected": [
    { "name": "testes", "paths": ["**/*.test.*", "**/*.spec.*", "**/tests/**", "**/__tests__/**", "**/*.tftest.hcl"] },
    { "name": "ci", "paths": [".github/workflows/**", "azure-pipelines.yml"] },
    { "name": "instrucoes", "paths": ["**/CLAUDE.md", "**/AGENTS.md"] }
  ],
  "testCommands": ["npm test"],
  "alarms": { "workerSilentMin": 10, "approvalWaitMin": 15 }
}
```
Todos os campos menos `version` são opcionais. Ausente = padrão. `protected` do projeto **substitui** os grupos de mesmo nome e acrescenta os novos; o grupo `quadro` (`.quadro/**`) é sempre somado. Arquivo de até 64 KB.

---

## Fase 1: Núcleo das regras e teto de correções (M1)

### `src/shared/rules.ts` (CRIAR)
- `RulesFileSchema` (zod, `.strict()`): `version: z.literal(1)`, `retryCap: int 1..20 opcional`, `protected: array({ name: string 1..40 [a-z0-9-_ ]i, paths: array(string 1..300).min(1).max(50) }).max(20) opcional`, `testCommands: array(string 1..300).max(20) opcional`, `alarms: { workerSilentMin: int 1..240, approvalWaitMin: int 1..240 } parcial opcional`.
- `TeamRulesSchema`: `{ retryCap?: int 1..20 }` (ajuste por time).
- `DEFAULT_RULES: EffectiveRules` com teto 3, os grupos `testes`, `ci`, `instrucoes` da seção acima (sem `*.tftest.hcl`, que vem da detecção) e `quadro: ['.quadro/**']`, alarmes 10/15.
- `type RuleSource = 'padrão' | 'projeto' | 'time'`; `EffectiveRules = { retryCap, protected: {name, paths, source}[], testCommands, alarms: {workerSilentMin, approvalWaitMin}, sources: { retryCap: RuleSource, alarms: RuleSource } }`.
- `resolveRules(project?: RulesFile, team?: TeamRules) → EffectiveRules` — pura; precedência time > projeto > padrão; sempre inclui `quadro`.
- `matchesProtected(relPath, groups) → { name } | undefined` — normaliza `\`→`/`, tira `./` e `/` iniciais, minúsculas no caminho e no glob, `path.posix.matchesGlob`.
- `ProtectedGroup`, `RulesFile`, `TeamRules` exportados.

### `src/shared/rules.test.ts` (CRIAR)
- Precedência das três camadas, `quadro` sempre presente, substituição por nome, `matchesProtected` com `\`, maiúsculas, raiz × subpasta, os 9 casos do spike.

### `src/daemon/orchestration/retryCap.ts` (CRIAR)
- `RetryState = { count: number; capped: boolean }`, guardado em `settings` `worker.retries.<paneId>`.
- Pura: `decideSend(state, cap) → { ok: true; next: RetryState } | { ok: false; next: RetryState }` (recusa quando `count >= cap`, e marca `capped`).
- `class RetryCap { constructor({ store, router, log, rulesFor(paneId) → EffectiveRules, recorder }) }`:
  - `reset(paneId)` (spawn), `beforeSend(worker) → void` (lança `OrchestratorError('RETRY_CAP', ...)` com "worker N recebeu X correções (teto Y); o usuário foi avisado e decide se libera mais"), `assertClosable(worker)`, `release(paneId)` (zera `count` e `capped`, grava `retry.released` na linha do tempo, broadcast `worker.guard`), `state(paneId)`, `forget(paneId)`.
  - Na primeira recusa: `notify` "Worker N chegou ao teto de Y correções. Liberar mais Y?" + `recordEvent(..., 'retry.capped')` + broadcast `worker.guard`. Recusas seguintes não repetem o aviso.
- `rulesFor` nesta fase devolve `resolveRules(undefined, undefined)`; a Fase 3 liga o arquivo e o time.

### `src/daemon/orchestration/retryCap.test.ts` (CRIAR)
- `decideSend` em 0..N+1, aviso único, `release` zera, persistência em settings falsa.

### `src/daemon/orchestration/orchestrator.ts` (MODIFICAR)
- `OrchestratorErrorCode` ganha `'RETRY_CAP'`. `OrchestratorDeps` ganha `retries?: RetryCap`.
- `spawnWorker`: depois de criar o painel, `retries.reset(pane.id)`.
- `sendToWorker`: `retries.beforeSend(w)` antes do teste de `isHeld` (mensagem retida também conta) e antes de `start`. O contador só soma quando a entrega (ou a retenção) deu certo.
- `closeWorker`: `retries.assertClosable(w)` no início.

### `src/daemon/orchestration/masterPrompt.ts` (MODIFICAR)
- Novo bloco "Correction rounds": cada `send_to_worker` conta como uma rodada; o teto vale por worker (o número vem no resultado de `spawn_worker` como `retryCap`); ao receber `RETRY_CAP`, chame `notify_user` com o que falta e termine o turno; não feche nem recrie o worker para contornar.

### `src/shared/types.ts` (MODIFICAR)
- `ProjectEventKindSchema` += `'retry.capped' | 'retry.released'`.

### `src/shared/protocol.ts` (MODIFICAR)
- Método `worker.guard` `{ paneId } → WorkerGuardSchema` e `worker.releaseRetry` `{ paneId } → WorkerGuardSchema`.
- `WorkerGuardSchema = { retry: { count, cap, capped }, releasedRules: string[], workerRole? }` (os dois últimos preenchidos nas Fases 2 e 4).
- Tópico `worker.guard: { projectId, paneId }`.
- O `notify` ganha `action?: { label: string; method: 'worker.releaseRetry'; paneId: string }` (opcional; o toast do Windows ignora).

### `src/daemon/handlers.ts` e `src/daemon/index.ts` (MODIFICAR)
- Instanciar `RetryCap` e passar ao `Orchestrator`. `onPaneClosed` chama `retries.forget(id)`.
- Registrar `worker.guard` e `worker.releaseRetry`.

### `src/renderer/panes/agent/WorkerGuardBanner.tsx` (CRIAR)
- Faixa no topo do painel do worker quando `retry.capped`: "Chegou ao teto de N correções." + botão **Liberar mais N** (`worker.releaseRetry`). Hook `useWorkerGuard(paneId)` recarrega no tópico `worker.guard` e na reconexão (mesmo padrão do `useTeam`).

### `src/renderer/panes/agent/AgentPane.tsx` (MODIFICAR)
- Renderiza `WorkerGuardBanner` para `role === 'worker'`.

### `src/renderer/state/store.ts` e o componente de avisos (MODIFICAR)
- `notices` aceitam `action`; o aviso mostra o botão, que chama o método e some.

### `src/renderer/timeline/timelineModel.ts` e `Timeline.tsx` (MODIFICAR)
- Rótulos "chegou ao teto de correções" / "correções liberadas"; ícones; entram no filtro "Retenção" (renomear o filtro para "Retenção e travas").

### `tests/orchestration.int.test.ts` (MODIFICAR)
- Com o `fake-claude`: 3 `send_to_worker` passam, o 4º devolve `RETRY_CAP`, `close_worker` recusado, `worker.releaseRetry` libera e o 5º passa; `notify` emitido uma vez.

### Verificação Fase 1
- [ ] `npm run typecheck` e `npm test` verdes; testes novos de `rules` e `retryCap`.
- [ ] `npm run test:int` verde com o cenário do teto.
- [ ] Linha do tempo mostra "chegou ao teto" e "liberadas".

---

## Fase 2: Função do worker (M2)

### `src/shared/types.ts` (MODIFICAR)
- `WorkerRoleSchema = z.enum(['implementer', 'reviewer', 'investigator'])`. `AgentConfigSchema` += `workerRole: WorkerRoleSchema.optional()` (ausente = `implementer`), `releasedRules: z.array(z.string().max(40)).max(20).optional()`.
- `isReadOnlyRole(role?) → boolean`.

### `src/shared/mcpSchemas.ts` (MODIFICAR)
- `spawn_worker` += `role: WorkerRoleSchema.default('implementer').describe('implementer edits; reviewer and investigator are read-only (cannot edit files) and must not run tests')`.

### `src/daemon/orchestration/orchestrator.ts` (MODIFICAR)
- `spawnWorker`: `role` ≠ `implementer` com `agent === 'antigravity'` → `fail('BAD_REQUEST', 'antigravity cannot run read-only workers yet; use claude or codex for reviewer/investigator')` antes de criar o painel. Grava `workerRole` na config. Para leitura só, o prompt recebe `readOnlyBriefing(role)` (texto fixo em inglês: leia o diff e o recibo, não rode testes, responda no texto, sem plano).
- `summary()` inclui `workerRole` (entra no `list_workers`/`list_panes`). Resultado do `spawn_worker` inclui `role` e `retryCap`.

### `src/daemon/harnesses/types.ts` (MODIFICAR)
- `StartOptions` += `readOnly?: boolean`.

### `src/daemon/agents/agentManager.ts` (MODIFICAR)
- `start` passa `readOnly: isReadOnlyRole(pane.config.workerRole)`.

### `src/daemon/harnesses/claude/claudeArgs.ts` (MODIFICAR)
- `readOnly` → `--permission-mode plan` no lugar do modo do líder.

### `src/daemon/harnesses/codex/codexArgs.ts` e `codexHarness.ts` (MODIFICAR)
- `codexPolicy(mode, readOnly)`: `readOnly` → `{ approvalPolicy: 'never', sandbox: 'read-only', autoAcceptEdits: false }`. O tipo `sandbox` aceita `'read-only'`.

### `src/daemon/harnesses/agy/agyHarness.ts` (MODIFICAR)
- `start` com `readOnly` lança erro (defesa em profundidade; o orquestrador já recusa).

### `src/daemon/orchestration/masterPrompt.ts` (MODIFICAR)
- Bloco "Worker roles": `implementer` (padrão) muda código; `reviewer` revisa num contexto limpo, sem editar nem rodar testes, a partir do diff e do recibo; `investigator` isola um erro ou pesquisa sem tocar em arquivos. Use reviewer de outro CLI para segunda opinião. Antigravity só como implementer.

### `src/shared/teamTemplates.ts`, `src/daemon/panes/teamTemplates.ts`, `src/daemon/panes/duplicateTeam.ts` (MODIFICAR)
- Worker do modelo += `workerRole` opcional; `templateFromTeam` grava; `spawnWorkers` aplica (agy com função de leitura no modelo → vira `implementer` e avisa no `notice`).

### `src/renderer/panes/agent/AgentChrome.tsx` e `src/renderer/sidebar/explorerModel.ts` (MODIFICAR)
- Chip no cabeçalho do worker: "implementa" / "revisa · só leitura" / "investiga · só leitura". O explorador mostra o mesmo rótulo curto.

### Testes
- `claudeArgs.test.ts`, `codexArgs.test.ts`: `readOnly` gera `plan` / `read-only` + `never`.
- `orchestration.int.test.ts`: `spawn_worker` com `role: 'reviewer'` em agy → `BAD_REQUEST`; em claude → args do fake contêm `--permission-mode plan`; `list_workers` traz `workerRole`.
- `teamTemplates.int.test.ts`: modelo salva e recria a função.

### Verificação Fase 2
- [ ] typecheck, unitários e integração verdes.
- [ ] Worker antigo sem `workerRole` sobe como hoje (teste de compatibilidade).

---

## Fase 3: Regras em três camadas (M6)

### `src/daemon/rules/rulesStore.ts` (CRIAR)
- `RULES_REL = '.quadro/regras.json'`, `RULES_MAX_BYTES = 64 * 1024`.
- `readProjectRules(projectPath) → { file?: RulesFile; error?: string; exists: boolean }` — lê até 64 KB, `JSON.parse` + `RulesFileSchema`; erro vira mensagem em português, nunca lança.
- `class RulesService { constructor({ store, router, log }) }`:
  - `forProject(projectId) → { rules: EffectiveRules; error?: string; storage: 'file' | 'db'; git: boolean }` — projeto em repositório git lê o arquivo (cache por `mtimeMs`); sem git lê `settings` `project.rules.<projectId>`.
  - `forPane(paneId) → EffectiveRules` — sobe até o líder (`teamOf`) e aplica `settings` `team.rules.<leadId>`.
  - `save(projectId, file)` — valida; com git grava `<projeto>/.quadro/regras.json` (cria a pasta, `JSON.stringify(..., 2)`, gravação atômica `.tmp` + `rename`); sem git grava em settings. Apaga o rascunho. Broadcast `rules.changed`.
  - `setTeamRules(leadId, TeamRules | null)`.
  - `ensureDraft(projectId)` — chamado ao criar um líder (`role: 'master'`): se não há arquivo, nem regras no banco, nem rascunho, nem `project.rulesSeen.<id>`, roda `detectRules` e grava o rascunho; `notify` "Sugeri regras para este projeto. Confira em Configurações › Regras do projeto."; marca `rulesSeen`.

### `src/daemon/rules/detectRules.ts` (CRIAR)
- `detectRules(projectPath) → { file: RulesFile; found: string[] }` — sem rede, lê só a raiz e até 2 níveis (limite de 2000 entradas, ignora `node_modules`, `.git`, `.quadro-worktrees`):
  - `package.json` → `scripts.test` vira `testCommands: ['npm test']` (ou `pnpm`/`yarn` pelo lockfile).
  - `*.tftest.hcl` → acrescenta `**/*.tftest.hcl` em `testes` e `terraform test` nos comandos.
  - `pytest.ini` ou `[tool.pytest` no `pyproject.toml` → `**/test_*.py`, `**/*_test.py` e `pytest`.
  - `.github/workflows/` e `azure-pipelines.yml` → confirma o grupo `ci` (lista o que achou em `found`).
- Funções puras testáveis separadas da leitura de disco (`detectFromListing(entries, files)`).

### `src/daemon/rules/*.test.ts` (CRIAR)
- `detectFromListing` para Node, Terraform, Python, projeto vazio; `readProjectRules` com JSON inválido, schema inválido, arquivo grande; `RulesService` com e sem git (pasta temporária).

### `src/shared/protocol.ts` (MODIFICAR)
- `rules.get { projectId } → { effective: EffectiveRules; storage; git; error?; draft?: { file, found } }`.
- `rules.save { projectId, file: RulesFileSchema } → mesmo resultado`.
- `rules.discardDraft { projectId }`.
- `team.setRules { paneId, rules: TeamRulesSchema.nullable() } → TeamInfo`; `TeamInfoSchema` += `retryCap: { value, source }`.
- Tópico `rules.changed { projectId }`.

### `src/daemon/orchestration/retryCap.ts` (MODIFICAR)
- `rulesFor` passa a ser `rulesService.forPane`.

### `src/daemon/handlers.ts` / `index.ts` (MODIFICAR)
- Instanciar `RulesService`; `ensureDraft` no `pane.created` de líder (mesmo `router.tap` do recorder); handlers acima.

### `src/renderer/settings/sections.ts` (MODIFICAR) e `src/renderer/settings/RulesSection.tsx` (CRIAR)
- Seção `rules`: "Regras do projeto", subtítulo "Teto de correções, caminhos protegidos e alarmes do projeto ativo."
- Mostra as regras efetivas com a origem de cada uma (chip padrão / projeto / time), o erro do arquivo quando houver ("Arquivo inválido: usando o padrão"), e o rascunho detectado com o que foi achado.
- Edição simples: número do teto, minutos dos dois alarmes, cada grupo como lista de caminhos (uma por linha) e comandos de teste. O grupo `quadro` aparece travado.
- Botões: **Gravar `.quadro/regras.json`** (com git) ou **Salvar no Quadro** (sem git), **Descartar sugestão**. Aviso fixo sem git: "Sem git não há diff: as edições protegidas só são barradas no Claude, sem flagrante nem 'verde suspeito'."
- Validação no renderer com o mesmo `RulesFileSchema`.

### `src/renderer/panes/agent/TeamLimitControl.tsx` (MODIFICAR) ou `TeamRulesControl.tsx` (CRIAR)
- No rodapé do líder, ao lado do limite de cota: "Teto: 3 correções" com menu 1–10 e "usar o do projeto". Chama `team.setRules`.

### `src/shared/teamTemplates.ts` e `src/daemon/panes/teamTemplates.ts` (MODIFICAR)
- Modelo += `rules?: TeamRulesSchema`; `templateFromTeam` grava, `createFromTemplate` aplica com `setTeamRules`.

### Verificação Fase 3
- [ ] Unitários e integração verdes.
- [ ] Abrir um projeto novo e criar um líder gera o rascunho e um aviso; o arquivo só aparece depois de "Gravar".
- [ ] `regras.json` inválido: a seção mostra o erro e o time continua com o padrão.

---

## Fase 4: Trava antes da edição — Claude e Antigravity (M3)

**Primeiro, o spike curto** da seção de spikes (subpasta, `**` no início, maiúsculas). Registrar no `progress.md` e, se preciso, corrigir `claudeDenyRules` antes do resto.

### `src/daemon/harnesses/types.ts` (MODIFICAR)
- `StartOptions` += `protectedPaths?: { name: string; paths: string[] }[]` (só os grupos que valem para o painel, já sem os liberados).

### `src/daemon/agents/agentManager.ts` (MODIFICAR)
- Dep nova `protectedFor?: (paneId) => ProtectedGroup[]`. Em `start`, só para `role === 'worker'` com função `implementer`: grupos efetivos menos `config.releasedRules`.

### `src/daemon/harnesses/claude/claudeArgs.ts` (MODIFICAR)
- `claudeDenyRules(groups) → string[]` (pura): cada glob vira `--disallowedTools=Edit(/<glob>)` (forma `=`, uma por regra, como o `AskUserQuestion`).
- `isDenialText(text) → boolean` (pura): as duas frases do spike.

### `src/daemon/rules/guardMonitor.ts` (CRIAR)
- Escuta `agents.onEvent`. Guarda `itemId → { name, input }` dos `tool.start` (limite 200 por painel).
- Em `tool.end` com `ok: false`, ferramenta `Edit|MultiEdit|Write|NotebookEdit|Bash` e `isDenialText(output)`: tira o caminho do `input` (`file_path`/`notebook_path`, ou o alvo do redirecionamento no comando), resolve relativo ao `agentCwd`, acha o grupo com `matchesProtected` e emite no painel o evento `guard.block { rule, path }` (uma vez por regra e turno).
- `release(paneId, rule)`: acrescenta a regra em `config.releasedRules`, grava `rule.released` na linha do tempo, e reinicia o worker com `--resume` já (ocioso) ou no fim do turno (ocupado). Para o agy, a liberação vem pela aprovação e não reinicia.

### `src/shared/types.ts` (MODIFICAR)
- `AgentEventSchema` += `{ type: 'guard.block', rule, path }` e `{ type: 'guard.flag', rule, paths: string[] }` (o segundo usado na Fase 5). Ambos viram itens de transcript (`transcriptItem`).
- `ProjectEventKindSchema` += `'rule.blocked' | 'rule.flagged' | 'rule.released'`.

### `src/daemon/harnesses/agy/agyHarness.ts` (MODIFICAR)
- `protectedHit(p, opts) → { rule, path } | undefined` (pura): `toolCall.kind === 'edit'` ou `locations[].path`/`rawInput.path`; resolve relativo ao `cwd`.
- Em `onPermission`, antes do `autoAllows` e fora do `bypass`: com acerto, pede aprovação "Bloqueado pela regra *X*. Liberar?" com o caminho no detalhe. `allow` → libera a regra no harness até o fim da sessão e avisa o monitor (evento `guard.block` + `rule.released`).

### `src/shared/protocol.ts` (MODIFICAR)
- `worker.releaseRule { paneId, rule }` → `WorkerGuardSchema` (agora com `releasedRules`).

### `src/renderer/panes/agent/items/GuardItem.tsx` (CRIAR) e `transcriptModel.ts` (MODIFICAR)
- Item `guard.block`: "Bloqueado pela regra *testes*: `tests/billing.test.ts`" + botão **Liberar** (`worker.releaseRule`), que vira "Liberada" depois.

### Testes
- `claudeArgs.test.ts`: `claudeDenyRules`, `isDenialText` com os textos reais do spike (fixtures em `tests/fixtures/claude/denied-*.json`).
- `guardMonitor.test.ts`: sequência `tool.start`/`tool.end` negada → `guard.block`; negação fora de caminho protegido não dispara.
- `agyHarness.test.ts`: `protectedHit` com e sem `locations`.
- `fake-claude.mjs` passa a responder a uma instrução de teste com um `tool_result` negado; `agent.int.test.ts` confere args com `Edit(/…)`, o `guard.block` e o reinício com `--resume` sem a regra liberada.

### Verificação Fase 4
- [ ] Spike curto registrado no progress.
- [ ] Unitários e integração verdes.
- [ ] Revisor/investigador não recebem `Edit(...)` (já são só leitura); implementador recebe.

---

## Fase 5: Flagrante pelo diff no fim do turno (M3)

### `src/daemon/rules/flagTurn.ts` (CRIAR)
- `protectedChanges(files: DiffFile[], groups) → { rule, paths }[]` (pura).
- `class TurnFlags`: guarda por painel os flagrantes `{ ts, rule, paths }` (últimos 20), usado pelo recibo.

### `src/daemon/index.ts` (MODIFICAR)
- No listener de `turn.end`: **antes** de `snapshots.end`, guarda `snapshots.get(paneId)`; depois, em segundo plano, `changesFor(targetFor(project.path, worktree, snap))` com `summary` (só caminhos), cruza com os grupos do painel (implementador, menos liberados) e, com acerto, emite `guard.flag` no painel, grava `rule.flagged` e `TurnFlags.add`. Vale para os três CLIs (no Claude pega o que passou por script).
- Sem git: não faz nada (o `changesFor` volta `mode: 'none'`).

### `src/renderer/panes/agent/items/GuardItem.tsx` (MODIFICAR)
- Item `guard.flag`: "Editado apesar da regra *testes*:" + lista de arquivos, cada um com **Reverter** (`git.revertFile`, que já existe) e um **Manter** que só recolhe o item.

### Testes
- `flagTurn.test.ts`: `protectedChanges`.
- `changes.int.test.ts`: worker fake (Codex) edita `tests/x.test.ts` → `guard.flag` com o caminho; reverter restaura.

### Verificação Fase 5
- [ ] Unitários e integração verdes.
- [ ] Projeto sem git não gera flagrante nem erro no log.

---

## Fase 6: Recibo de comandos (M4)

### `src/shared/types.ts` (MODIFICAR)
- `tool.end` += `exitCode: z.number().int().optional()`.
- `ReceiptCommandSchema = { paneId, paneNumber, itemId, seq?, command (≤ 2 KB), ok, exitCode?, durationMs, tail (≤ 2 KB), test: boolean }`.
- `AgentEventSchema` += `{ type: 'receipt', commands: ReceiptCommand[], failed: number, more: number, suspicious?: { rule, paths, paneNumber }[] }`, persistido como item `receipt`.

### `src/daemon/harnesses/claude/claudeEvents.ts` (MODIFICAR)
- `parseClaudeExitCode(text, isError) → number | undefined` (pura, formato do spike); só para `tool_use` de nome `Bash` (o estado guarda os ids de Bash abertos).

### `src/daemon/harnesses/codex/mapEvents.ts` (MODIFICAR)
- `toolEnd` de `commandExecution` inclui `exitCode` quando vier.

### `src/daemon/harnesses/agy/mapUpdates.ts` (MODIFICAR)
- Sem código de saída: só `ok`.

### `src/daemon/receipts/commandLog.ts` (CRIAR)
- `isCommandTool(name, input) → string | undefined` (pura): `Bash` → `input.command`; `shell` → `input.command`; `execute` ou `input.command` string no agy.
- `class CommandLog`: escuta eventos; abre o comando no `tool.start`, fecha no `tool.end` com duração, `ok`, `exitCode`, `tail` = últimas 20 linhas e 2 KB da saída, e o `seq` do item. Por painel, guarda os últimos 200 comandos. `AgentManager.onEvent` passa a entregar o `seq` como 3º argumento (mudança pequena em `handleEvent`).
- `teamWindow(leadId, from, to) → ReceiptCommand[]` — comandos do líder e dos workers dele que começaram em `[from, to]`, limite 50 / 32 KB, marcando `test` pelos `testCommands` das regras (prefixo).
- `lastTurn(paneId) → ReceiptCommand[]` — do último turno de um worker (limite 20 / 16 KB).

### `src/daemon/receipts/receipts.ts` (CRIAR)
- Marca o início do turno do líder (`status: working` sem turno aberto). No `turn.end` do líder, monta o evento `receipt` com `CommandLog.teamWindow` + `TurnFlags` do time na janela e emite no painel do líder (só quando há comando ou flagrante). Não atrasa o `turn.end`: roda em `setImmediate`.

### `src/daemon/orchestration/orchestrator.ts` (MODIFICAR)
- `workerResult` += `commands: commandLog.lastTurn(id)` e `protectedEdits` do último turno (de `TurnFlags`).
- `masterPrompt`: "When you report tests or builds, cite the commands from wait results (command and exit code); never summarize results you did not see."

### `src/renderer/panes/agent/items/Receipt.tsx` (CRIAR) e `transcriptModel.ts` (MODIFICAR)
- Linha recolhida abaixo da resposta: "Recibo: 3 comandos, 1 falhou" e, se houver, chip vermelho **verde suspeito**. Aberta: lista `npm test · saída 0 · worker 7 · 12 s` + cauda em bloco de código. Clicar foca o painel do worker e rola até o `seq` (mesma navegação da busca global).

### `src/shared/exportMarkdown.ts` (MODIFICAR)
- O recibo entra na exportação como lista.

### Testes
- `claudeEvents.test.ts` (`parseClaudeExitCode` com fixtures do spike), `mapEvents.test.ts` (`exitCode`), `commandLog.test.ts` (janela, limites, `test`), `receipts.test.ts` (com e sem flagrante).
- `orchestration.int.test.ts`: `wait_for_worker` devolve `commands`; o líder recebe o item `receipt`.

### Verificação Fase 6
- [ ] Unitários e integração verdes.
- [ ] Turno sem comando não gera recibo.

---

## Fase 7: Alarme de ausência (M5) e release 0.8.0

### `src/daemon/receipts/absence.ts` (CRIAR)
- `dueAlarms(state, now, cfg) → Alarm[]` (pura). Estado por painel: `lastEventAt`, `status`, `approvalsSince: Map<approvalId, ts>`, `fired: Set<string>`.
  - `worker.silent`: worker (`role: 'worker'`) com status `working` e sem evento há ≥ `workerSilentMin`.
  - `approval.waiting`: aprovação pendente há ≥ `approvalWaitMin` (qualquer painel de agente).
  - Um aviso por ocorrência: chave `silent:<lastEventAt>` / `approval:<approvalId>`.
- `class AbsenceWatch`: escuta eventos, `setInterval` de 30 s (`unref`), lê os minutos de `rulesService.forPane`, dispara `notify` ("Worker 7 está há 10 min sem saída." / "#3 espera sua aprovação há 15 min.") e grava `alarm` na linha do tempo. `forget(paneId)`.

### `src/shared/types.ts` (MODIFICAR)
- `ProjectEventKindSchema` += `'alarm'`.

### `src/daemon/index.ts` (MODIFICAR)
- Instanciar e parar no `shutdown`; `forget` no `onPaneClosed`.

### Docs e versão (MODIFICAR)
- `package.json` → `0.8.0`; `docs/Guia-de-Uso.md` ganha "Regras e travas" (teto, funções, caminhos protegidos, recibo, alarmes, `.quadro/regras.json`); `docs/progress.md`; `README` se listar recursos.

### Testes
- `absence.test.ts` com relógio falso: dispara uma vez, não repete, volta a armar depois de um evento novo, aprovação resolvida não dispara.

### Verificação Fase 7
- [ ] typecheck, `npm test`, `npm run test:int` e o E2E verdes.
- [ ] `npm run package` gera o instalador 0.8.0.

---

## Testes (resumo)
- [ ] Unitário: `rules`, `retryCap`, `detectRules`, `rulesStore`, `claudeArgs` (deny/denial), `guardMonitor`, `agy protectedHit`, `flagTurn`, `parseClaudeExitCode`, `mapEvents exitCode`, `commandLog`, `receipts`, `absence`.
- [ ] Integração (CLIs falsos): teto e liberação, função do worker, trava do Claude com reinício, flagrante e reverter, recibo no `wait_for_*` e no líder.

## Ordem de implementação
1. Fase 1 (núcleo + M1) → 2. Fase 2 (M2) → 3. Fase 3 (M6) → 4. Fase 4 (M3 trava) → 5. Fase 5 (M3 flagrante) → 6. Fase 6 (M4) → 7. Fase 7 (M5 + release).

## Notas / Não fazer
- Nenhuma lib nova (globs pelo `path.matchesGlob`; zod já existe).
- Não usar hook `PreToolUse` nesta versão (decisão 1 do PRD).
- Não recusar Codex/agy em `bypass` por causa de regras (decisão 2): só flagrar.
- O Quadro só grava `.quadro/regras.json` quando o Bruno clica em "Gravar". Nunca faz commit nem merge.
- Toda leitura nova é limitada: recibo (50 cmds / 32 KB), cauda (20 linhas / 2 KB), arquivo de regras (64 KB), detecção (2000 entradas, 2 níveis).
- Seguir os padrões de `teamLimits.ts` (settings + broadcast + hook no renderer), `riskyCommand.ts` (regra pura com motivo em português) e `pendingConfig.ts` (mudança aplicada no fim do turno).
- `AgentConfig.role` continua sendo o papel no time; a função do worker é `workerRole`.
- Código e prompts em inglês; textos da UI e avisos em português.
- Terminais (PTY) ficam fora do recibo e do alarme.
