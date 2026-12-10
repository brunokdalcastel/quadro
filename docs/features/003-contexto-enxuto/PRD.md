# PRD: Quadro 0.9 — contexto enxuto por painel

> Data: 2026-12-10 · Status: aprovado · Caminho: `docs/features/003-contexto-enxuto/PRD.md`
> Base: código do Quadro 0.8.0 (commit `5053ce9`) e medição dos logs de sessão dos painéis do Claude (`~/.claude/projects/G--My-Drive-QUADRO-WORK/*.jsonl`).

## 1. Problema

Os times do Quadro gastam muito token, e a maior parte disso não vem do Quadro. Cada painel de agente sobe o CLI com toda a configuração global do Bruno.

Medição real (requisições deduplicadas por id de mensagem):

| Sessão (líder Claude) | Requisições | Contexto na 1ª requisição | Contexto máximo | Cache lido | Cache gravado |
|---|---|---|---|---|---|
| d6579a08 (10/12) | 12 | 51 mil tokens | 63 mil | 642 mil | 63 mil |
| 3a9f6410 (10/12) | 78 | 53 mil | 184 mil | 8,8 milhões | 612 mil |
| c8924325 (04/12) | 84 | — | — | 10,2 milhões | 475 mil |

Composição do contexto inicial de um painel Claude (anexos da sessão d6579a08):

| Origem | Tamanho | ~Tokens |
|---|---|---|
| Lista de skills/plugins do usuário (`skill_listing`) | 37 KB | 9 mil |
| Nomes das ferramentas MCP adiadas (rea, Gmail, Canva, Belvo, Telo…) | 37 KB | 9 mil |
| Instruções dos servidores MCP (`mcp_instructions_delta`) | 14 KB | 3,5 mil |
| Lista de agentes + saída de hooks de início | ~14 KB | 3,5 mil |
| `masterPrompt` do Quadro | ~5 KB | 1,2 mil |

Quase metade do contexto inicial é configuração do usuário que um worker não usa. Isso se repete em cada painel: um time com líder e 4 workers paga esse custo 5 vezes, e de novo a cada requisição (cache lido).

Problemas secundários:

1. **Leituras grandes.** `READ_CAP_BYTES = 64 KB` (`src/shared/limits.ts`) vale para o `lastText` do `wait_for_worker`/`wait_for_any` e para cada página de `read_pane`/`read_worker_output`. Uma leitura traz até ~16 mil tokens, e o mesmo resultado passa do worker para o líder e do líder para o Coordenador.
2. **Contexto invisível.** Só o Antigravity informa o tamanho do contexto (`mapUpdates.ts`, `usage_update`), e esse número vai para a barra de uso por CLI, não para o painel. O Bruno não vê quando um líder ou o Coordenador passou de 150 mil tokens e deveria ter a conversa limpa.

## 2. Objetivo e resultado esperado

- Um worker Claude novo, no padrão, começa com **≤ 30 mil tokens** na 1ª requisição (hoje são ~51 mil), medido no log da sessão.
- O Bruno continua usando as skills dele onde conversa: Coordenador, líderes e painéis solo sobem completos por padrão.
- Qualquer painel pode ser trocado entre **completo** e **enxuto** pelo cabeçalho, sem perder a conversa (retoma a sessão).
- O líder recebe resultados de no máximo 16 KB por padrão. Se precisar de mais, pede com o cursor ou com `maxBytes`.
- Todo painel de agente (Claude, Codex e Antigravity) mostra quanto do contexto está ocupado. A partir de 70% aparece a sugestão de "Limpar conversa".

## 3. Usuários e cenários de uso

- **Bruno (único usuário)**, Windows 11.
  - Pede ao líder um time com 3 workers. Os workers sobem enxutos: sem skills, sem os MCPs globais, só com as ferramentas do próprio CLI e o MCP `quadro`.
  - No líder ele digita `/spec-driven`: a skill funciona, porque o líder está completo.
  - Um worker precisa do MCP `rea` para analisar um binário. O Bruno abre o menu do painel e escolhe "Contexto: completo". O worker reinicia, retoma a sessão e agora enxerga o `rea`. O líder também pode criar o worker já completo (`spawn_worker` com `fullContext: true`) quando a tarefa pede.
  - Depois de uma tarde de trabalho, o cabeçalho do líder mostra "Contexto 74%" em âmbar e a dica "Limpar conversa libera espaço". Ele clica na borracha.

## 4. Escopo

### Dentro

**E1. Perfil de contexto por painel**
- Campo novo no `AgentConfig`: `context?: 'full' | 'lean'`. Ausente = padrão pela função: `worker` → `lean`; `coordinator`, `master` e `solo` → `full`. Painéis antigos não mudam de comportamento, exceto os workers, que passam a ser enxutos.
- Enxuto significa, por CLI:
  - **Claude:** `--disable-slash-commands` (sem skills nem comandos `/`) e `--strict-mcp-config` (só o MCP `quadro`). Se os conectores do claude.ai (Gmail, Canva…) continuarem aparecendo com `--strict-mcp-config`, usar também a variável de ambiente que os desliga (a ser confirmada no spike).
  - **Codex:** desligar, só naquele processo, os `mcp_servers.*` e os `plugins.*` do `~/.codex/config.toml` via `-c <chave>.enabled=false`. O arquivo do usuário não é alterado.
  - **Antigravity:** o Quadro já passa a lista de MCPs pelo ACP (`session/new`). O spike confirma se o agy carrega MCPs globais por conta própria. Se não houver como controlar, o enxuto não muda nada no agy e a interface diz isso.
- Não usar `--bare` nem `--setting-sources`: o primeiro pula o login, e o segundo pula as configurações do usuário (permissões, modelo padrão).
- Os hooks do usuário continuam rodando em todos os painéis.

**E2. Troca pelo painel e pelo líder**
- Item "Contexto: completo / enxuto" no menu do cabeçalho do painel de agente (`AgentChrome.tsx`). Trocar reinicia o agente retomando a sessão (mesmo caminho do `switchAgent`).
- Chip "enxuto" no cabeçalho quando o perfil for `lean`.
- `NewAgentDialog` ganha a opção, com o padrão pela função.
- `spawn_worker` ganha `fullContext?: boolean` (padrão `false`), e o `masterPrompt` explica quando usar: a tarefa precisa de uma skill ou de um MCP do usuário.
- Modelos de time e "Duplicar time" carregam o `context` de cada painel.

**E3. Leituras menores para o modelo**
- `MODEL_READ_CAP_BYTES = 16 KB` em `limits.ts`, padrão de `read_pane`, `read_worker_output` e do `lastText` dos resultados de `wait_*`.
- `read_pane` e `read_worker_output` ganham `maxBytes` opcional (até 64 KB). O `lastText` cortado volta com `lastTextTruncated: true` e o cursor para continuar.
- A interface continua usando os 64 KB de hoje.

**E4. Medidor de contexto por painel**
- O daemon calcula, por painel, os tokens ocupados e o tamanho da janela:
  - **Claude:** soma de `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` da última mensagem do assistente. A janela vem de `modelUsage[<modelo>].contextWindow` no `result` (confirmar no spike; senão, tabela por modelo).
  - **Codex:** `thread/tokenUsage/updated` → `last.inputTokens` (confirmar se já inclui `cachedInputTokens`) e `modelContextWindow`.
  - **Antigravity:** o `usage_update` que já existe.
- `AgentState` ganha `context?: { used: number; size: number }`, e o evento correspondente atualiza a interface.
- O cabeçalho do painel e o rodapé do Coordenador mostram "Contexto N%": cinza até 69%, âmbar de 70% a 89% e vermelho a partir de 90%. Ao cruzar 70%, aparece uma vez a dica "Limpar conversa libera espaço" (o botão já existe na 0.7.3).

### Fora (nesta versão)

- Limpar ou compactar automaticamente.
- Tirar imagens antigas do contexto (o Claude Code guarda o histórico).
- Escolher skill por skill ou MCP por MCP (é só tudo ou nada).
- Mudar a configuração global do usuário (plugins, `config.toml`).
- Enxugar o `masterPrompt`/`coordinatorPrompt` (já são pequenos).

## 5. Requisitos não funcionais

- RNF1: trocar o perfil de um painel retoma a sessão em menos de 5 s (Claude e Codex).
- RNF2: nenhuma lib nova. Para ler os nomes de `[mcp_servers.X]` e `[plugins."X"]` do `config.toml` basta uma regex de cabeçalho de tabela (sem parser TOML).
- RNF3: se o `config.toml` não existir ou não puder ser lido, o enxuto do Codex não faz nada e registra um aviso no log, sem falhar o início.
- RNF4: testes Vitest para os argumentos de cada CLI, para o cálculo do contexto e para os caps.

## 6. Referências no código

- Argumentos do Claude: `src/daemon/harnesses/claude/claudeArgs.ts` (`buildClaudeArgs`).
- Argumentos do Codex: `src/daemon/harnesses/codex/codexArgs.ts` (`buildCodexArgs`, já usa `-c mcp_servers.quadro.*`).
- Antigravity: `src/daemon/harnesses/agy/agyHarness.ts:212` (`mcpServers` do `session/new`), `mapUpdates.ts:115` (`usage_update`).
- Início do agente: `src/daemon/agents/agentManager.ts:201` (`start`) e `switchAgent`.
- Config do painel: `src/shared/types.ts:55` (`AgentConfigSchema`); estado: `src/shared/protocol.ts:75` (`AgentStateSchema`).
- Caps: `src/shared/limits.ts`, `src/daemon/orchestration/orchestrator.ts:247-310` (`latestCursor`, `readSince`, `workerResult`).
- Esquemas MCP: `src/shared/mcpSchemas.ts`.
- Uso/contexto: `src/shared/usage.ts` (`contextWindow`), `src/renderer/tabs/UsageBar.tsx`.
- Cabeçalho do painel: `src/renderer/panes/agent/AgentChrome.tsx`; diálogo: `NewAgentDialog.tsx`.
- Modelos de time: `src/shared/teamTemplates.ts`, `src/daemon/panes/{teamTemplates,duplicateTeam}.ts`.
- Flags conferidas no `claude --help` 2.1.341: `--strict-mcp-config` ("Only use MCP servers from --mcp-config"), `--disable-slash-commands` ("Disable all skills and commands"). Codex 0.170.0: `config.toml` usa `enabled = true` em `[plugins."<id>"]`.

## 7. Perguntas em aberto

1. O Coordenador deve ser enxuto por padrão? Ele só orquestra, mas é onde o Bruno conversa. Proposta: completo.
2. O limite de 70% para a dica está bom?
