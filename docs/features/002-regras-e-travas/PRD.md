# PRD: Quadro 0.8 — regras e travas para os times de agentes

> Data: 2026-12-10 · Status: aprovado · Caminho: `docs/features/002-regras-e-travas/PRD.md`
> Base: código do Quadro 0.7.5 (commit `2f06520`, 08/12/2026) e as notas do TDC Experience Porto Alegre (09/12/2026).

## 1. Problema

O Quadro já tem boa parte da estrutura em volta dos agentes (worktree por worker, líder que não faz merge sozinho, aba Mudanças com diff, linha do tempo, limite de cota por time). O que falta é o resto do "harness" que as palestras do TDC mostraram ser o que leva agente para produção:

1. **Loop sem fim.** O líder pode mandar um worker corrigir quantas vezes quiser. Nada para o time e chama o Bruno depois de algumas tentativas (DB: "loop com teto de 3").
2. **Todo worker pode tudo.** O `spawn_worker` só recebe agente, prompt, modelo, título e `isolate`. Um worker que só deveria revisar ou investigar sobe com o mesmo modo de permissão do líder e pode editar arquivos (Panvel: "ferramenta cortada vale mais que prompt grande").
3. **O agente pode afrouxar a própria prova.** Nada impede o worker que implementa de reescrever um teste, mexer no CI ou no `CLAUDE.md` para o verde aparecer (Panvel, cicatriz de 31/08: "o agente reescreveu a asserção pra passar").
4. **Verde sem prova.** O líder diz "8 de 8 passaram" e o Bruno precisa acreditar. Não há registro do comando, do código de saída nem do trecho do terminal ao lado da frase (Dell: "recibo"; Panvel: "pipeline verde é medição, não verdade").
5. **Ausência não dispara alarme.** Um worker travado sem saída ou uma aprovação parada há uma hora não geram aviso nenhum (Panvel).

E tudo isso precisa funcionar em projetos diferentes sem o Bruno configurar cada pasta na mão.

## 2. Objetivo e resultado esperado

- Nenhum worker recebe uma 4ª mensagem de correção sem o Bruno liberar. O líder recebe um erro claro e o Bruno, uma notificação.
- Um worker criado como revisor ou investigador não consegue editar arquivo nenhum, em Claude e Codex.
- Num projeto novo, sem o Bruno digitar nada, o worker implementador é impedido (Claude) ou flagrado (Codex e Antigravity) ao editar testes, config de CI, `CLAUDE.md`, `AGENTS.md` e as próprias regras do Quadro.
- Toda resposta do líder que encerra um turno com testes mostra, ao lado, os comandos que o time rodou com código de saída. Se o diff mexeu em caminho protegido, aparece o aviso "verde suspeito".
- Worker sem saída ou aprovação parada além do tempo configurado gera um toast.
- Um projeto clonado em outro PC traz as regras junto (arquivo versionado no repositório).

## 3. Usuários e cenários de uso

- **Bruno (único usuário)**, Windows 11, monitor grande.
  - Pede ao líder "corrija o bug X e peça uma revisão de outra IA". O líder cria um implementador Claude isolado e um revisor Codex só leitura. O revisor aponta 2 problemas, o líder manda o implementador corrigir. Na 4ª rodada o Quadro recusa o `send_to_worker` e mostra um toast: "Worker 7 chegou ao teto de 3 correções. Liberar mais 3?".
  - Abre um repositório Terraform pela primeira vez. O Quadro detecta os `.tftest.hcl` e o `azure-pipelines.yml`, monta as regras e mostra na seção Regras do projeto para ele conferir.
  - O implementador tenta editar `tests/billing.test.ts`. A edição é barrada e aparece "Bloqueado pela regra *testes*. Liberar?". Ele libera porque a tarefa era justamente reescrever esse teste.
  - Lê a resposta final do líder: "testes passando". Logo abaixo, o recibo: `npm test` · saída 0 · worker 7, com o trecho final do terminal.
  - Deixa um time rodando e vai almoçar. Um worker fica 15 minutos sem saída e o Quadro avisa.

## 4. Escopo

### Dentro

**M1. Teto de correções por worker**
- Regra no `masterPrompt.ts`: no máximo N rodadas de correção por worker (padrão 3). Na seguinte, o líder chama `notify_user`, explica e para.
- O daemon conta os `send_to_worker` de cada worker e recusa o que passar do teto com um código de erro próprio (ex.: `RETRY_CAP`). Regra só no prompt o agente pode ignorar. Enquanto o worker estiver no teto, o `close_worker` dele também é recusado, para o líder não contornar criando outro.
- O Bruno libera mais N pela notificação ou pelo painel do worker. A liberação fica registrada na linha do tempo do projeto.
- O valor do teto segue as três camadas de configuração (M6).

**M2. Função do worker no `spawn_worker`**
- Argumento novo, opcional: `implementador` (padrão, comportamento de hoje), `revisor` e `investigador`.
- Revisor e investigador sobem só leitura: Claude com `--permission-mode plan`; Codex com `sandbox: 'read-only'` (o tipo `SandboxMode` gerado do protocolo já tem esse valor). O Antigravity recusa essas duas funções nesta versão, com erro que sugere Claude ou Codex. Revisor e investigador não rodam testes: leem o diff e o recibo do implementador.
- A função aparece como chip no cabeçalho do painel, entra nos modelos de time (`TeamTemplateSchema`) e no `list_workers`.
- O `masterPrompt` passa a explicar quando usar cada função (critérios da Panvel: contexto limpo para revisão, ferramenta cortada para segurança, erro isolado para investigação).

**M3. Trava nos caminhos protegidos**
- Vale para o worker implementador. Caminhos protegidos vêm das regras (M6). Padrão: `**/*.test.*`, `**/*.spec.*`, `**/tests/**`, `**/__tests__/**`, `.github/workflows/**`, `azure-pipelines.yml`, `CLAUDE.md`, `AGENTS.md` e `.quadro/**` (as próprias regras, porque "gate que o agente pode afrouxar não é gate").
- **Claude: barrar antes.** O `permission_prompt` sozinho não resolve, porque o worker herda o modo do líder (`orchestrator.ts:353`) e o padrão desde a migração v3 é `auto`, que aprova edições sem chamar o `permission_prompt`. A trava usa regras de negação `Edit(<glob>)` passadas por `--disallowedTools` em `buildClaudeArgs`. O daemon reconhece a negação no resultado da ferramenta e mostra o aviso; liberar reinicia o worker retomando a sessão, sem aquela regra.
- **Codex e Antigravity: barrar quando der, flagrar sempre.** No Codex, edições dentro da pasta com `workspace-write` são aceitas sem passar pelo Quadro (`autoAcceptEdits`). O que dá para garantir é a detecção no fim do turno pelo diff que a aba Mudanças já calcula (`daemon/git/changes.ts`). No Antigravity, o pedido `session/request_permission` passa pelo `autoAllows` e pode ser negado pelo caminho, exceto no modo `bypass`.
- Toda trava avisa: "Bloqueado pela regra *X*. Liberar?" (ou "Editado apesar da regra *X*. Reverter?" quando só deu para flagrar). Liberar vale para aquele worker até o fim da tarefa.

**M4. Recibo no resumo do líder**
- O daemon guarda, por turno, cada comando que o time rodou: quem rodou, o comando, o resultado (código de saída quando o CLI informa; ok/erro quando não), duração e as últimas linhas da saída, com limite de bytes.
- Hoje o Codex informa `exitCode` (`mapEvents.ts:71`) e o Claude só `is_error` (`claudeEvents.ts:165`). Para o Claude, o número sai do texto do resultado quando ele vier; senão, o recibo mostra ok/erro. Comandos de painéis de terminal ficam fora nesta versão.
- Abaixo da resposta final do líder, uma linha recolhida "Recibo: 3 comandos, 1 falhou". Aberta, lista os comandos. Clicar leva ao item no transcript do worker.
- Aviso "verde suspeito" quando o diff do turno (ou da worktree) tocou caminho protegido.
- O `wait_for_worker` e o `wait_for_any` passam a devolver os comandos do turno, para o líder citar o recibo em vez de resumir de memória.

**M5. Alarme de ausência**
- Timer por painel, usando os eventos que o daemon já recebe:
  - worker trabalhando sem nenhum evento novo há 10 minutos (padrão);
  - aprovação esperando o Bruno há 15 minutos (padrão).
  - líder parado e terminal sem saída ficam fora desta versão, e não há horário silencioso por enquanto.
- Dispara pelo tópico `notify` que já existe (toast do Windows só com a janela fora de foco, como hoje). Um aviso por ocorrência, sem repetir.

**M6. Configuração em três camadas**
1. **Padrão do Quadro**, em código: teto 3, caminhos protegidos da M3, tempos da M5. Cobre a maioria dos projetos sem o Bruno abrir nada.
2. **Regras do projeto**, arquivo `.quadro/regras.json` na raiz do projeto. No primeiro time numa pasta, o Quadro varre o projeto e preenche o que achar: `scripts.test` do `package.json`, `*.tftest.hcl`, `pytest.ini` ou `pyproject.toml`, `.github/workflows/`, `azure-pipelines.yml`. O Bruno confere na seção **Regras do projeto** das Configurações, e o arquivo só é gravado quando ele confirma. Projeto sem git guarda as regras no banco do Quadro. Como o arquivo fica no repositório, vai junto ao clonar em outro PC.
3. **Ajuste por time**, no rodapé do líder, ao lado do limite de cota (`TeamLimitControl`): trocar o teto, por exemplo 5 tentativas num time de pesquisa. Salvo no modelo de time.
- Precedência: time > projeto > padrão. Liberações pontuais (M1, M3) valem só para o worker e a tarefa.
- O arquivo é validado com zod. Arquivo inválido: o Quadro usa o padrão e avisa na seção Regras do projeto, sem travar o time.

### Fora (não fazer agora)
- Modelo de time pronto com "caçador de afrouxamento" (revisor que só procura teste e CI afrouxados). Fica fácil depois da M2 e cabe num PRD próprio.
- Recibo por afirmação com verificação semântica (extração de afirmações e status por LLM, como a Dell). Aqui o recibo é por comando.
- Grafo explícito de etapas (LangGraph ou parecido) e gates obrigatórios por etapa.
- Integração com CI remoto (ler o resultado do GitHub Actions ou Azure Pipelines).
- Sandbox de sistema operacional para comandos do worker.
- Agentes conversando entre si sem passar pelo líder.

## 5. Restrições

- Stack: a de hoje (TypeScript strict, Electron + React + Vite, daemon Node 24, `node:sqlite`, `@modelcontextprotocol/sdk`, zod). Nenhuma lib nova sem registrar na Spec.
- Custo: zero além das assinaturas dos CLIs.
- Onde roda: Windows 11, local. Sem rede e sem telemetria (regra do `CLAUDE.md` do repo).
- O Quadro continua sem fazer merge. Travas são do lado do daemon ou dos flags dos CLIs, nunca só de prompt.
- Compatibilidade: workers e modelos de time existentes viram `implementador`; projeto sem `.quadro/regras.json` usa o padrão.
- Código, nomes e comentários em inglês; docs e textos da UI em português.

## 6. Contexto técnico encontrado

### Código existente para reutilizar ou copiar padrão
- `src/shared/mcpSchemas.ts` — schema do `spawn_worker` e do `send_to_worker`; onde entra o argumento da função do worker. Atenção: `AgentConfig.role` já existe (`coordinator | master | worker | solo`, `shared/types.ts:53`), então o campo novo precisa de outro nome na config (ex.: `workerRole`).
- `src/daemon/orchestration/orchestrator.ts:339` (`spawnWorker`) e `:392` (`sendToWorker`) — pontos da contagem do teto, da função e do erro `RETRY_CAP`. O padrão de recusa já existe com `QUOTA_HOLD`.
- `src/daemon/orchestration/masterPrompt.ts` — onde entram a regra do teto e o uso das funções.
- `src/daemon/harnesses/claude/claudeArgs.ts` — já passa `--permission-prompt-tool`, `--allowedTools` e `--disallowedTools`; mesmo lugar para `plan` e para as negações por caminho. `writeMcpConfig` é o padrão para escrever um arquivo por painel (útil se o hook precisar de `--settings`).
- `src/daemon/harnesses/codex/codexArgs.ts` e `codexHarness.ts:140` — política por modo e os handlers `commandExecution`/`fileChange` de aprovação.
- `src/daemon/harnesses/agy/agyHarness.ts:65` (`autoAllows`) e `:234` — ponto para negar edição por caminho no Antigravity.
- `src/daemon/harnesses/riskyCommand.ts` — exemplo de regra pura testável com motivo em português, usado na aprovação.
- `src/daemon/agents/approvals.ts` — fila de aprovações por painel, base do "Liberar?".
- `src/daemon/git/changes.ts` — diff da worktree ou desde o início do turno (`TurnSnapshot`), base do flagrante e do "verde suspeito".
- `src/daemon/orchestration/teamLimits.ts` e `src/renderer/panes/agent/TeamLimitControl.tsx` — padrão de regra por time salva em settings, guarda no daemon e controle no rodapé do líder.
- `src/shared/teamTemplates.ts` e `src/daemon/panes/teamTemplates.ts` — modelo de time, onde entram a função dos workers e o teto do time.
- `src/daemon/orchestration/waits.ts` — fim de turno; base do recibo devolvido no `wait_for_*` e dos timers de ausência.
- `src/daemon/store/projectEvents.ts` — linha do tempo, para registrar travas e liberações.
- `src/renderer/settings/sections.ts` — seções das Configurações, onde entra a seção Regras do projeto.
- `docs/features/001-quadro-0.6/` — formato de PRD de feature já usado no repo.

### Documentação e APIs (com fonte)
- **Claude Code, permissões** — "Rules are evaluated in order: deny, then ask, then allow. The first match in that order determines the outcome." Regras `Edit(path)` valem para todas as ferramentas nativas que editam arquivo, e para redirecionamentos e comandos que o Claude reconhece no Bash (`sed`, `tee`, `>`). Não pegam um script Python ou Node que abre o arquivo sozinho. Caminho relativo `Edit(src/**)` numa regra de negação casa em qualquer profundidade; `Edit(/src/**)` fica ancorado no diretório de trabalho (numa worktree, o da própria worktree). Fonte: https://code.claude.com/docs/en/permissions
- **Claude Code, modos** — `plan`: lê arquivos e roda comandos de shell para explorar, sem editar. `bypassPermissions` pula as perguntas. Fonte: mesma página, tabela de modos.
- **Claude Code, hooks** — decisão de um `PreToolUse` não passa por cima das regras de negação. Fonte: https://code.claude.com/docs/en/permissions (seção sobre hooks) e https://code.claude.com/docs/en/hooks
- **Codex app-server** — `SandboxMode = "read-only" | "workspace-write" | "danger-full-access"` (tipo gerado em `src/daemon/harnesses/codex/protocol/v2/SandboxMode.ts`).

```
// Claude Code: negação por caminho via CLI (formato a validar no spike)
--disallowedTools=Edit(**/tests/**)
```

### Referências do TDC (notas do Bruno, pasta TDC no Drive)
- Panvel "Equipe Z": critérios de subagente, cicatriz da asserção reescrita, três jeitos de o CI dar verde sem provar, "ausência não dispara alarme", scripts que negam antes da edição.
- DB / Sabrina Silva: loop com teto de 3 e `interrupt()` para o Tech Lead decidir; "rota é um if, não LLM"; nó de PR review sem editar.
- Dell "Raciocínio com Recibo": recibo por execução com identificadores e evidências; "o LLM só propõe, as regras decidem".
- Giuliane Paulista: humano nas ações de alto impacto, log com antes e depois.

## 7. Requisitos

### Funcionais
- RF1: o daemon conta os `send_to_worker` de cada worker e recusa o que passar do teto efetivo com `RETRY_CAP`, dizendo ao líder quantas rodadas houve e que o usuário foi avisado.
- RF2: ao bater o teto, o Quadro mostra uma notificação com "Liberar mais N". Liberar zera o contador daquele worker e registra na linha do tempo.
- RF3: `spawn_worker` aceita a função do worker (`implementer | reviewer | investigator`, padrão `implementer`).
- RF4: revisor e investigador sobem sem escrita: Claude em `plan`, Codex com sandbox `read-only`. O Antigravity recusa essas funções com erro claro ao líder.
- RF5: a função aparece no cabeçalho do painel, no `list_workers`, no explorador e é salva no modelo de time.
- RF6: o implementador é barrado (Claude) ou flagrado (Codex, Antigravity) ao editar caminho protegido, com motivo e opção de liberar ou reverter.
- RF7: o daemon guarda os comandos de cada turno (autor, comando, resultado, duração, fim da saída com limite) e os devolve no `wait_for_worker` e no `wait_for_any`.
- RF8: abaixo da resposta final do líder, o recibo lista os comandos do turno e marca "verde suspeito" quando o diff tocou caminho protegido.
- RF9: timers de ausência por painel disparam um toast por ocorrência.
- RF10: no primeiro time numa pasta, o Quadro detecta testes e CI e prepara `.quadro/regras.json`; a seção Regras do projeto mostra as regras efetivas e de onde veio cada uma (padrão, projeto, time).
- RF11: o rodapé do líder permite ajustar o teto do time, salvo no modelo de time.

### Não funcionais
- RNF1: toda regra que decide (teto, função, caminho protegido) é aplicada pelo daemon ou pelos flags do CLI, nunca só pelo prompt.
- RNF2: casamento de caminhos funciona com separador do Windows e da worktree (`\` e `/`), sem diferenciar maiúsculas onde o Windows não diferencia.
- RNF3: o recibo não atrasa o turno: grava em segundo plano, com limite de bytes por comando e por turno, como o resto das leituras do Quadro.
- RNF4: lógica nova com testes Vitest (contagem do teto, resolução das três camadas, casamento de caminhos, detecção do projeto, timers). Integração com os CLIs falsos de `tests/fakes`.
- RNF5: sem rede e sem lib nova sem registrar na Spec (conferir se `path.matchesGlob` do Node 24 basta para os globs).
- RNF6: regras inválidas nunca travam o time: cai no padrão e avisa.

## 8. Decisões e riscos

As 13 dúvidas da primeira versão foram decididas assim:

| # | Tema | Decisão | Motivo |
|---|---|---|---|
| 1 | Trava no Claude | Regras de negação `Edit(<glob>)` por `--disallowedTools`; "Liberar?" reinicia o worker retomando a sessão sem aquela regra. Hook fica para depois. | A negação vale em qualquer modo, e o hook não passa por cima dela. |
| 2 | Codex e agy em bypass | Não recusar; flagrar pelo diff no fim do turno, com "Reverter?" e "verde suspeito". | Recusar quebraria o modo escolhido, e o flagrante pega a asserção reescrita. |
| 3 | agy só leitura | Recusar revisor e investigador no agy, com erro que sugere Claude ou Codex. | "Só leitura com aviso" seria uma trava que o agente pode afrouxar. |
| 4 | Revisor rodando testes | Revisor e investigador não rodam testes; leem o diff e o recibo do implementador. | O recibo já prova, e rodar testes escreve arquivos e quebra no read-only do Codex. |
| 5 | O que conta como correção | Todo `send_to_worker` conta. | O daemon não distingue tipos de mensagem, e a intenção declarada pelo líder dá para afrouxar. |
| 6 | Contornar o teto | No teto, `close_worker` também é recusado (`RETRY_CAP`) até o Bruno decidir, além da regra no prompt. | É determinístico e barato. |
| 7 | Gravar `regras.json` | Preparar em memória e gravar só quando o Bruno confirmar. | Hoje o Quadro não escreve no repo, e um arquivo novo aparece no `git status`. |
| 8 | Projeto sem git | Regras no banco do Quadro, na mesma tela; sem diff não há flagrante nem "verde suspeito", e a tela avisa. | Continua funcionando sem inventar detecção. |
| 9 | Sinais do alarme | Worker sem evento há 10 min e aprovação parada há 15 min (padrões ajustáveis). Líder parado e terminais ficam fora; toast só fora de foco, como hoje; sem horário silencioso por ora. | São os sinais com evento claro; os outros dariam falso alarme. |
| 10 | Terminais no recibo | Ficam fora nesta versão. | O PTY não dá código de saída, e recibo sem resultado não prova nada. |
| 11 | Código de saída no Claude | Extrair o número quando o texto do resultado trouxer o código (formato a confirmar com fixtures); senão, ok/erro. | Leitura determinística e barata. |
| 12 | Onde fica a tela de regras | Seção "Regras do projeto" nas Configurações, do projeto ativo. | Reaproveita `sections.ts` e o modal, sem ocupar o canvas. |
| 13 | Ordem de entrega | M1 + M2, depois M6 + M3, depois M4, por fim M5. | Os pequenos primeiro, respeitando as dependências. |

**Riscos que continuam:**

- Confirmar num spike que as regras de negação valem no `claude -p` com modo `auto` e `bypassPermissions` antes de fechar a Spec.
- Um script rodado pelo Bash consegue escrever num arquivo travado sem passar pela regra `Edit`; o flagrante pelo diff no fim do turno cobre esse caso.
- O formato do código de saída no texto do Claude pode mudar entre versões; o recibo cai para ok/erro quando não reconhecer.
