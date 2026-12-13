# PRD: Quadro 0.10 — time guiado pelos 8 pilares

> Data: 2026-12-13 · Status: rascunho · Caminho sugerido no repo: `docs/features/004-time-guiado/PRD.md`
> Base: código do Quadro 0.9.0 (commit `8935df7`, 10/12/2026), PRD 0.8 "regras e travas" (`docs/features/002-regras-e-travas/`, já implementado), PRD 0.9 "contexto enxuto" (`docs/features/003-contexto-enxuto/`, já implementado) e o mapa mental "Equipe de agentes" com 8 pilares.
> Este PRD não repete o 0.8 nem o 0.9: usa o que eles entregaram (teto de correções, função do worker, caminhos protegidos, recibo, alarme, regras em três camadas, contexto enxuto, leituras de 16 KB, medidor de contexto) e cobre só o que falta.

## 1. Problema

As travas do 0.8 e o contexto enxuto do 0.9 já estão no código. O que falta é o que vem antes e entre as travas:

1. **O time nasce sem meta.** O líder recebe um prompt livre. Não há critério de pronto, lista do que não fazer nem formato da entrega. Cada time novo exige escrever tudo de novo.
2. **A topologia é improvisada.** O líder decide quantos workers abre e como os liga. Nada sugere começar com um, nada limita quantos rodam ao mesmo tempo.
3. **O handoff é texto livre.** O `wait_*` devolve a última mensagem do worker. Status, decisões e dúvidas ficam escondidos no meio do texto, e o líder resume de memória.
4. **Nada guarda decisões.** Uma decisão tomada hoje some quando a conversa é limpa. O próximo time não sabe dela e o Bruno repete.
5. **"Pronto" é a palavra do líder.** O recibo mostra os comandos, mas não diz se o critério de pronto foi provado.
6. **Custo invisível por tarefa.** Há medidor de cota por CLI e de contexto por painel, mas não quanto uma tarefa gastou nem um teto por tarefa.
7. **Segredo no prompt passa direto.** Uma senha colada numa instrução vai para o worker e fica no transcript.
8. **Ninguém revisa o time.** Os dados existem na linha do tempo (teto batido, travas, alarmes), mas nada os junta para o Bruno ajustar o time.

Hoje, para ter os 8 pilares, o Bruno precisa lembrar de todos e escrever cada um no prompt. A 0.10 faz o Quadro perguntar, sugerir e aplicar.

## 2. Mapa dos 8 pilares

| Pilar | O que o Quadro já tem (0.9.0, incluindo 0.8) | O que falta (esta versão) |
|---|---|---|
| 1. Objetivo e brief | Biblioteca de prompts, `team.create` com prompt, `briefing` salvo por worker, `masterPrompt` pede tarefa autocontida | Ficha do time com meta, critério de pronto, não fazer e formato da entrega (G1, G2) |
| 2. Papéis e topologia | Líder + workers, `workerRole` implementador/revisor/investigador, modelos de time, duplicar time | Topologia escolhida e sugerida por regra, papéis com contrato na ficha (G1, G2) |
| 3. Contratos e handoff | `wait_*` devolve `lastText`, `commands` e `protectedEdits` | Contrato de entrada e saída por papel e handoff estruturado lido pelo daemon (G3) |
| 4. Contexto e memória | Worker enxuto, leituras de 16 KB, medidor de contexto, histórico do Coordenador, linha do tempo | Memória de fatos e log de decisões do projeto, com política de quem vê o quê (G5) |
| 5. Isolamento e permissões | Worktree por worker, revisor e investigador só leitura, caminhos protegidos, modos de permissão, `riskyCommand` | Segredos fora do prompt (G7) e isolamento automático do 2º implementador (G6) |
| 6. Verificação | Teto de 3 correções, revisor de outra CLI, recibo com código de saída, "verde suspeito", `testCommands` | Critério de pronto conferido pelo recibo: o LLM propõe, a regra decide (G4) |
| 7. Operação | Limite de cota por time, medidor de uso por CLI e de contexto por painel, alarme de ausência, retomada | Tokens por tarefa, orçamento por tarefa e teto de workers em paralelo (G6) |
| 8. Humano no comando | Aprovações, Quadro nunca faz merge, teto chama o Bruno, liberações na linha do tempo | Revisão periódica do time com dados e sugestões por regra (G8) |

## 3. Objetivo e resultado esperado

- Montar um time com os 8 pilares preenchidos leva menos de 2 minutos, sem escrever prompt longo: o configurador pergunta, sugere e deixa o padrão pronto.
- Todo líder mostra no rodapé o chip "Pilares N de 8", com o que falta e um clique para completar.
- Cada worker devolve um handoff com status, entregue, decisões e dúvidas, e o líder recebe isso estruturado no `wait_*`.
- O recibo do líder diz quais critérios de pronto foram provados por comando, quais falharam e quais o Bruno precisa conferir.
- Decisões gravadas ficam no log do projeto e o próximo time lê sem o Bruno repetir.
- O rodapé do líder mostra os tokens da tarefa. No orçamento, o time pausa como já pausa pela cota.
- Um segredo numa instrução é recusado antes de chegar ao worker.
- A cada 10 tarefas ou 14 dias, aparece uma revisão do time com números da linha do tempo.

## 4. Usuários e cenários de uso

- **Bruno (único usuário)**, Windows 11.
  - Clica com o botão direito no canvas → **Novo time guiado**. No passo 1 escreve a meta "trocar o login por OAuth" e o configurador sugere critérios a partir das regras do projeto: "`npm test` sai com 0" (comando) e ele acrescenta "login com conta Google funciona" (conferência dele).
  - No passo 3 responde três perguntas (muda código? partes independentes? quer segunda opinião?). O Quadro sugere "implementador + revisor de outra CLI" e mostra o porquê. Ele aceita e salva também como modelo "Feature com revisão".
  - O implementador termina e o líder recebe `handoff: { status: "partial", questions: ["usar PKCE?"] }`. O líder responde a dúvida em vez de mandar refazer.
  - Na resposta final, o recibo mostra "Critérios: 1 de 2 provado (`npm test` · saída 0) · 1 para você conferir". Ele marca a caixa depois de testar o login.
  - O líder grava a decisão "PKCE obrigatório, porque o app é desktop". Uma semana depois, outro time do mesmo projeto já sobe sabendo disso.
  - Cola sem querer uma connection string do Azure numa instrução. O `send_to_worker` é recusado e aparece "Parece um segredo (AccountKey). Liberar só esta vez?".
  - Depois de 10 tarefas, aparece no líder o cartão "Revisar o time": o implementador Codex bateu o teto 3 vezes e 4 handoffs vieram sem dúvidas preenchidas. A sugestão é dividir as tarefas desse worker. Ele marca "revisado" e grava uma nota no log.

## 5. Escopo

### Dentro

**G1. Ficha do time (`TeamCharter`)**
- Schema novo em `src/shared/teamCharter.ts` (zod, versão 1):
  - `goal` (meta, até 2.000 caracteres);
  - `done`: até 10 critérios, cada um `{ kind: 'command', command, expect: 'exit0' }` ou `{ kind: 'check', text }`;
  - `dont`: até 15 itens do que não fazer;
  - `deliverable`: formato da entrega (ex.: "PR descrito + resumo de 5 linhas");
  - `topology`: `single` | `sequence` | `parallel` | `review`;
  - `roles`: até 8 papéis `{ id, title, workerRole, agent?, model?, input, output }` (contrato de entrada e saída de cada papel);
  - `memory`: `none` | `facts` | `facts+decisions` (o que os workers recebem, G5);
  - `limits`: `{ maxParallel (1 a 10, padrão 3), tokenBudget?, isolate: 'auto' | 'always' | 'never' }`;
  - `review`: `{ everyTasks (padrão 10), everyDays (padrão 14) }`.
- Guardada em settings `team.charter.<leadPaneId>` (mesmo padrão de `team.limit.*` em `teamLimits.ts`), no `TeamTemplateSchema` (campo `charter` opcional) e copiada por `duplicateTeam`.
- RPCs `team.getCharter` e `team.setCharter`; tópico `team.charter` para a UI recarregar.
- **Entra no líder pelo daemon, não pela memória do líder:** `renderCharter(charter)` (função pura) gera o bloco "Team charter". Ele vai no início da 1ª mensagem do time e, quando o Bruno edita a ficha, como mensagem automática (fila do `leadQueue` se o líder estiver ocupado, como o `lead.status`). Tool nova do líder `get_team_charter` para reler a qualquer momento, inclusive depois de "Limpar conversa".
- **Entra no worker pelo daemon:** `spawn_worker` ganha `roleId?`. Com ele, o daemon antepõe ao prompt o contrato do papel (entrada e saída), os itens de "não fazer" e a instrução de handoff (G3). Sem `roleId`, só a instrução de handoff.
- Ficha é opcional. Time sem ficha funciona como hoje.

**G2. Configurador guiado e checklist dos pilares**
- `src/renderer/team/TeamWizard.tsx`, em 5 passos, um pilar ou dois por passo:
  1. Meta e pronto (P1, P6): meta, critérios. Sugere critérios de comando a partir de `testCommands` das regras do projeto.
  2. Não fazer e entrega (P1): lista com sugestões fixas (não editar testes nem CI, que a 0.8 já trava; não fazer merge; não instalar dependência sem pedir) e o formato da entrega.
  3. Topologia e papéis (P2, P3): três perguntas sim/não; `suggestTopology(answers)` (função pura) devolve a topologia, os papéis sugeridos e o motivo. Na dúvida, `single` ("comece com 1, divida só se precisar"). O Bruno ajusta CLI, modelo e contrato de cada papel.
  4. Memória e limites (P4, P5, P7): política de memória, `maxParallel`, orçamento de tokens, isolamento.
  5. Revisão e salvar (P8): cadência da revisão; botões **Criar time**, **Salvar como modelo** ou os dois.
- Entradas: menu do canvas **Novo time guiado**, botão **Ficha do time** no rodapé do líder (ao lado de `TeamRulesControl`, edita a ficha de um time existente) e **Editar ficha** nos modelos de time (`TemplatesSection.tsx`).
- `pillarStatus(charter, rules, team)` (função pura em `src/shared/pillars.ts`): para cada pilar, `ok` | `atenção` | `falta` e o motivo. Exemplos: P5 `ok` se só há um implementador ou se os implementadores estão isolados; P6 `ok` se há ao menos um critério de comando ou um revisor; P7 `ok` se há orçamento. Os padrões da 0.8 contam (o teto e os caminhos protegidos já cobrem parte do P5 e do P6).
- Chip "Pilares N de 8" no rodapé do líder; clique abre o configurador no passo do primeiro pilar que falta.

**G3. Handoff contratado**
- O daemon anexa à 1ª instrução de todo worker um bloco fixo, em inglês como os outros prompts do Quadro, pedindo que a mensagem final termine com:
  ```
  ## Handoff
  Status: done | partial | blocked
  Delivered: <o que entregou, onde>
  Decisions:
  - <decisão e motivo>
  Questions:
  - <dúvida para o líder>
  ```
- `parseHandoff(lastText)` (função pura em `src/daemon/orchestration/handoff.ts`): tolerante a maiúsculas, espaços e rótulos em português (Status, Entregue, Decisões, Dúvidas). Devolve `{ status, delivered, decisions[], questions[] }` ou `undefined`.
- `wait_for_worker` e `wait_for_any` passam a devolver `handoff` ou `handoffMissing: true`. Com `roleId`, devolvem também `contractOutput` (o que o papel devia entregar), para o líder comparar.
- `masterPrompt`: sem handoff, pedir ao worker (conta como rodada, igual a qualquer `send_to_worker`); com `questions`, responder ou perguntar ao Bruno antes de mandar refazer; `status: blocked` vai para o resumo do líder.
- Evento novo na linha do tempo `handoff` (`status`, número de decisões e dúvidas) e chip do status no cabeçalho do worker.

**G4. Critérios de pronto no recibo**
- `Receipts.write` (`src/daemon/receipts/receipts.ts`) recebe os critérios da ficha. Para cada critério de comando, procura na janela do turno o último comando que casa (mesma regra de prefixo de `isTestCommand`): saída 0 → `provado`; outra saída → `falhou`; não rodou → `não rodou`. Critério de conferência → `conferir`.
- Se o diff tocou caminho protegido, `provado` vira `provado, mas suspeito` (reaproveita o `suspicious` da 0.8).
- O item `receipt` ganha a linha "Critérios: X de Y provados" e, aberto, a lista com caixas para os critérios de conferência. Marcar grava o evento `criterion.checked` (quem, quando).
- Tool nova do líder `check_done`: devolve o estado dos critérios na janela atual, para o líder saber o que falta antes de encerrar o turno.
- Regra fixa: o time só aparece como "pronto" no explorador quando todos os critérios de comando estão provados e os de conferência marcados. O texto do líder não muda isso.

**G5. Memória do projeto e log de decisões**
- Dois registros por projeto no banco do Quadro (tabela nova `project_memory`, migração v-próxima):
  - **Fatos**: até 50 itens, 8 KB no total (`{ id, text, ts, by }`);
  - **Decisões**: log só de acréscimo, até 500 (`{ id, ts, decision, why, by, teamId }`).
- Tools do líder e do Coordenador: `remember_fact { text }`, `record_decision { decision, why }`, `read_project_memory { decisions?: number }` (padrão: todos os fatos e as 20 decisões mais novas, dentro do teto de 16 KB).
- Workers não chamam essas tools. O daemon antepõe à 1ª instrução, conforme `charter.memory`: `facts` → fatos (até 2 KB); `facts+decisions` → fatos e as 10 decisões mais novas; `none` → nada. `spawn_worker` aceita `memory` para sobrescrever num worker.
- UI: seção "Memória do projeto" nas Configurações (`sections.ts`), com editar e apagar fato, ver o log, e o botão **Gravar em `.quadro/memoria.md`** que só escreve depois da confirmação (mesmo fluxo de `rules.save`). O arquivo já fica protegido pelo grupo `quadro` da 0.8.
- Evento `decision` na linha do tempo.

**G6. Limites de operação**
- **Paralelismo:** `orchestrator.spawnWorker` e `sendToWorker` contam os workers do time em `starting`, `working` ou `awaiting_approval`. No teto (`limits.maxParallel`, padrão 3), recusam com o código novo `PARALLEL_CAP` e a lista dos ocupados. `masterPrompt`: esperar com `wait_for_any` antes de abrir outro.
- **Isolamento automático:** com `isolate: 'auto'` e projeto git, o 2º implementador aberto ao mesmo tempo no time sobe isolado mesmo sem `isolate: true`, e o resultado diz `isolated: true` com o motivo. `always` isola todos; `never` respeita o pedido do líder.
- **Tokens por tarefa:** tarefa = turno do líder que começou por mensagem do Bruno ou do Coordenador, até o `turn.end` (a mesma janela do recibo, `commands.turnStart`). `src/daemon/usage/taskTokens.ts` soma os tokens do líder e dos workers do time nessa janela:
  - Claude: `input_tokens + cache_creation_input_tokens + output_tokens` do `usage` do `turn.end`;
  - Codex: `inputTokens - cachedInputTokens + outputTokens` do `thread/tokenUsage/updated`;
  - Antigravity: sem dado por turno; aparece "sem dado".
- Rodapé do líder: "Tarefa: 180 mil de 300 mil tokens". Fim da tarefa grava o evento `task.tokens`.
- **Orçamento:** com `limits.tokenBudget`, 80% gera um aviso; 100% põe o time em espera pelo mesmo mecanismo do limite de cota (`teamLimits.ts`: segura mensagens, recusa `spawn_worker` com `QUOTA_HOLD`, motivo "orçamento da tarefa"). **Liberar +50%** no toast ou no rodapé, registrado na linha do tempo.

**G7. Segredos fora do prompt**
- `src/daemon/rules/secretScan.ts` (função pura): padrões de chave privada (`-----BEGIN ... PRIVATE KEY-----`), `AKIA...`, `ghp_`/`github_pat_`, `AccountKey=` e `SharedAccessSignature=` (Azure), `sk-` seguido de 20+ caracteres, JWT, `password|senha|pwd\s*[:=]\s*\S{6,}`.
- Aplicado em `spawn_worker`, `send_to_worker`, `create_team_lead`, `send_message` do Coordenador, campos da ficha, `remember_fact` e `record_decision`.
- Acerto → recusa com o código novo `SECRET_IN_PROMPT`, que diz o tipo e mostra só os 4 primeiros caracteres; `notify` ao Bruno com **Liberar só esta vez** (vale para aquela mensagem, registrado na linha do tempo, sem o valor). O segredo nunca vai para o log do daemon.
- `masterPrompt`: credenciais vão por variável de ambiente ou arquivo ignorado pelo git, nunca no prompt.

**G8. Revisão periódica do time**
- Contador por time de tarefas concluídas (G6) desde a última revisão. Vence em `review.everyTasks` ou `review.everyDays`, o que vier primeiro.
- `teamReview(events)` (função pura em `src/daemon/orchestration/teamReview.ts`) lê a linha do tempo do time desde a última revisão: tarefas, tokens médios e máximos por tarefa, `retry.capped` por worker, `rule.blocked`/`rule.flagged`, `alarm`, handoffs faltando ou `blocked`, critérios provados, falhos e não rodados.
- Sugestões por regra fixa, nunca por LLM, por exemplo:
  - worker com teto batido 2+ vezes → "dividir a tarefa ou trocar o modelo do worker N";
  - 30%+ de handoffs faltando → "reforçar a saída do papel na ficha";
  - nenhum critério de comando → "adicionar um critério de comando";
  - tokens médios acima de 70% do orçamento → "rever o orçamento ou usar workers enxutos";
  - 2+ alarmes de ausência → "dividir tarefas longas".
- Aparece como item `teamReview` no transcript do líder e um `notify`. **Marcar como revisado** zera o contador; o campo de nota opcional grava uma decisão (G5). A revisão nunca muda o time sozinha.

### Fora (não fazer agora)

- Coordenador montando a ficha por conversa (`create_team_lead` com ficha). Fica para a próxima versão, depois de o configurador provar o formato.
- Checagem de critérios de conferência por LLM (o Bruno marca).
- Custo em dinheiro (só o Claude informa `total_cost_usd`, e o uso é por assinatura).
- Varredura de segredos na saída dos agentes ou nos arquivos do projeto.
- Memória por busca semântica ou vetorial.
- Grafo de etapas obrigatório e agentes conversando entre si (já fora na 0.8).
- Revisão que altera o time automaticamente.

## 6. Restrições

- Stack de hoje: TypeScript strict, Electron + React + Vite, daemon Node 24, `node:sqlite`, `@modelcontextprotocol/sdk`, zod. Nenhuma lib nova sem registrar na Spec.
- Custo zero além das assinaturas dos CLIs. Sem rede e sem telemetria (CLAUDE.md do repo).
- O Quadro continua sem fazer merge. Tudo o que decide (paralelismo, orçamento, segredos, critérios) é aplicado pelo daemon, nunca só pelo prompt.
- Compatível: times, modelos e projetos sem ficha funcionam como na 0.9.
- Código, nomes e comentários em inglês; docs e textos da UI em português.

## 7. Contexto técnico encontrado

### Código existente para reutilizar ou copiar padrão
- `src/shared/rules.ts`: padrão de schema zod com camadas e `resolveRules`; base do `TeamCharterSchema` e do `pillarStatus`.
- `src/shared/teamTemplates.ts` e `src/daemon/panes/{teamTemplates,duplicateTeam}.ts`: onde a ficha entra no modelo e na duplicação.
- `src/daemon/orchestration/teamLimits.ts`: settings por time, `teamOf`, espera do time e liberação; reaproveitado pelo orçamento.
- `src/daemon/orchestration/orchestrator.ts:25` (`OrchestratorErrorCode`) e `:383` (recusa `QUOTA_HOLD`): onde entram `PARALLEL_CAP` e `SECRET_IN_PROMPT`; `src/daemon/control/controlRoutes.ts:15` mapeia código → status HTTP.
- `src/daemon/orchestration/masterPrompt.ts`: regras novas (handoff, paralelismo, memória, `check_done`, segredos).
- `src/shared/mcpSchemas.ts`: `spawn_worker` (`roleId`, `memory`) e as tools novas `get_team_charter`, `check_done`, `remember_fact`, `record_decision`, `read_project_memory`.
- `src/daemon/receipts/{receipts,commandLog}.ts`: janela do turno, `isTestCommand`, item `receipt`; base dos critérios e dos tokens por tarefa.
- `src/daemon/orchestration/{leadQueue,leadEvents}.ts` e `AgentManager.sendAuto`: mensagem automática ao líder quando a ficha muda.
- `src/daemon/store/projectEvents.ts` e `ProjectEventKindSchema` (`src/shared/types.ts:326`): eventos novos `handoff`, `criterion.checked`, `decision`, `task.tokens`, `secret.blocked`, `secret.released`, `team.reviewed`.
- `src/daemon/rules/{rulesStore,detectRules}.ts` e `src/renderer/settings/RulesSection.tsx`: fluxo "preparar e gravar no repo só com confirmação", reaproveitado para `.quadro/memoria.md`.
- `src/renderer/panes/agent/{TeamLimitControl,TeamRulesControl}.tsx`: controles no rodapé do líder; vizinhos do chip de pilares, da ficha e dos tokens.
- `src/renderer/panes/agent/items/` e `receiptItem.test.ts`: item `receipt` que ganha os critérios; padrão para o item `teamReview`.
- `src/daemon/harnesses/claude/claudeEvents.ts:245` (`turn.end` com `usage`) e `src/daemon/harnesses/codex/mapEvents.ts:137` (`thread/tokenUsage/updated`): fontes dos tokens.
- `src/daemon/harnesses/riskyCommand.ts`: exemplo de regra pura com motivo em português, modelo para o `secretScan`.
- `docs/features/002-regras-e-travas/` e `003-contexto-enxuto/`: formato de PRD e Spec de feature já usado.

### Fontes de conceito
- Mapa mental "Equipe de agentes" (8 pilares), feito a partir das notas do TDC Porto Alegre (09/12/2026): Panvel "Equipe Z" (papéis estreitos, ausência sem alarme), DB (teto de 3, rota é um if), Dell (recibo, "o LLM propõe, a regra decide"), Giuliane (humano nas ações de alto impacto, log de decisões).

## 8. Requisitos

### Funcionais
- RF1: a ficha do time é validada por zod, salva por líder, no modelo de time e na duplicação.
- RF2: o líder recebe a ficha na 1ª mensagem, de novo quando ela muda, e pode reler com `get_team_charter`.
- RF3: `spawn_worker` com `roleId` faz o daemon antepor contrato, "não fazer", memória pela política e instrução de handoff; sem `roleId`, só a instrução de handoff.
- RF4: o configurador cria um time ou um modelo em 5 passos, com sugestões de critério (das regras) e de topologia (`suggestTopology`).
- RF5: o chip "Pilares N de 8" reflete `pillarStatus` e abre o configurador no pilar que falta.
- RF6: `wait_*` devolvem `handoff` ou `handoffMissing`; a linha do tempo registra o status de cada handoff.
- RF7: o recibo mostra o estado de cada critério; `check_done` devolve o mesmo ao líder; marcar uma conferência grava `criterion.checked`.
- RF8: `remember_fact`, `record_decision` e `read_project_memory` funcionam para líder e Coordenador; a seção "Memória do projeto" edita e exporta com confirmação.
- RF9: `spawn_worker` e `send_to_worker` recusam acima de `maxParallel` com `PARALLEL_CAP`; com `isolate: 'auto'`, o 2º implementador simultâneo sobe isolado.
- RF10: tokens por tarefa aparecem no rodapé do líder; o orçamento avisa em 80% e põe o time em espera em 100%, com "Liberar +50%".
- RF11: instruções com segredo são recusadas com `SECRET_IN_PROMPT`, e o Bruno pode liberar uma vez.
- RF12: a revisão do time aparece na cadência configurada, com dados e sugestões por regra, e "Marcar como revisado" zera o contador.

### Não funcionais
- RNF1: toda regra que decide (paralelismo, orçamento, segredo, estado dos critérios, vencimento da revisão) roda no daemon; o prompt só explica.
- RNF2: funções puras com testes Vitest: `renderCharter`, `suggestTopology`, `pillarStatus`, `parseHandoff`, estado dos critérios, soma de tokens, `secretScan`, `teamReview`. Integração com os CLIs falsos de `tests/fakes` (fake-claude devolvendo handoff, fake-codex com `tokenUsage`).
- RNF3: o que o daemon antepõe a um worker não passa de 6 KB (contrato + não fazer + memória + handoff), para não desfazer o ganho da 0.9.
- RNF4: segredos nunca aparecem em log, linha do tempo ou notificação; só o tipo e 4 caracteres.
- RNF5: ficha, memória ou contador inválidos nunca travam o time: o Quadro cai no comportamento da 0.9 e avisa.
- RNF6: textos da UI em português; prompts do agente em inglês, como os atuais.

## 9. Ordem de entrega

1. **G1** ficha do time, injeção no líder e no worker (base de tudo).
2. **G7** segredos fora do prompt (pequena, e a ficha passa a ser mais texto indo para os prompts).
3. **G2** configurador guiado e chip dos pilares.
4. **G3** handoff contratado.
5. **G4** critérios de pronto no recibo e `check_done`.
6. **G6** paralelismo e isolamento automático; depois tokens por tarefa e orçamento.
7. **G5** memória do projeto e log de decisões.
8. **G8** revisão periódica e release 0.10.0.

## 10. Dúvidas em aberto (com recomendação)

| # | Dúvida | Recomendação | Motivo |
|---|---|---|---|
| 1 | Nome da versão | 0.10.0, pasta `004-time-guiado` | O 0.9 já foi o contexto enxuto |
| 2 | Onde guardar a ficha | Banco do Quadro + modelo de time; sem arquivo no repo | A ficha é do time, não do projeto, e times mudam muito |
| 3 | Memória e decisões no banco ou em `.quadro/memoria.md` | Banco, com exportação para o repo só quando o Bruno confirmar | Mesmo motivo da decisão 7 da 0.8: arquivo novo aparece no `git status` |
| 4 | Handoff ausente | O líder pede, e conta como rodada | Mantém a regra da 0.8 "todo `send_to_worker` conta" e o daemon nunca fala pelo líder |
| 5 | Orçamento em tokens ou dinheiro | Tokens | Uso por assinatura; só o Claude informa custo |
| 6 | Que tokens contam | Entrada não cacheada + escrita de cache + saída | Cache lido é barato e inflaria o número sem dizer nada |
| 7 | Teto de paralelismo padrão | 3 workers ocupados ao mesmo tempo por time | Cabe no monitor e na cota sem travar times comuns |
| 8 | Ficha obrigatória | Opcional; sem ficha, chip mostra os pilares cobertos pelos padrões | Não quebra times e modelos existentes |
| 9 | Quem marca critério de conferência | Só o Bruno; o revisor pode sugerir no texto | O LLM propõe, a regra (ou a pessoa) decide |
| 10 | Segredo detectado | Recusar e liberar uma vez pelo toast | Só avisar deixaria o segredo no transcript do worker |
| 11 | Cadência da revisão | 10 tarefas ou 14 dias, o que vier primeiro | Dá dado suficiente sem virar ruído |
| 12 | Idioma do bloco de handoff | Rótulos em inglês no prompt, parser aceita também português | Os prompts do Quadro são em inglês; o worker pode responder em português |
| 13 | Ficha editada com o líder trabalhando | Mensagem automática na fila, entregue quando o líder ficar ocioso | Mesmo caminho do `send_message` do Coordenador |

## 11. Riscos

- O worker ignora o formato do handoff. `handoffMissing` e a revisão (G8) mostram quando isso vira padrão.
- Confirmar num spike que o `usage` do `result` do Claude soma o turno inteiro (e não só a última requisição) antes de fechar a Spec do G6.
- O Antigravity não informa tokens por turno: o orçamento dele fica "sem dado" e não pausa o time.
- Falso positivo no `secretScan` (um hash de teste, por exemplo). A liberação única cobre, e os padrões ficam numa lista testada.
- O configurador pode virar burocracia. Por isso cada passo já vem preenchido e pode ser pulado; o chip mostra o que ficou faltando.
