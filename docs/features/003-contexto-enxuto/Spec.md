# Spec: Quadro 0.9 — contexto enxuto por painel

> Baseada em `docs/features/003-contexto-enxuto/PRD.md` · Data: 2026-12-10 · Status: aprovada (2026-12-10)

## Overview
Quatro módulos sobre o Quadro 0.8.0 (`5053ce9`), entregues em 5 fases: perfil de contexto por painel (E1), troca pelo painel e pelo líder (E2), leituras menores para o modelo (E3) e medidor de contexto por painel (E4). Release única: **0.9.0** no fim da Fase 5. Nenhuma lib nova.

## Spikes executados (2026-12-10)
Base: Claude Code 2.1.341, Codex 0.170.0. Pasta descartável no scratchpad, `--mcp-config` com `{"mcpServers":{}}`, prompt "responda apenas: ok", modelo `haiku`.

| Spike | Resultado | Efeito na Spec |
|---|---|---|
| `claude -p` normal | `init`: 158 ferramentas, 18 MCPs (rea, ai-memory e 16 conectores `claude.ai *`), 116 skills, 186 comandos `/`, 31 plugins. **42.117 tokens** na 1ª requisição. | Linha de base. |
| `claude -p --strict-mcp-config --disable-slash-commands` | 27 ferramentas, 0 MCPs (os conectores do claude.ai também somem), 0 skills, 0 comandos, 31 plugins (hooks seguem). **24.176 tokens** (-43%). | Confirma o E1 no Claude. Não é preciso variável de ambiente para os conectores. |
| `result.modelUsage` | `{"claude-haiku-5-5": {..., "contextWindow": 1000000, ...}}` | O tamanho da janela vem daqui (E4); sem tabela por modelo. |
| `codex -c 'mcp_servers.ai-memory.enabled=false' -c 'mcp_servers.node_repl.enabled=false' mcp list` | Os dois passam a `disabled`; o `config.toml` não muda. `cua_repl` e `codex_app` continuam: vêm de plugins, não de `[mcp_servers.*]`. | O enxuto do Codex desliga `[mcp_servers.X]` **e** `[plugins."X"]`. A economia em tokens do Codex é medida na Fase 2. |

**Fica para a Fase 2 (spike curto, registrar no progress):** (a) tokens da 1ª requisição do Codex com e sem o enxuto (`thread/tokenUsage/updated`); (b) se `-c plugins."<id>".enabled=false` tira os MCPs `cua_repl`/`codex_app` e as skills dos plugins; (c) se o Antigravity carrega MCPs globais além dos que vão no `session/new`. Se não carrega, o enxuto do agy não muda nada e a interface mostra "sem efeito no Antigravity".

## Decisões que fecham pontos abertos do PRD
| Ponto | Decisão |
|---|---|
| Padrão por função | `worker` → `lean`; `coordinator`, `master`, `solo` → `full`. Campo ausente = padrão (migração não é necessária). |
| Coordenador | Completo por padrão (pergunta 1 do PRD). Pode ser trocado no rodapé do Coordenador. |
| Limite da dica | 70% (âmbar), 90% (vermelho). A dica aparece uma vez por conversa ao cruzar 70%; "Limpar conversa" zera o aviso. |
| Ler o `config.toml` | Regex de cabeçalho de tabela: `^\[mcp_servers\.([A-Za-z0-9_-]+)\]` e `^\[plugins\."([^"]+)"\]`. Ignora subtabelas (`[mcp_servers.X.env]`, `.tools.*`). Nunca desliga `quadro`. `CODEX_HOME` vale se definido; senão `~/.codex/config.toml`. |
| Trocar o perfil de um agente ocupado | Recusado com `BUSY` (o menu fica desabilitado enquanto o painel trabalha). |
| `fullContext` no `spawn_worker` | Só muda o perfil; não muda a função nem as permissões. |
| Comandos `/` no painel enxuto | Menu `/` do Composer fica vazio no Claude enxuto (`--disable-slash-commands`). O menu mostra "Painel enxuto: sem skills. Troque para completo no menu do painel." |
| Cap do modelo × cap da interface | `MODEL_READ_CAP_BYTES = 16 KB` só nas respostas das ferramentas MCP. RPCs da interface continuam com `READ_CAP_BYTES` (64 KB). |

## Fase 1: Perfil de contexto no modelo de dados (E1)

### `src/shared/types.ts` (MODIFICAR)
- `ContextProfileSchema = z.enum(['full', 'lean'])`, tipo `ContextProfile`.
- `AgentConfigSchema` ganha `context: ContextProfileSchema.optional()`.
- `effectiveContext(config: Pick<AgentConfig, 'role' | 'context'>): ContextProfile`: `config.context ?? (config.role === 'worker' ? 'lean' : 'full')`.

### `src/shared/types.test.ts` (CRIAR)
- `effectiveContext`: padrão para cada função; valor explícito vence.

### `src/daemon/harnesses/types.ts` (MODIFICAR)
- `StartOptions.lean?: boolean` (true = enxuto).

### `src/daemon/agents/agentManager.ts` (MODIFICAR)
- Em `start`: `...(effectiveContext(pane.config) === 'lean' && { lean: true })`.

### Verificação Fase 1
- [x] `npm run typecheck` e `npm test` verdes.
- [x] Teste unitário de `effectiveContext`.

## Fase 2: Argumentos de cada CLI (E1)

### `src/daemon/harnesses/claude/claudeArgs.ts` (MODIFICAR)
- Se `opts.lean`: `--strict-mcp-config` e `--disable-slash-commands`, logo depois do `--mcp-config`.

### `src/daemon/harnesses/claude/claudeArgs.test.ts` (MODIFICAR)
- Os flags aparecem só com `lean`; `--mcp-config` continua presente; nunca `--bare` nem `--setting-sources`.

### `src/daemon/harnesses/codex/codexUserConfig.ts` (CRIAR)
- `codexConfigPath(env = process.env): string`: `join(env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml')`.
- `parseCodexTables(toml: string): { mcpServers: string[]; plugins: string[] }`: as regexes da tabela de decisões, sem repetidos, sem `quadro`.
- `readCodexTables(log): { mcpServers; plugins }`: lê o arquivo; erro (inexistente, sem permissão) → listas vazias + `log.warn` (RNF3).

### `src/daemon/harnesses/codex/codexUserConfig.test.ts` (CRIAR)
- Fixture com `[mcp_servers.node_repl]`, `[mcp_servers.node_repl.env]`, `[mcp_servers.ai-memory.tools.x]`, `[plugins."github@openai-curated"]`, `[mcp_servers.quadro]`, comentário `# [mcp_servers.fake]` → `mcpServers = ['node_repl','ai-memory']`, `plugins = ['github@openai-curated']`.

### `src/daemon/harnesses/codex/codexArgs.ts` (MODIFICAR)
- `buildCodexArgs(mcp, off?: { mcpServers: string[]; plugins: string[] })`: para cada nome, `-c mcp_servers.<nome>.enabled=false` e `-c plugins.<tomlString(id)>.enabled=false` (id entre aspas, porque tem `@` e `.`).
- Nomes de MCP fora de `[A-Za-z0-9_-]` são ignorados (não chegam ao `-c` sem escape).

### `src/daemon/harnesses/codex/codexHarness.ts` (MODIFICAR)
- `start`: se `opts.lean`, `readCodexTables` e passa o resultado para `buildCodexArgs`.

### `src/daemon/harnesses/codex/codexArgs.test.ts` (MODIFICAR)
- Com `off`, gera os pares `-c`; sem `off`, igual a hoje.

### `src/daemon/harnesses/agy/agyHarness.ts` (MODIFICAR, conforme o spike c)
- Se o agy carrega MCPs globais e há como desligar, aplicar com `lean`. Senão, nada muda; registrar no progress.

### Verificação Fase 2
- [x] Testes unitários verdes.
- [x] Spikes (a), (b), (c) registrados no `docs/progress.md` com números.
- [ ] Worker Claude real no Quadro dev: 1ª requisição ≤ 30 mil tokens (log `~/.claude/projects/<cwd>/<sessão>.jsonl`). *Parcial: CLI com os mesmos argumentos do worker enxuto, sem o daemon (MCP `quadro` falhou ao subir) = 25.166 tokens. Falta medir com o `quadro` conectado.*

## Fase 3: Troca pelo painel e pelo líder (E2)

### `src/daemon/agents/agentManager.ts` (MODIFICAR)
- `setContext(paneId, context: ContextProfile): Promise<Pane>`: recusa `BUSY` se o agente estiver trabalhando; grava `config.context`; se estiver rodando, `stop` + `start` retomando a sessão (mesmo caminho do `switchAgent` quando a CLI não muda). Publica `pane.updated`.

### `src/shared/protocol.ts` e `src/daemon/handlers.ts` (MODIFICAR)
- RPC `agent.setContext { paneId, context }` → `Pane`.

### `src/shared/mcpSchemas.ts` (MODIFICAR)
- `spawn_worker.fullContext: z.boolean().optional().describe('Load the user\'s skills and MCP servers in this worker. Off by default: workers start lean.')`.

### `src/daemon/orchestration/orchestrator.ts` (MODIFICAR)
- `spawn_worker`: `fullContext === true` → `config.context = 'full'`.

### `src/daemon/orchestration/masterPrompt.ts` (MODIFICAR)
- Linha nova em Workers: "Workers start lean: without the user's skills and MCP servers. Pass fullContext: true only when the task needs one of them."

### `src/shared/teamTemplates.ts`, `src/daemon/panes/teamTemplates.ts`, `src/daemon/panes/duplicateTeam.ts` (MODIFICAR)
- Lead e workers carregam `context` opcional; ao recriar, copiam.

### `src/renderer/panes/agent/AgentChrome.tsx` (MODIFICAR)
- Item no menu do cabeçalho: "Contexto: completo" / "Contexto: enxuto" (marca o atual), desabilitado com o painel trabalhando. Chama `agent.setContext`.
- Chip "enxuto" no cabeçalho quando `effectiveContext === 'lean'`, com título "Sem skills e sem os MCPs do usuário".

### `src/renderer/panes/agent/NewAgentDialog.tsx` (MODIFICAR)
- Seleção "Contexto" com o padrão pela função escolhida.

### `src/renderer/coordinator/CoordinatorFooter.tsx` (MODIFICAR)
- Mesma troca para o Coordenador.

### `src/renderer/panes/agent/Composer.tsx` (MODIFICAR)
- Claude enxuto sem comandos: o menu mostra a frase da tabela de decisões.

### Testes
- `agentManager` (int): `setContext` grava, reinicia com `--resume` e recusa `BUSY`.
- `orchestrator` (int): `spawn_worker` com e sem `fullContext`.
- Modelos de time: ida e volta preserva `context`.

### Verificação Fase 3
- [x] `npm test` e `npm run test:int` verdes.
- [ ] Cenário E2E novo: trocar o perfil pelo menu e ver o chip mudar (CLI falso confere os argumentos). *Escrito (cenário 12, modo `[fake:args]` do fake-claude), não rodado: o Quadro instalado estava aberto.*

## Fase 4: Leituras menores para o modelo (E3)

### `src/shared/limits.ts` (MODIFICAR)
- `MODEL_READ_CAP_BYTES = 16 * 1024`.

### `src/shared/mcpSchemas.ts` (MODIFICAR)
- `read_pane` e `read_worker_output` ganham `maxBytes: z.number().int().min(1024).max(READ_CAP_BYTES).optional()`. Descrições citam o padrão de 16 KB.

### `src/daemon/orchestration/orchestrator.ts` (MODIFICAR)
- `latestCursor`, `readSince`: parâmetro `cap` (padrão `MODEL_READ_CAP_BYTES` nas ferramentas MCP; RPCs da interface passam `READ_CAP_BYTES`).
- `workerResult`: `lastText: capText(st.lastText, MODEL_READ_CAP_BYTES)` e `lastTextTruncated: true` quando cortou.
- `coordinatorTools.ts`: o mesmo para `read_pane` do Coordenador.

### `src/daemon/orchestration/masterPrompt.ts` e `coordinatorPrompt.ts` (MODIFICAR)
- "Results are capped at 16 KB; when lastTextTruncated is true, read the rest with read_worker_output from the returned cursor."

### Testes
- `orchestrator`/`coordinatorTools`: texto de 40 KB → 16 KB + `lastTextTruncated`; `maxBytes: 65536` devolve até 64 KB; `maxBytes` acima do teto é recusado pelo esquema.

### Verificação Fase 4
- [x] `npm test` e `npm run test:int` verdes.
- [ ] E2E sem regressão. *Não rodado: o Quadro instalado estava aberto.*

## Fase 5: Medidor de contexto por painel (E4) e release 0.9.0

### `src/shared/types.ts` (MODIFICAR)
- Evento `{ type: 'context'; used: number; size?: number }` no `AgentEventSchema`.

### `src/daemon/harnesses/claude/claudeEvents.ts` (MODIFICAR)
- Em cada `assistant` com `message.usage`: `used = input_tokens + cache_read_input_tokens + cache_creation_input_tokens`, emite `context` (sem `size`).
- No `result`: `size = modelUsage[<modelo principal>].contextWindow` (o modelo com mais tokens de entrada, se houver mais de um); guarda no estado e emite `context` com `used` e `size`.

### `src/daemon/harnesses/codex/mapEvents.ts` (MODIFICAR)
- `thread/tokenUsage/updated`: `used = last.inputTokens` (confirmar no teste com payload real se `cachedInputTokens` já está dentro de `inputTokens`; se não estiver, somar), `size = modelContextWindow ?? undefined`.

### `src/daemon/harnesses/agy/mapUpdates.ts` (MODIFICAR)
- `usage_update` emite também `{ type: 'context', used, size }`, além do evento `usage` de hoje.

### `src/shared/protocol.ts` (MODIFICAR)
- `AgentStateSchema.context: z.object({ used: z.number(), size: z.number().optional() }).optional()`.

### `src/daemon/agents/agentManager.ts` (MODIFICAR)
- Guarda o último `context` por painel (em memória; `size` persiste entre eventos sem `size`) e repassa o evento à interface. `agent.clear` zera.

### `src/shared/contextMeter.ts` (CRIAR)
- `contextLevel(used, size?): { pct?: number; level: 'ok' | 'warn' | 'high' }`: `warn` ≥ 70%, `high` ≥ 90%; sem `size`, `level: 'ok'` e só o número de tokens ("52 mil").
- `formatTokens(n)`: "52 mil", "1,2 mi".

### `src/shared/contextMeter.test.ts` (CRIAR)
- Limites 69/70/89/90, sem `size`, formatação.

### `src/renderer/panes/agent/ContextMeter.tsx` (CRIAR)
- "Contexto 62%" (ou "52 mil tokens" sem `size`) com a cor do nível; título com "used / size tokens".
- Ao cruzar `warn` pela primeira vez na conversa: aviso inline "Limpar conversa libera espaço", que fecha com ×.

### `src/renderer/panes/agent/AgentChrome.tsx` e `src/renderer/coordinator/CoordinatorFooter.tsx` (MODIFICAR)
- Mostram o `ContextMeter`.

### Release
- `package.json` e `src/shared/version.ts` → `0.9.0`; `docs/Guia-de-Uso.md` (seção "Contexto enxuto e medidor"); `docs/Test-Plan.md` (casos manuais novos); `tools/publish.ps1` → release v0.9.0.

### Verificação Fase 5
- [ ] `npm test`, `npm run test:int` e `npm run test:e2e` verdes (cenário novo: medidor muda com evento `context` do CLI falso).
- [ ] Teste real no Quadro dev: um líder Claude mostra uma % coerente com o log da sessão.
- [ ] Release 0.9.0 publicada com digest conferido (só com autorização do Bruno).

## Notas / Não fazer
- Não usar `--bare` (pula o login) nem `--setting-sources` (pula as permissões e o modelo padrão do usuário).
- Não editar `~/.codex/config.toml`, `~/.claude/settings.json` nem nada da configuração global: tudo é por processo.
- Não desligar o MCP `quadro` em nenhum perfil.
- Não limpar nem compactar a conversa automaticamente.
- Os hooks do usuário continuam em todos os painéis (decisão do Bruno, 2026-12-10).
- Nenhuma lib nova (sem parser TOML).
- Padrões a copiar: reinício com `--resume` do `switchAgent`; testes de argumentos em `claudeArgs.test.ts`; fixtures de eventos em `claudeEvents.test.ts`.
