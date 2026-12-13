# Spec: Quadro 0.10 — time guiado pelos 8 pilares

> Baseada em `docs/features/004-time-guiado/PRD.md` · Data: 2026-12-13 · Status: rascunho para revisão do Bruno

## Overview
Oito módulos (G1–G8 do PRD) sobre o Quadro 0.9.0 (`8935df7`), entregues em 8 fases na ordem de entrega do PRD. Release única: **0.10.0** no fim da Fase 8. Nenhuma lib nova.

Toda regra que decide (paralelismo, orçamento, segredo, estado dos critérios, vencimento da revisão) roda no daemon; o prompt só explica (RNF1). Ficha, memória ou contador inválidos nunca travam o time: o daemon ignora o dado inválido, registra `log.warn` e segue como na 0.9 (RNF5).

## Decisões que fecham pontos abertos do PRD
As 13 dúvidas do PRD seguem a recomendação escrita nele. Além delas:

| Ponto | Decisão |
|---|---|
| Onde a ficha entra no líder | Hook novo `AgentManagerDeps.decorateSend(paneId, text)`: para um líder com ficha ainda não entregue (hash diferente de `team.charter.sent.<id>`), o texto que vai ao CLI ganha o bloco "Team charter" na frente. O item `user` do transcript guarda só o texto original. Cobre mensagem do Bruno, do Coordenador, da fila e do modelo de time num ponto só. |
| Ficha editada | `team.setCharter` com o líder ocioso e já rodando → mensagem automática "[Quadro] Team charter updated" na hora. Ocupado → fica pendente e sai no próximo `idle` (decisão 13). Líder parado → vai junto da próxima mensagem. |
| Teto de paralelismo sem ficha | O padrão 3 (decisão 7) vale para todo time, com ou sem ficha: é regra de operação, não da ficha. Mudança de comportamento registrada no README. |
| Isolamento automático sem ficha | Só com ficha (`limits.isolate`, padrão `auto`). Sem ficha, igual à 0.9. Projeto sem git no `auto` → não isola e o resultado diz `isolationSkipped`. |
| Tokens do Codex por turno | `thread/tokenUsage/updated` traz `total` (acumulado da thread) e `last` (última requisição). Tokens do turno = diferença de `total` entre o fim do turno anterior e o deste, com a fórmula do PRD (`inputTokens - cachedInputTokens + outputTokens`). |
| Tokens do Claude por turno | `usage` do `result` (spike do PRD não pôde ser rodado nesta máquina sem o CLI real: **pendente** conferir no Windows se o `usage` soma o turno inteiro). |
| Orçamento e espera | A espera por orçamento usa o `TeamHold` com `reason: 'budget'`; a reavaliação de cota nunca libera uma espera de orçamento. "Liberar +50%" soma 50% ao orçamento da tarefa atual e libera. |
| Segredo: liberar uma vez | A recusa guarda o hash SHA-256 do texto por painel que chamou (só memória do daemon, 10 min). `secrets.release` marca esse hash como liberado uma vez; o líder repete a mesma chamada e ela passa. Campos da ficha e da memória vindos da interface: recusa sem liberação (o Bruno corrige o texto). |
| Revisão sem ficha | Só times com ficha têm revisão (a cadência mora na ficha). |
| Critério de conferência marcado | Settings `team.checks.<leadId>` = `{ from, checked: string[] }` (texto do critério). Uma tarefa nova (novo `from`) zera as marcas. |
| "Pronto" no explorador | `TeamInfo.done` (todos os critérios de comando provados e os de conferência marcados) e o explorador mostra ✓ no time. |

## Fase 1: Ficha do time (G1)

### `src/shared/teamCharter.ts` (CRIAR)
- `CriterionSchema` (`command` com `expect: 'exit0'` | `check`), `RoleSpecSchema`, `TeamCharterSchema` versão 1 com os limites do PRD (meta 2.000, 10 critérios, 15 "não fazer", 8 papéis, `maxParallel` 1–10 padrão 3, `isolate` padrão `auto`, revisão 10 tarefas/14 dias).
- `renderCharter(charter): string` (puro, inglês): bloco "## Team charter" com meta, critérios, não fazer, entrega, topologia e papéis.
- `charterHash(charter)` (para saber se a versão já foi entregue).
- `renderWorkerPreamble({ role?, dont, memory?, handoff })` ≤ 6 KB (RNF3), cortando memória primeiro.

### `src/daemon/orchestration/charters.ts` (CRIAR)
- `readCharter(store, leadId)` (inválido → `undefined` + aviso), `Charters` com `get`, `set` (valida, varre segredos, grava `team.charter.<id>`, broadcast `team.charter`, entrega ou deixa pendente), `forget`, `decorate(paneId, text)` e `onAgentEvent` (entrega pendente no `idle`).

### Outros
- `AgentManager`: dep `decorateSend`.
- `TeamTemplateSchema.charter` opcional; `templateFromTeam`, `createFromTemplate` e `duplicateTeam` copiam a ficha.
- RPCs `team.getCharter`, `team.setCharter`; tópico `team.charter`.
- Tool do líder `get_team_charter`. `spawn_worker` ganha `roleId?` e `memory?` (a memória entra na Fase 7).
- Testes: `teamCharter.test.ts` (schema, render, preâmbulo ≤ 6 KB), `charters.test.ts` (decorar uma vez por versão, pendente no idle).

## Fase 2: Segredos fora do prompt (G7)
- `src/daemon/rules/secretScan.ts`: `secretScan(text): { kind, preview } | undefined` com os padrões do PRD; `preview` = 4 primeiros caracteres.
- `src/daemon/rules/secretGate.ts`: `SecretGate.check(callerPaneId, text)` lança `SecretError`; `release(paneId)`; eventos `secret.blocked`/`secret.released` sem o valor.
- Código `SECRET_IN_PROMPT` (orchestrator, coordinator tools, HTTP 422). `notify` com ação **Liberar só esta vez** (`secrets.release`).
- Aplicado em `spawn_worker`, `send_to_worker`, `create_team_lead`, `send_message`, ficha, `remember_fact`, `record_decision`.
- `masterPrompt` e `coordinatorPrompt`: credenciais por variável de ambiente ou arquivo ignorado pelo git.
- Testes: `secretScan.test.ts` (cada padrão, falsos positivos comuns), `secretGate.test.ts`.

## Fase 3: Configurador e chip dos pilares (G2)
- `src/shared/pillars.ts`: `suggestTopology(answers)` e `pillarStatus(charter, rules, team)` → 8 itens `ok|atenção|falta` + motivo; `pillarCount`.
- `src/renderer/team/TeamWizard.tsx` (5 passos) + `wizardModel.ts` (estado puro, testado). Entradas: menu do canvas **Novo time guiado**, botão **Ficha do time** no rodapé do líder, **Editar ficha** nos modelos.
- `TeamInfo.pillars` e chip "Pilares N de 8" no rodapé; clique abre o configurador no primeiro pilar que falta.
- RPC `team.createGuided({ projectId, agent, model?, charter, prompt?, saveAs? })` e `team.setTemplateCharter`.

## Fase 4: Handoff contratado (G3)
- `src/daemon/orchestration/handoff.ts`: `HANDOFF_INSTRUCTION` e `parseHandoff(lastText)` (inglês e português, tolerante a caixa e espaços).
- `spawn_worker` sempre antepõe o preâmbulo (handoff; com `roleId`, contrato e "não fazer").
- `workerResult`: `handoff` ou `handoffMissing: true`; `contractOutput` quando o worker tem papel. Papel guardado em `AgentConfig.roleId`.
- Evento `handoff` na linha do tempo; chip do status no cabeçalho do worker.

## Fase 5: Critérios de pronto no recibo (G4)
- `src/daemon/receipts/criteria.ts`: `criteriaState(criteria, commands, suspicious, checked)` (puro).
- `Receipts.write` recebe os critérios da ficha; com critérios o recibo sai mesmo sem comandos. Evento `receipt` ganha `criteria`.
- RPC `team.checkCriterion`; evento `criterion.checked`; tool `check_done`; `TeamInfo.done`.

## Fase 6: Paralelismo, isolamento automático, tokens e orçamento (G6)
- `PARALLEL_CAP` em `spawn_worker` e `send_to_worker`.
- Isolamento automático conforme `limits.isolate`.
- `src/daemon/usage/taskTokens.ts`: `turnTokens(agent, usage, prev)` (puro) e `TaskTokens` (janela = turno do líder; soma líder e workers; evento `task.tokens`; aviso em 80%; espera em 100%).
- `TeamHold.reason`; `TeamLimitGuard.holdBudget/releaseBudget`; RPC `team.releaseBudget`; rodapé "Tarefa: X de Y tokens".

## Fase 7: Memória do projeto (G5)
- Migração v9: tabela `project_memory`. `src/daemon/store/repos/memoryRepo.ts` (50 fatos/8 KB, 500 decisões).
- Tools `remember_fact`, `record_decision`, `read_project_memory` (líder e Coordenador).
- Preâmbulo do worker conforme `charter.memory` ou `spawn_worker.memory`.
- RPCs `memory.get/updateFact/deleteFact/exportPreview/exportSave`; seção "Memória do projeto" nas Configurações; evento `decision`.

## Fase 8: Revisão periódica e release (G8)
- `src/daemon/orchestration/teamReview.ts`: `teamReview(events, budget)` puro com as sugestões do PRD; `TeamReviews` conta tarefas e vence por tarefas ou dias.
- Evento de agente `team.review` (item no transcript) + `notify`; RPC `team.markReviewed({ paneId, note? })`.
- Versão 0.10.0, README, `docs/progress.md`.

## Verificação (cada fase)
- `npm run typecheck` e `npx vitest run` sem falha nova (no Linux da nuvem, 10 testes já falham na `main` por caminho Windows, `gh.exe` e caixa de letra; ficam de fora da conta).
- `npm run build` no fim.

## Notas de implementação
- Fase 1: a marca de entrega da ficha guarda `hash|CLI`; trocar a CLI do líder reenvia a ficha.
- Fase 3: "Salvar como modelo" precisa de um líder de verdade (o modelo copia CLI, modo e briefing dele), então o configurador oferece **Criar time** e **Criar e salvar modelo**. Para um modelo que já existe, **Editar ficha** na lista de modelos.
- Fase 3: `team.createGuided` e `team.setTemplateCharter` recusam ficha ou primeira mensagem com segredo (sem liberação: o texto é do próprio formulário).
- Fase 6: o teto de paralelismo conta os workers do líder em `starting`, `working` ou `awaiting_approval`; em `send_to_worker` o próprio worker que recebe a mensagem fica de fora da conta. O isolamento pedido pela ficha (não pelo líder) nunca trava o worker: sem git ou sem commits ele roda na pasta do projeto e o resultado traz `isolationSkipped`.
- Fase 6: tokens de um worker contam na tarefa ativa do líder; um turno de worker que termina depois do fim do turno do líder não entra em nenhuma tarefa. No Codex, o primeiro turno visto depois que o daemon sobe conta só a última requisição (`last`), porque o total anterior da thread não é conhecido.
- Fase 6: a espera por orçamento fica até o Bruno liberar ("Liberar +50%" no aviso ou na faixa do time), mesmo depois do fim da tarefa. Tirar o limite de cota não solta uma espera de orçamento.
- Fase 7: sem ficha, o worker recebe a memória como `facts+decisions` (com a memória vazia nada muda em relação à 0.9). Campos editados nas Configurações passam pelo `secretScan` e recusam sem liberação; as tools passam pelo mesmo bloqueio com "Liberar só esta vez".
- Fase 7: "Gravar em .quadro/memoria.md" mostra o arquivo inteiro antes e só grava no "Gravar" da prévia (o mesmo cuidado de `rules.save`). O arquivo é só uma cópia; a fonte continua no banco.
- Fase 8: a revisão não virou um tipo novo de item no transcript. Ela chega como aviso do Quadro no transcript do líder ("🔎 Revisão do time: …") mais `notify`, e o rodapé do líder ganha o chip **Revisar o time** com o resumo, as sugestões e um campo de nota. "Marcar como revisado" grava a nota como decisão na memória do projeto (fonte "revisão do time"), registra `team.reviewed` e zera a contagem de tarefas e o placar de critérios. As sugestões vêm de regras fixas (sem IA), contadas desde a última revisão.
