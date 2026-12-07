# PRD: Quadro — canvas de agentes de IA

> Data: 2026-11-18 · Status: aprovado (dúvidas do §8 decididas em docs/Spec.md)

## 1. Problema
Quem trabalha com vários agentes de código (Claude Code, Codex, Antigravity) acaba com uma dúzia de janelas de terminal soltas, sem visão do que cada agente está fazendo, sem saber quem terminou e sem jeito de um agente delegar trabalho a outro. O Quadro junta tudo num canvas infinito por projeto e dá a um agente "master" ferramentas para criar, comandar e esperar "workers".

## 2. Objetivo e resultado esperado
- Abrir um projeto e, em menos de 10 s, ter um canvas com um master pronto para receber o pedido.
- Master consegue criar ≥ 3 workers (de agentes diferentes) em paralelo, esperar o primeiro que terminar e ler o resultado, sem intervenção manual.
- Fechar a janela e reabrir **não mata** agentes nem terminais em execução (eles vivem no daemon).
- Ao reabrir o app depois de reiniciar o PC, o canvas volta igual e cada agente pode ser retomado pela sessão (`--resume`/`thread/resume`/`session/load`).

## 3. Usuários e cenários de uso
- **Bruno (único usuário)**, Windows 11, monitor grande: abre um repositório, pede ao master "investigue o bug X com um worker Codex e escreva o teste com um worker Claude", acompanha os panes no canvas, lê notas, intervém digitando direto num worker quando quer.

## 4. Escopo
### Dentro (MVP)
- **Canvas infinito por projeto** (tabs = projetos): pan, zoom, mover/redimensionar panes, grupos visuais nomeados, número visível por pane.
- **Tipos de pane**: terminal (shell), agente (Claude Code, Codex, Antigravity), nota Markdown, label.
- **Daemon persistente** separado da UI: dono dos PTYs, dos processos dos agentes e do estado; a UI é cliente.
- **Adaptadores de agente** (interface comum "harness"): iniciar turno, stream de eventos, fim de turno confiável, interromper, retomar sessão, injetar MCP.
- **MCP de orquestração** (~17 tools) para o master: workers, terminais, notas, avisos ao usuário, listagem/leitura de panes.
- **Persistência**: layout do canvas, panes, sessões e transcript resumido em SQLite.
- **Notificações** do Windows quando um agente termina ou pede atenção/aprovação.
- **Aprovações**: pedidos de permissão dos agentes aparecem no pane para aprovar/negar.

### Fora (não fazer agora)
- macOS/Linux; celular/relay remoto; acesso pela rede/LAN
- Pane de browser/webview, screenshots, simuladores
- Integração GitHub (PR, CI), worktrees automáticos, agenda/cron
- Roles customizáveis, coordinator global, voz, computer-use
- Contas múltiplas por agente, painel de uso/cotas
- Outros agentes além dos três (Cursor, Devin, Grok etc.)
- Telemetria de qualquer tipo
- Instalador/auto-update (MVP roda via `npm start`/build local; instalador entra depois)

## 5. Restrições
- Stack: TypeScript, Electron + React + Vite (UI), daemon Node.js 24, node-pty, xterm.js, `node:sqlite`, `@modelcontextprotocol/sdk`.
- Custo: zero além das assinaturas que o usuário já tem nos CLIs.
- Onde roda: desktop Windows 11, local. Repositório privado no GitHub.
- Autenticação: **só o login já feito em cada CLI**; o Quadro nunca lê nem guarda tokens.

## 6. Contexto técnico encontrado

### Ambiente local (verificado 2026-11-18)
| Ferramenta | Versão | Caminho |
|---|---|---|
| Node | 24.13.0 | `C:\Program Files\nodejs\node.exe` |
| npm | 11.8.0 | (pnpm não instalado) |
| Claude Code | 2.1.327 | `%USERPROFILE%\.local\bin\claude.exe` |
| Codex CLI | 0.167.0 | `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` |
| Antigravity CLI (`agy`) | 1.5.11 | `%LOCALAPPDATA%\agy\bin\agy.exe` |
| git / gh | 2.52 / 2.87.3 | |

### Código existente para reutilizar / copiar padrão
- Nenhum código no repositório ainda.
- Notas de design (fora do repo) descrevem arquitetura de um produto similar; usar só como inspiração conceitual.

### Arquitetura proposta
```
Electron (UI React)  ──WebSocket 127.0.0.1 + token──>  Daemon (Node 24)
                                                       ├─ PTYs (node-pty) + espelho @xterm/headless
                                                       ├─ Harnesses: claude | codex | agy
                                                       ├─ Control API HTTP 127.0.0.1 (MCP + hooks)
                                                       └─ SQLite (node:sqlite)
Agente master ──stdio──> quadro-mcp (script Node) ──HTTP + token + paneId──> Daemon
```
- Daemon em **Node 24 do sistema** (não `ELECTRON_RUN_AS_NODE`), para podermos desligar o fuse `RunAsNode` do Electron. node-pty é compilado para o ABI do Node 24, e só o daemon o carrega. A UI não carrega módulos nativos.
- O servidor MCP é um repassador fino: valida a entrada (zod) e encaminha ao daemon. Toda a lógica fica no daemon.

### Integração dos agentes (com fonte)

**Claude Code: CLI em modo stream-json, processo de longa duração**
- `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --mcp-config <json> --settings <json> --permission-mode <m> [--resume <session-id>] [--append-system-prompt <txt>]` — fonte: https://code.claude.com/docs/en/headless
- O stream começa com `system/init` (modelo, `mcp_servers` com status, `mcp_server_errors`) e cada turno termina com uma mensagem `result` (texto, custo, `session_id`). Esse `result` é o sinal de fim de turno, sem heurística.
- Tokens chegam como `stream_event` com `event.delta.type == "text_delta"`.
- Retomar: `--resume <session_id>` ou o caminho do `.jsonl`.
- Permissões em `-p`: sem host, o que precisa de aprovação é negado. Dá para usar `--permission-prompt-tool` (uma tool MCP do Quadro que pergunta ao usuário) ou um hook `PermissionRequest`.
- Hooks HTTP também podem ser usados (`"type": "http"`, `url`, `headers`, `allowedEnvVars`; o payload traz `session_id`, `transcript_path`, `cwd`, `hook_event_name`). Eventos úteis: `Stop`, `Notification`, `PermissionRequest`, `SessionStart`. Fonte: https://code.claude.com/docs/en/hooks
- **Não usar `--bare`**: ele ignora o login OAuth (exige API key).
- **Política:** a doc do Agent SDK diz: *"Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."* O Quadro é de uso pessoal e não oferece login: só executa o `claude` que o próprio usuário instalou e autenticou. Por isso **não** usamos o pacote `@anthropic-ai/claude-agent-sdk` (que é voltado a produtos com API key), e sim o CLI direto. Fonte: https://code.claude.com/docs/en/agent-sdk/overview

**Codex: `codex app-server` (JSON-RPC sobre stdio)**
- O app-server é o mesmo binário rodando como servidor, com eventos token a token. O `@openai/codex-sdk` embrulha `codex exec --json` e só emite rajadas por item, então não o usamos.
- Métodos: `initialize` (capabilities), `thread/start`, `thread/resume`, `thread/fork`, `turn/start`, notificação `turn/completed`; aprovação servidor→cliente `item/commandExecution/requestApproval` (respostas `accept`/`decline`/`cancel`); `account/read`; `config/read`; `mcpServerStatus/list`. Fonte: https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md
- Os tipos exatos saem de `codex app-server generate-ts` (versão instalada 0.167.0): gerar e versionar em `src/daemon/harnesses/codex/protocol/`.
- MCP por turno: `-c mcp_servers.quadro.command=...` na linha de comando do app-server (override de config.toml) ou via `config/*`. Detalhar na Spec.
- Cuidados: o stdin EOF encerra o app-server (fechar só depois de matar a árvore de processos no Windows); ignorar linhas não-JSON; uso pode chegar antes de `turn/started`.

**Antigravity: `agy acp` (Agent Client Protocol sobre stdio)**
- `agy acp [--add-dir <dir>] [--dangerously-skip-permissions] [--disable-telemetry]` sobe um servidor ACP. Verificado localmente com `agy acp --help`.
- ACP padrão: `initialize` → `session/new { cwd, mcpServers }` (MCP **por sessão**, sem mexer em arquivos de config) → `session/prompt` (resolve quando o turno termina, com `stopReason`) → notificações `session/update` (chunks de mensagem, tool calls, plano) → `session/request_permission` (cliente responde) → `session/cancel` → `session/load` para retomar. Lib: `@agentclientprotocol/sdk`. Fonte: https://agentclientprotocol.com
- Alternativa se o ACP falhar: `agy -p --input-format stream-json --output-format stream-json` (também disponível no 1.5.11).
- Passar `--disable-telemetry` sempre.

### Por que todos os agentes em modo estruturado
Os três têm protocolo estruturado (stream-json, JSON-RPC, ACP), e isso dá **fim de turno exato**, saída limpa para `read_worker_output` e aprovações tratáveis. Não é preciso adivinhar estado pela tela. O pane de agente renderiza um chat próprio (mensagens, tool calls, aprovações). Quem quiser a TUI original abre um **pane de terminal** e roda `claude`/`codex`/`agy` manualmente (fica fora da orquestração).

### Outras libs (versões a confirmar na Spec)
- `node-pty` (ConPTY no Windows), `@xterm/xterm` + `@xterm/addon-fit`, `@xterm/headless` (espelho de tela no daemon para `read_terminal_output`)
- `@modelcontextprotocol/sdk`, `zod`
- `@agentclientprotocol/sdk`
- `ws` (UI⇄daemon)
- Markdown: `react-markdown` + `remark-gfm`; editor de nota simples (textarea + preview) no MVP
- Electron: `@electron/fuses` para desligar `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments` e ligar integridade do ASAR + `OnlyLoadAppFromAsar`

### Repositórios de referência
- https://github.com/openai/codex (app-server)
- https://github.com/agentclientprotocol (ACP: spec e SDK TS)
- https://github.com/microsoft/node-pty, https://github.com/xtermjs/xterm.js

## 7. Requisitos

### Funcionais
- **RF1 Projetos/tabs:** abrir um diretório como projeto (tab); lembrar tabs abertas e projetos recentes.
- **RF2 Canvas:** pan (arrastar fundo / espaço+arrastar), zoom (Ctrl+roda, 10%–200%), mover/redimensionar panes, foco por clique, número visível por pane, grupos com título, "arrumar em grade".
- **RF3 Pane terminal:** shell (PowerShell padrão) no cwd do projeto, com resize, scrollback, copiar/colar.
- **RF4 Pane agente:** escolher agente (Claude/Codex/agy) e modelo; enviar mensagem; ver stream de resposta, tool calls e estado (ocioso, trabalhando, aguardando aprovação, erro); interromper; aprovar/negar permissões; retomar sessão anterior.
- **RF5 Pane nota:** Markdown editável, salvo no SQLite.
- **RF6 Master:** um pane agente pode ser marcado como master; recebe o MCP de orquestração e um prompt de sistema explicando as ferramentas.
- **RF7 MCP de orquestração** (escopo: o master só controla os próprios workers e terminais):
  `list_panes`, `read_pane`, `spawn_worker {agent, prompt, title?, model?}`, `send_to_worker`, `wait_for_worker {timeoutMs}`, `wait_for_any {ids, timeoutMs}`, `read_worker_output {sinceCursor?}`, `list_workers`, `interrupt_worker`, `close_worker`, `spawn_terminal {command?, cwd?}`, `send_terminal_input`, `read_terminal_output {sinceLine?}`, `wait_for_terminal_pattern {regex, timeoutMs ≤ 300000}`, `close_terminal`, `create_note {title, body}`, `notify_user {message}`.
- **RF8 Layout automático:** worker novo aparece ao lado do master, sem sobrepor panes existentes.
- **RF9 Persistência e retomada:** o daemon sobrevive ao fechamento da janela; a UI reconecta e reconstrói o estado. Após reiniciar, os panes voltam e os agentes podem ser retomados pelo id de sessão.
- **RF10 Notificações:** toast do Windows quando um worker/master termina um turno ou pede aprovação, e a janela não está em foco.
- **RF11 Bandeja:** fechar a janela minimiza para a bandeja; "Sair" pergunta se encerra o daemon e os agentes.

### Não funcionais
- **RNF1 Segurança:** daemon e control API só em 127.0.0.1, com token aleatório por instalação (arquivo com ACL do usuário); rejeitar requisições com header `Origin`; MCP autenticado por token + paneId; fuses do Electron endurecidos; `contextIsolation` ligado, sem `nodeIntegration`, preload mínimo.
- **RNF2 Privacidade:** nenhuma telemetria; nenhum dado sai da máquina exceto pelos CLIs.
- **RNF3 Limites:** toda leitura de saída tem limite (64 KB por padrão) e cursor; ring buffer por terminal (ex.: 5.000 linhas).
- **RNF4 Robustez:** matar a árvore de processos do agente no Windows ao fechar o pane; detectar processo que morreu e mostrar no pane; o daemon reinicia sozinho se cair (a UI relança).
- **RNF5 Desempenho:** 12 panes ativos com pan/zoom a 60 fps; panes fora da viewport não renderizam xterm (só miniatura/estado).
- **RNF6 Testes:** Vitest nos módulos de lógica (protocolos, layout, MCP, store); testes de integração dos harnesses com CLIs falsos (scripts que imitam stream-json/JSON-RPC/ACP).

## 8. Riscos e dúvidas em aberto
- [ ] **Política Anthropic:** uso do `claude -p` com login de assinatura dentro de uma ferramenta pessoal. Mitigação: o Quadro não oferece login nem distribui o produto; só executa o CLI do usuário. Se isso mudar, há fallback: pane de terminal com a TUI real.
- [ ] **Permissões do Claude em `-p`:** escolher entre `--permission-prompt-tool` (tool MCP do Quadro) e hook `PermissionRequest` HTTP. Decidir na Spec com um spike.
- [ ] **MCP por turno no Codex:** confirmar se `-c mcp_servers.<nome>.*` no `codex app-server` funciona com a 0.167.0 (spike na Fase dos harnesses).
- [ ] **ACP do agy:** confirmar se `session/new` aceita `mcpServers` stdio e se `session/load` funciona na 1.5.11 (spike).
- [ ] **Daemon no Node do sistema:** exige Node 24 instalado. Para um futuro instalador, embutir `node.exe`.
- [ ] **`node:sqlite`** no Node 24 ainda emite aviso de experimental? Confirmar; alternativa: `better-sqlite3`.
- [ ] **Canvas próprio vs biblioteca** (ex.: transform CSS manual vs `@xyflow/react`). Recomendação: próprio (panes são janelas pesadas, não nós de grafo). Decidir na Spec.
- [ ] Nome do executável/AppId e ícone.
