# Spec: Quadro — canvas de agentes de IA (MVP)

> Baseada em `docs/PRD.md` · Data: 2026-11-18

## Overview
App Electron (Windows 11) com canvas infinito por projeto, onde terminais e agentes (Claude Code, Codex, Antigravity) rodam em panes. Um daemon Node 24 separado é dono de PTYs, agentes e estado. Um agente master orquestra workers pelo MCP `quadro`. O plano vai da base para a superfície: scaffold → daemon → terminais → UI → harnesses → orquestração → ciclo de vida → endurecimento.

## Decisões que fecham as dúvidas do PRD

| Dúvida (PRD §8) | Decisão |
|---|---|
| Permissões do Claude em `-p` | `--permission-prompt-tool mcp__quadro__permission_prompt`. Todo pane Claude recebe o MCP `quadro` (o worker só vê essa tool, o master vê todas). Hook `PermissionRequest` HTTP fica como fallback se o spike da Fase 5 falhar. |
| MCP por turno no Codex | `-c mcp_servers.quadro.*` na linha de comando do `codex app-server`. Spike na Fase 7; fallback: `config/batchWrite` se existir, ou `CODEX_HOME` próprio por pane. |
| ACP do agy | `session/new { mcpServers }` + `session/load`. Spike na Fase 8; fallback: `agy -p --input-format stream-json`. |
| `node:sqlite` | Mantido. No Node 24.13 ainda emite `ExperimentalWarning` (verificado em 2026-11-18). O daemon é iniciado com `--disable-warning=ExperimentalWarning`. Sem `better-sqlite3`: assim o único módulo nativo é o node-pty. |
| Canvas próprio vs lib | Próprio, com transform CSS (`translate + scale`) num único contêiner. Não usar `@xyflow/react`. |
| Nome/AppId/ícone | Nome `Quadro`, AppId `dev.bruno.quadro`, executável `Quadro.exe`. Ícone provisório gerado (quadrado com grade 2×2) na Fase 11. |

### Refinamentos de segurança em relação ao PRD
- **Token por pane, não `token + paneId`.** Cada pane de agente recebe um token aleatório próprio (capability). O daemon mapeia token → paneId → papel (master/worker). Com isso um worker não consegue se passar pelo master trocando o `paneId`.
- **A UI não fala direto com o daemon pelo renderer.** O processo main do Electron abre o WebSocket (cliente Node, sem header `Origin`) e repassa para o renderer por `MessagePort`. O daemon rejeita **qualquer** requisição com `Origin`, o que bloqueia páginas de browser.
- **Segredo fora de argv e de arquivos.** O token do pane vai só no env do processo do agente (`QUADRO_PANE_TOKEN`) e é repassado ao MCP por expansão de variável (Claude), `env_vars` (Codex) ou `env` em memória (ACP).

## Versões (verificadas no npm em 2026-11-18)

| Pacote | Versão | Uso |
|---|---|---|
| electron | 45.3.4 | app |
| electron-vite | 6.0.0 | build main/preload/renderer |
| vite | 8.3.8 | bundler (também daemon e mcp) |
| @vitejs/plugin-react | 6.3.0 | renderer |
| react / react-dom | 19.3.1 | UI |
| typescript | **6.0.3** | fixar a 6.x: a 7.0 é o port nativo, e o tooling (vite/vitest) ainda não foi validado com ela |
| zustand | 5.1.0 | estado da UI |
| @xterm/xterm | 6.0.0 | terminal na UI |
| @xterm/addon-fit | 0.11.0 | resize |
| @xterm/headless | 6.0.0 | espelho de tela no daemon |
| @xterm/addon-serialize | 0.14.0 | replay de tela ao reconectar |
| node-pty | 1.1.0 | PTY (N-API, prebuild; independe do ABI) |
| ws / @types/ws | 8.23.0 / 8.18.2 | UI⇄daemon |
| @modelcontextprotocol/sdk | 1.32.2 | servidor MCP stdio |
| zod | 4.6.7 | validação (peer do MCP SDK aceita ^4) |
| @agentclientprotocol/sdk | 2.8.0 | cliente ACP (agy) |
| react-markdown / remark-gfm | 10.1.0 / 4.0.1 | notas e mensagens |
| vitest | 5.1.1 | testes |
| electron-builder | 26.18.0 | pacote `--dir` + fuses (Fase 11) |
| @electron/fuses | 2.1.3 | só se o `electronFuses` do builder não cobrir algum fuse |

Fixar versões exatas no `package.json` (sem `^`). Nenhuma outra lib sem registrar aqui.

## Estrutura de pastas

```
Quadro/
├── package.json · tsconfig*.json · electron.vite.config.ts · vite.node.config.ts · vitest.config.ts
├── electron-builder.yml                 (Fase 11)
├── src/
│   ├── shared/      tipos e schemas zod comuns (UI, daemon, mcp)
│   ├── daemon/      processo Node 24: servidor, store, pty, harnesses, orquestração
│   ├── mcp/         servidor MCP stdio "quadro" (repassador fino)
│   ├── main/        processo main do Electron
│   ├── preload/     ponte mínima (só MessagePort)
│   └── renderer/    React
├── tests/fakes/     CLIs falsos (claude/codex/agy) para testes de integração
└── docs/            PRD, Spec, progress
```

Dados em `%APPDATA%\Quadro\` (dev: `%APPDATA%\Quadro-dev\`): `quadro.db`, `token`, `daemon.json`, `logs\`, `run\`.

---

## Fase 1: Scaffold e tooling

### `package.json` (CRIAR)
- `"type": "module"`, `"main": "out/main/index.js"`, `engines.node: ">=24.13"`.
- Scripts:
  - `dev`: `npm run build:node && electron-vite dev`
  - `build`: `npm run build:node && electron-vite build`
  - `build:node`: `vite build -c vite.node.config.ts` (gera `out/daemon/index.mjs` e `out/mcp/index.mjs`)
  - `typecheck`: `tsc -p tsconfig.node.json --noEmit && tsc -p tsconfig.web.json --noEmit`
  - `test`: `vitest run` · `test:int`: `vitest run --project integration`
  - `package` (Fase 11): `npm run build && electron-builder --dir`
- Dependências com as versões da tabela acima.

### `tsconfig.json`, `tsconfig.node.json`, `tsconfig.web.json` (CRIAR)
- Base: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `module/moduleResolution: "NodeNext"` (node) e `"Bundler"` (web), `target: ES2024`.
- `node` inclui `src/{shared,daemon,mcp,main,preload}`, `types: ["node"]`.
- `web` inclui `src/{shared,renderer}`, `lib: ["DOM","ES2024"]`, `jsx: "react-jsx"`.

### `electron.vite.config.ts` (CRIAR)
- `main` → `src/main/index.ts`, `preload` → `src/preload/index.ts` (formato CJS: preload com sandbox não carrega ESM), `renderer` → `src/renderer` com `@vitejs/plugin-react`.
- `externalizeDepsPlugin` no main; **node-pty nunca entra no main**.

### `vite.node.config.ts` (CRIAR)
- Build SSR/lib com duas entradas: `src/daemon/index.ts` → `out/daemon/index.mjs` e `src/mcp/index.ts` → `out/mcp/index.mjs`.
- `ssr.noExternal: true` (bundle de tudo) **exceto** `node-pty` e `node:*`. Assim o pacote final só precisa de `node-pty` em disco.

### `vitest.config.ts` (CRIAR)
- Dois projetos: `unit` (`src/**/*.test.ts`, ambiente node; `src/renderer/**/*.test.ts(x)` com `happy-dom` **não**: testar só lógica pura do renderer em node) e `integration` (`tests/**/*.int.test.ts`, timeout 30 s).

### `src/shared/limits.ts` (CRIAR)
- Constantes: `READ_CAP_BYTES = 64 * 1024`, `TERMINAL_RING_LINES = 5000`, `TRANSCRIPT_MAX_ITEMS = 2000`, `ITEM_TEXT_CAP = 64 * 1024`, `WAIT_MAX_MS = 300_000`, `WS_MAX_PAYLOAD = 4 * 1024 * 1024`.

### `src/shared/ids.ts` (CRIAR)
- `newId(prefix: 'prj'|'pane'|'grp'|'ses'): string` com `crypto.randomUUID()` (sem nanoid).
- `newSecret(): string` → 32 bytes `randomBytes` em base64url.

### `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/index.html`, `src/renderer/main.tsx`, `src/renderer/App.tsx` (CRIAR, versão mínima)
- Janela que mostra "Quadro". Configuração final de segurança entra na Fase 4 e na Fase 11.

### `.gitignore`, `README.md` (CRIAR)
- Ignorar `node_modules/`, `out/`, `dist/`, `*.log`, `.env*`.
- `git init`, branch `main`. Repositório privado no GitHub só quando o usuário pedir.

### Verificação Fase 1
- [x] `npm install` sem erro (node-pty instala pelo prebuild, sem node-gyp)
- [x] `npm run typecheck` sem erro
- [x] `npm run build` gera `out/main`, `out/preload`, `out/renderer`, `out/daemon/index.mjs`, `out/mcp/index.mjs`
- [x] `npm test` roda (um teste de `ids.ts`)
- [x] `npm run dev` abre a janela

---

## Fase 2: Daemon core (config, segurança, store, servidor)

### `src/shared/protocol.ts` (CRIAR)
- Envelope UI⇄daemon (zod):
  - `{ t: 'req', id: number, method: string, params: unknown }`
  - `{ t: 'res', id: number, ok: true, result } | { t: 'res', id, ok: false, error: { code, message } }`
  - `{ t: 'evt', topic: string, data: unknown }`
- Mapa tipado `Methods` (nome → schema de params e de result) e `Topics` (nome → schema de data). Cada fase acrescenta seus métodos aqui.
- Métodos desta fase: `daemon.hello`, `daemon.shutdown`, `projects.list|open|close|recent`, `panes.list|create|update|delete`, `groups.create|update|delete`, `notes.get|save`.
- Tópicos: `pane.created|updated|deleted`, `project.updated`.

### `src/shared/types.ts` (CRIAR)
- `Project { id, path, name, openedAt, isOpen, viewport: { x, y, zoom } }`
- `PaneKind = 'terminal'|'agent'|'note'|'label'`
- `Pane { id, projectId, kind, title, number, rect: { x, y, w, h }, groupId?, ownerPaneId?, createdAt, config }` onde `config` depende do tipo (agent: `{ agent, model?, role: 'master'|'worker'|'solo', permissionMode, sessionId? }`; terminal: `{ shell, cwd, command? }`).
- `Group { id, projectId, title, rect }`.
- `number` = menor inteiro livre ≥ 1 dentro do projeto.

### `src/daemon/config/paths.ts` (CRIAR)
- `dataDir()` → `%APPDATA%\Quadro` ou `Quadro-dev` se `QUADRO_DEV=1`; cria `logs\` e `run\`.
- `daemonInfoPath()`, `tokenPath()`, `dbPath()`.

### `src/daemon/security/token.ts` + `acl.ts` (CRIAR)
- `loadOrCreateToken()`: lê `token`; se não existir, cria com `newSecret()` e aplica ACL.
- `restrictToCurrentUser(path)`: `icacls <path> /inheritance:r /grant:r "%USERNAME%:F"` via `execFile` (sem shell). Teste: depois de aplicar, `icacls` lista só o usuário.
- `safeEqual(a, b)` com `timingSafeEqual`.

### `src/daemon/store/db.ts` + `migrations.ts` (CRIAR)
- `openDb(path)` → `DatabaseSync`, `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`.
- Migrations versionadas (`PRAGMA user_version`). Tabelas: `projects`, `panes` (config em JSON), `groups`, `notes (pane_id PK, body, updated_at)`, `transcript (pane_id, seq, kind, json, ts)` com índice `(pane_id, seq)`, `settings (key PK, json)`.

### `src/daemon/store/repos/*.ts` (CRIAR)
- `projectsRepo`, `panesRepo`, `groupsRepo`, `notesRepo`, `transcriptRepo`, `settingsRepo`: funções puras sobre o `DatabaseSync`, com statements preparados.
- `transcriptRepo.append(paneId, items)` corta para os últimos `TRANSCRIPT_MAX_ITEMS` e limita cada texto a `ITEM_TEXT_CAP`.

### `src/daemon/server/http.ts` (CRIAR)
- `http.createServer` em `127.0.0.1`, porta 0 (aleatória).
- Middleware para **toda** requisição: rejeitar se tem header `Origin` (403); rejeitar se o `Host` não for `127.0.0.1:<porta>` (proteção contra DNS rebinding).
- `GET /health` (com token) → `{ pid, version, uptime }`.
- Rotas `/control/*` ficam na Fase 9.

### `src/daemon/server/ws.ts` + `rpc.ts` (CRIAR)
- `WebSocketServer({ server, path: '/ui', maxPayload: WS_MAX_PAYLOAD })`; autenticação no upgrade pelo header `Authorization: Bearer <token>`; mesma regra de `Origin`.
- `RpcRouter`: `register(method, handler)`, valida `params` com o schema de `protocol.ts`, responde `res`; `broadcast(topic, data)` para todas as conexões.
- Erros com `code` estável (`BAD_REQUEST`, `NOT_FOUND`, `FORBIDDEN`, `INTERNAL`).

### `src/daemon/lifecycle/lock.ts` (CRIAR)
- Instância única: ao iniciar, ler `daemon.json`; se o PID existe e `/health` responde, sair com código 3 ("já rodando").
- Ao subir, gravar `daemon.json` (`{ pid, port, version, startedAt }`, sem o token) e aplicar a ACL.

### `src/daemon/log.ts` (CRIAR)
- Logger JSON em `logs\daemon.log`, rotação simples por tamanho (5 MB × 3). Nunca logar tokens nem conteúdo de prompts (só tamanhos e ids).

### `src/daemon/index.ts` (CRIAR)
- Ordem: paths → lock → token → db+migrations → http+ws → registrar handlers → gravar `daemon.json` → log "ready".
- `SIGINT`/`daemon.shutdown`: fechar ws, matar filhos (Fases 3+), fechar o db, apagar `daemon.json`.

### Verificação Fase 2
- [ ] Unit: migrations aplicam em DB `:memory:` e são idempotentes
- [ ] Unit: repos (CRUD de projeto/pane/nota; corte do transcript)
- [ ] Unit: `rpc.ts` rejeita params inválidos com `BAD_REQUEST`
- [ ] Int: daemon sobe; `/health` sem token → 401; com `Origin` → 403; com token → 200
- [ ] Int: segunda instância sai com código 3
- [ ] `token` e `daemon.json` com ACL só do usuário (`icacls`)

---

## Fase 3: Terminais (PTY no daemon)

### `src/daemon/pty/shells.ts` (CRIAR)
- `defaultShell()` → `pwsh.exe` se existir no PATH, senão `powershell.exe`. Lista para a UI: pwsh, powershell, cmd, Git Bash (se instalado).

### `src/daemon/pty/killTree.ts` (CRIAR)
- `killTree(pid): Promise<void>` → `taskkill /PID <pid> /T /F` via `execFile`; ignora "processo não encontrado".

### `src/daemon/pty/mirror.ts` (CRIAR)
- `TerminalMirror` com `@xterm/headless` (`scrollback: TERMINAL_RING_LINES`, `allowProposedApi: true`) e `SerializeAddon`.
- `write(data)`, `resize(cols, rows)`, `serialize(): string` (para replay), `readLines(sinceLine?, capBytes): { text, nextLine, truncated }`: lê o buffer normal pela linha absoluta, corta em `READ_CAP_BYTES`.

### `src/daemon/pty/ptyManager.ts` (CRIAR)
- `open({ paneId, shell, cwd, cols, rows, command? }) → TerminalHandle`: `pty.spawn` com `useConpty: true`, env herdado + `TERM_PROGRAM=Quadro`. Se `command`, escreve `command\r` após o primeiro output.
- Saída: alimenta o mirror e emite `term.output { paneId, data }` com coalescência de 16 ms (agrupa chunks).
- `input(paneId, data)`, `resize(paneId, cols, rows)`, `close(paneId)` → `killTree` + `dispose`.
- `onExit` → evento `term.exit { paneId, code }`; o pane continua existindo com o estado "encerrado" e botão "reiniciar".
- `attach(paneId)` → `{ snapshot: mirror.serialize(), cols, rows, alive }`.
- Observadores de padrão (para a Fase 9): `waitForPattern(paneId, regex, timeoutMs)`, que testa o texto novo do mirror a cada flush.

### `src/shared/protocol.ts` (MODIFICAR)
- Métodos: `term.open|attach|input|resize|close|restart`, `shells.list`. Tópicos: `term.output`, `term.exit`.

### Verificação Fase 3
- [x] Unit: `mirror.readLines` respeita cursor, cap e `truncated`
- [x] Int: abrir `cmd.exe /c echo quadro-ok` → `term.output` contém `quadro-ok` e chega `term.exit`
- [x] Int: `waitForPattern(/ready/)` resolve quando o shell imprime `ready` e rejeita no timeout
- [x] Int: `close` mata a árvore (filho `ping -t` some do `tasklist`)

---

## Fase 4: UI shell — Electron main, ponte, canvas, terminal e nota

### `src/main/daemonLauncher.ts` (CRIAR)
- `ensureDaemon(): Promise<{ port, token }>`:
  1. lê `daemon.json`; se `/health` responde, usa;
  2. senão, acha `node.exe` (`where node`), confere `node --version` ≥ 24.13 (erro amigável se não tiver) e faz spawn de `node --disable-warning=ExperimentalWarning <out/daemon/index.mjs>` com `detached: true`, `stdio: 'ignore'`, `windowsHide: true`, `unref()`;
  3. espera `daemon.json` + `/health` (até 10 s).
- Lê o token do arquivo (main roda como o mesmo usuário).
- Dev: `QUADRO_DEV=1`.

### `src/main/daemonBridge.ts` (CRIAR)
- Abre `ws://127.0.0.1:<port>/ui` com `Authorization`.
- Cria `MessageChannelMain`; envia `port2` ao renderer com `webContents.postMessage('quadro:port', null, [port2])`; repassa mensagens nos dois sentidos **sem interpretar** (exceto `daemon.shutdown`, que só o main pode enviar).
- Reconexão com backoff (250 ms → 5 s). Se cair 3 vezes seguidas, chama `ensureDaemon()` de novo (RNF4) e avisa o renderer (`{ t: 'bridge', state }`).

### `src/main/window.ts` + `security.ts` (CRIAR)
- `BrowserWindow`: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `spellcheck: false`.
- `setWindowOpenHandler` → `deny`; links `http(s)` abrem com `shell.openExternal` só depois de validar o esquema. `will-navigate` bloqueado.
- `session.setPermissionRequestHandler` nega tudo, exceto `clipboard-sanitized-write`.
- CSP no `index.html`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'`.

### `src/preload/index.ts` (CRIAR)
- Só isto: `ipcRenderer.on('quadro:port', e => window.postMessage('quadro:port', '*', e.ports))`. Sem `contextBridge` de APIs.

### `src/main/index.ts` (MODIFICAR)
- `app.requestSingleInstanceLock()`; segunda instância foca a janela.
- `ensureDaemon` → janela → bridge.

### `src/renderer/daemon/client.ts` (CRIAR)
- Recebe o `MessagePort`; `call<M>(method, params): Promise<Result<M>>` tipado pelo `protocol.ts`; `on(topic, cb)`; fila de chamadas enquanto desconectado; estado `connected|reconnecting`.

### `src/renderer/state/store.ts` (CRIAR)
- zustand com slices: `projects`, `panes` (por projeto), `groups`, `viewport` (por projeto), `ui` (pane em foco, seleção, modal).
- Atualizações chegam por evento (`pane.*`); ações otimistas para mover/redimensionar, com persistência em debounce de 300 ms.

### `src/renderer/canvas/viewport.ts` (CRIAR, lógica pura + testes)
- `screenToWorld`, `worldToScreen`, `zoomAt(viewport, point, delta)` com limites 0,1–2,0, `isVisible(rect, viewport, screenSize, margin)`.

### `src/renderer/canvas/Canvas.tsx` (CRIAR)
- Contêiner com `transform: translate(x,y) scale(z)`; pan arrastando o fundo, com espaço+arrastar, ou com o botão do meio; zoom com Ctrl+roda ancorado no cursor; fundo com grade em CSS.
- Renderiza `Group` e `PaneFrame` para cada item.

### `src/renderer/canvas/PaneFrame.tsx` + `useDragResize.ts` (CRIAR)
- Moldura com barra de título (número, título editável, tipo/agente, estado, botão fechar), alças de resize nas bordas e cantos, foco por clique (z-index), tamanho mínimo 320×200.
- Panes fora da viewport (`isVisible` falso) renderizam só o placeholder (título + estado), sem montar xterm (RNF5).

### `src/renderer/canvas/Group.tsx` (CRIAR)
- Retângulo com título; arrastar o título move o grupo e os panes contidos. Criar grupo a partir da seleção (Shift+clique).

### `src/renderer/canvas/arrange.ts` (CRIAR, lógica pura + testes)
- `arrangeGrid(panes, origin, gap): Rect[]` ("arrumar em grade", colunas = `ceil(sqrt(n))`).

### `src/renderer/panes/TerminalPane.tsx` (CRIAR)
- xterm.js + FitAddon; no mount chama `term.attach` e escreve o `snapshot`, depois assina `term.output` do pane.
- Resize com `ResizeObserver` → fit → `term.resize` (debounce de 100 ms).
- Copiar/colar: Ctrl+Shift+C/V e clique direito (cola).

### `src/renderer/panes/NotePane.tsx` + `LabelPane.tsx` (CRIAR)
- Nota: alterna entre editar (textarea) e ver (react-markdown + remark-gfm, sem HTML cru: `skipHtml`); salva com debounce de 500 ms (`notes.save`).
- Label: texto grande editável, sem moldura pesada.

### `src/renderer/tabs/TabBar.tsx` + `ProjectPicker.tsx` (CRIAR)
- Tabs = projetos abertos; "+" abre o seletor (recentes + "Abrir pasta…", que pede ao main um `dialog.showOpenDialog` pela única IPC extra: `quadro:pick-folder` via `ipcRenderer.invoke` exposto **só** como mensagem no MessagePort de controle do main). Ver Notas.
- Menu de contexto do canvas: "Novo terminal", "Novo agente" (desabilitado até a Fase 6), "Nova nota", "Novo label", "Arrumar em grade".

### Verificação Fase 4
- [x] Unit: `viewport.ts` e `arrange.ts`
- [ ] (parcial: abrir projeto, 3 terminais e 1 nota renderizam; mover/redimensionar/zoom/pan só cobertos por testes unitários, falta conferência manual) `npm run dev`: abrir pasta → tab; criar 3 terminais e 1 nota; mover, redimensionar, zoom e pan funcionam
- [x] Fechar a janela (sem bandeja ainda) e rodar `npm run dev` de novo: os terminais continuam vivos e com a tela restaurada
- [x] Matar o daemon pelo Gerenciador de Tarefas: a UI mostra "reconectando" e relança o daemon
- [x] DevTools: `window.require`/`process` indefinidos no renderer

---

## Fase 5: Harness comum + Claude Code

### `src/daemon/harnesses/types.ts` (CRIAR)
```ts
export type AgentKind = 'claude' | 'codex' | 'agy';
export type AgentStatus = 'starting' | 'idle' | 'working' | 'awaiting_approval' | 'error' | 'exited';
export type AgentEvent =
  | { type: 'session'; sessionId: string; model?: string }
  | { type: 'status'; status: AgentStatus; detail?: string }
  | { type: 'user'; text: string }
  | { type: 'text.delta'; itemId: string; delta: string }
  | { type: 'text.done'; itemId: string; text: string }
  | { type: 'tool.start'; itemId: string; name: string; input: unknown }
  | { type: 'tool.end'; itemId: string; ok: boolean; output?: string }
  | { type: 'approval.request'; approvalId: string; title: string; detail: string }
  | { type: 'approval.resolved'; approvalId: string; decision: 'allow' | 'deny' }
  | { type: 'turn.end'; reason: 'completed' | 'interrupted' | 'error'; lastText: string; usage?: unknown }
  | { type: 'error'; message: string };

export interface StartOptions {
  paneId: string; cwd: string; model?: string; resumeSessionId?: string;
  role: 'master' | 'worker' | 'solo'; permissionMode: 'ask' | 'acceptEdits' | 'bypass';
  systemPrompt?: string; mcp: { command: string; args: string[]; env: Record<string, string> };
}
export interface Harness {
  readonly kind: AgentKind;
  start(opts: StartOptions, emit: (e: AgentEvent) => void): Promise<void>;
  send(text: string): Promise<void>;          // inicia um turno
  interrupt(): Promise<void>;
  resolveApproval(approvalId: string, decision: 'allow' | 'deny'): void;
  listModels(): Promise<string[]>;
  stop(): Promise<void>;                     // killTree
}
```

### `src/daemon/harnesses/ndjson.ts` (CRIAR, + testes)
- `NdjsonReader(stream, onObject, onJunk)`: junta chunks, divide por `\n`, faz `JSON.parse` por linha; linhas não-JSON vão para `onJunk` (log, sem quebrar). Linha maior que 8 MB é descartada com aviso.

### `src/daemon/harnesses/exe.ts` (CRIAR)
- `resolveAgentExe(kind)`: valor de `settings` (`agent.<kind>.path`) → caminho padrão do PRD §6 → `where <nome>`. Erro claro se não achar.
- `spawnAgent(exe, args, { cwd, env })`: `child_process.spawn` com `shell: false`, `windowsHide: true` e `stdio: ['pipe','pipe','pipe']`; stderr vai para o log do pane (cap de 64 KB).

### `src/daemon/harnesses/claude/claudeArgs.ts` (CRIAR, + testes)
- `buildClaudeArgs(opts, mcpConfigPath)` →
  `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --mcp-config <path> --permission-prompt-tool mcp__quadro__permission_prompt [--permission-mode acceptEdits|bypassPermissions] [--model m] [--resume id] [--append-system-prompt txt]`.
- **Nunca** `--bare`.
- `writeMcpConfig(paneId, mcp)` → `run\<paneId>.mcp.json` com `{"mcpServers":{"quadro":{"command":..., "args":[...], "env":{"QUADRO_URL":"${QUADRO_URL}","QUADRO_PANE_TOKEN":"${QUADRO_PANE_TOKEN}"}}}}`. O arquivo não guarda segredo (só referências ao env); é apagado quando o pane fecha.

### `src/daemon/harnesses/claude/claudeEvents.ts` (CRIAR, + testes)
- `mapClaudeLine(obj, state): AgentEvent[]` (função pura):
  - `system/init` → `session` (+ log de `mcp_servers` com status; MCP `quadro` com falha → `error`)
  - `stream_event` com `text_delta` → `text.delta`
  - `assistant` (mensagem completa) → `text.done` / `tool.start` por bloco `tool_use`
  - `user` com `tool_result` → `tool.end`
  - `result` → `turn.end` (`lastText` = `result.result`, `usage`), status `idle`
- Fixtures reais: gravar 3 saídas do `claude` 2.1.327 (turno simples, com tool, com erro) em `tests/fixtures/claude/*.ndjson` durante o spike.

### `src/daemon/harnesses/claude/claudeHarness.ts` (CRIAR)
- `start`: grava a config MCP; spawn com env `QUADRO_URL`, `QUADRO_PANE_TOKEN`, `MCP_TOOL_TIMEOUT=86400000` (a tool de permissão bloqueia até o usuário decidir).
- `send(text)`: escreve no stdin `{"type":"user","message":{"role":"user","content":[{"type":"text","text":...}]}}\n`.
- `interrupt`: enviar `control_request` de interrupt pelo stdin, se o spike confirmar que existe na 2.1.327; senão, `killTree` + reabrir com `--resume <sessionId>` (o evento sai como `turn.end { reason: 'interrupted' }`).
- Aprovação: chega pela control API (Fase 9 completa; nesta fase só a rota `/control/permission`, ver abaixo) → `approval.request`; `resolveApproval` destrava a resposta HTTP.
- `listModels`: `['opus','sonnet','haiku']` (aliases do CLI) + texto livre na UI.

### `src/mcp/index.ts`, `src/mcp/client.ts`, `src/mcp/tools.ts` (CRIAR, versão inicial)
- `McpServer` (stdio) chamado `quadro`. Lê `QUADRO_URL` e `QUADRO_PANE_TOKEN` do env; sem eles, sai com erro.
- `client.ts`: `post(path, body)` → `fetch` em `QUADRO_URL` com `Authorization: Bearer <paneToken>`; timeout por tool.
- `tools.ts`: registro das tools com schema zod. Ao iniciar, chama `GET /control/whoami` → `{ role }` e registra só as tools do papel. Nesta fase: `permission_prompt` (input `{ tool_name, input, tool_use_id? }`; retorna `text` com JSON `{"behavior":"allow","updatedInput":...}` ou `{"behavior":"deny","message":...}`).

### `src/daemon/control/paneTokens.ts` + `controlRoutes.ts` (CRIAR, parcial)
- `PaneTokens`: `issue(paneId) → token`, `resolve(token) → { paneId, role } | null`, `revoke(paneId)`. Só em memória; reemitido quando o agente reinicia.
- Rotas: `GET /control/whoami`, `POST /control/permission` (long-poll até a decisão do usuário ou o fechamento do pane).

### `src/daemon/agents/agentManager.ts` + `approvals.ts` (CRIAR)
- `AgentManager`: um harness por pane; `start(paneId)`, `send`, `interrupt`, `stop`; repassa eventos para `transcriptRepo.append` (só `user`, `text.done`, `tool.*`, `approval.*`, `turn.end`, `error`; deltas não são gravados) e para o WS (`agent.event { paneId, event }`).
- Mantém `status` e `lastText` por pane; grava `sessionId` em `panes.config`.
- `Approvals`: fila por pane; `request(paneId, info) → Promise<decision>`; `resolve(approvalId, decision)`.

### `src/shared/protocol.ts` (MODIFICAR)
- Métodos: `agent.start|send|interrupt|stop|approve|models|transcript` (paginado, `beforeSeq`, limite 200). Tópico: `agent.event`.

### `tests/fakes/fake-claude.mjs` (CRIAR)
- Lê stream-json do stdin e responde com a sequência das fixtures (init → deltas → result). Modo `FAKE_MODE=tool|error|slow`.

### Verificação Fase 5
- [x] **Spike (antes do código)**: com o `claude` real, confirmar (a) `--permission-prompt-tool` com MCP stdio nosso; (b) interrupt via `control_request`; (c) `${VAR}` expandido no `--mcp-config`. Registrar o resultado em `progress.md`; se (a) falhar, trocar pelo hook `PermissionRequest` HTTP e atualizar a Spec
- [x] Unit: `ndjson.ts`, `claudeArgs.ts`, `claudeEvents.ts` (com fixtures)
- [x] Int: harness com `fake-claude` faz um turno completo e emite `turn.end`
- [x] Int: harness + MCP `quadro` reais com fake: `permission_prompt` bloqueia até `agent.approve`
- [x] Manual: `claude` real responde "diga oi" num pane de teste via RPC (ainda sem UI)

---

## Fase 6: Pane de agente (UI)

### `src/renderer/panes/agent/AgentPane.tsx` (CRIAR)
- Topo: agente, modelo, papel (badge MASTER), modo de permissão, estado (ponto colorido), botões interromper/reiniciar.
- Corpo: lista virtualizada de itens do transcript; carrega as últimas 200 (`agent.transcript`) e pagina para cima.
- Rodapé: caixa de mensagem (Enter envia, Shift+Enter quebra linha); desabilitada durante `starting`.

### `src/renderer/panes/agent/transcriptModel.ts` (CRIAR, lógica pura + testes)
- `reduce(items, event)`: junta `text.delta` no item em andamento, fecha com `text.done`, liga `tool.end` ao `tool.start`, marca aprovações resolvidas. Corta em `TRANSCRIPT_MAX_ITEMS`.

### `src/renderer/panes/agent/items/*.tsx` (CRIAR)
- `UserMessage`, `AssistantMessage` (react-markdown, `skipHtml`), `ToolCall` (recolhível; input/output em `<pre>` com corte de 4 KB e "ver mais"), `ApprovalCard` (Permitir / Negar; mostra o comando ou o arquivo), `ErrorItem`, `TurnEnd` (discreto, com duração).

### `src/renderer/panes/agent/NewAgentDialog.tsx` (CRIAR)
- Agente (Claude/Codex/agy; os ainda não implementados ficam desabilitados com "em breve"), modelo (lista + livre), papel (master/solo), modo de permissão, "retomar sessão" (lista sessões anteriores do projeto vindas de `panes` fechados com `sessionId`).

### Verificação Fase 6
- [x] Unit: `transcriptModel.ts`
- [ ] Manual: criar pane Claude, conversar, ver streaming, ver tool call, aprovar e negar uma permissão
- [ ] Manual: fechar a janela no meio de um turno e reabrir: o turno continuou e o transcript está completo

---

## Fase 7: Harness Codex (`codex app-server`)

### `src/daemon/harnesses/codex/protocol/` (CRIAR, gerado)
- `node tools/gen-codex-protocol.mjs` (roda `codex app-server generate-ts` e acrescenta `.js` nos imports relativos, exigido pelo NodeNext). Gerado com a 0.170.0 (a instalada; a Spec previa 0.167.0). Versionar e anotar a versão em `protocol/VERSION`. Importar só tipos (`import type`).

### `src/daemon/harnesses/jsonRpc.ts` (CRIAR, + testes)
- Cliente JSON-RPC 2.0 sobre NDJSON: `request(method, params, timeoutMs)`, `notify`, `onNotification(method, cb)`, `onRequest(method, handler)` (pedidos servidor→cliente, ex. aprovações). Reutilizado só pelo Codex (o agy usa o SDK ACP).

### `src/daemon/harnesses/codex/codexHarness.ts` (CRIAR)
- Spawn: `codex app-server -c mcp_servers.quadro.command="<node>" -c mcp_servers.quadro.args=[...] -c mcp_servers.quadro.env_vars=["QUADRO_URL","QUADRO_PANE_TOKEN"]` (sintaxe exata confirmada no spike).
- `initialize` → `thread/start { cwd, model?, approvalPolicy, sandbox, developerInstructions? }` ou `thread/resume { threadId }`; guarda o `threadId` como `sessionId`.
- `send` → `turn/start { threadId, input: [{ type: 'text', text }] }`.
- `interrupt` → `turn/interrupt` (se existir nos tipos gerados), senão kill + `thread/resume`.
- `onRequest('item/commandExecution/requestApproval' | 'item/fileChange/requestApproval')` → `approval.request`; responde `accept`/`decline`.
- `stop`: `killTree` **antes** de fechar o stdin.
- Modos: `ask` → `approvalPolicy: 'on-request'`; `acceptEdits` → aprova edições de arquivo automaticamente e pergunta comandos; `bypass` → `never` + sandbox `danger-full-access` (só com confirmação na UI).
- `listModels` → `model/list`, se existir; senão uma lista fixa.

### `src/daemon/harnesses/codex/mapEvents.ts` (CRIAR, + testes)
- Notificações (`item/agentMessage/delta`, `item/started`, `item/completed`, `turn/completed`, `thread/tokenUsage/updated`…) → `AgentEvent`. Ignorar métodos desconhecidos (com log em nível debug).

### `tests/fakes/fake-codex.mjs` (CRIAR)
- Servidor JSON-RPC mínimo que responde `initialize`, `thread/start` e `turn/start` e envia deltas, um pedido de aprovação e `turn/completed`.

### Verificação Fase 7
- [x] **Spike**: `-c mcp_servers...` no app-server 0.170.0 (a tool `quadro` aparece em `mcpServerStatus/list`); `thread/resume` funciona; nome do método de interrupt. Registrar no `progress.md`
- [x] Unit: `jsonRpc.ts`, `mapEvents.ts` (+ `codexArgs.ts`)
- [x] Int: harness com `fake-codex` (turno + aprovação)
- [x] Manual (via AgentManager, sem UI): pane Codex real conversa, pede aprovação de comando e retoma a sessão depois de reiniciar o daemon

---

## Fase 8: Harness Antigravity (`agy acp`)

### `src/daemon/harnesses/agy/agyHarness.ts` (CRIAR)
- Spawn `agy acp --disable-telemetry [--dangerously-skip-permissions se bypass]`.
- Cliente do `@agentclientprotocol/sdk` 2.8.0 sobre os streams do processo (`ndJsonStream`). **A API instalada não tem `ClientSideConnection`:** usa-se `client({name}).onNotification(...).onRequest(...).connect(stream)` e `conn.agent.request(methods.agent.*)`; o cliente implementa `requestPermission` (→ `approval.request`), `sessionUpdate` (→ eventos) e nega `fs/*` e `terminal/*` (capabilities do cliente desligadas no `initialize`: o agente usa as próprias ferramentas).
- `start`: `initialize` → `session/new { cwd, mcpServers: [{ name: 'quadro', command, args, env: [{name, value}] }] }` ou `session/load { sessionId }`, se `agentCapabilities.loadSession`.
- `send` → `session/prompt`; quando a promise resolve, emitir `turn.end` com o `stopReason`. Prompt de sistema do master: prefixado na primeira mensagem (o ACP não tem campo próprio).
- `interrupt` → `session/cancel`.

### `src/daemon/harnesses/agy/mapUpdates.ts` (CRIAR, + testes)
- `agent_message_chunk` → `text.delta`; `tool_call`/`tool_call_update` → `tool.start`/`tool.end`; `plan` → item de texto resumido; resto ignorado.

### `tests/fakes/fake-agy.mjs` (CRIAR)
- Agente ACP mínimo feito com o lado `AgentSideConnection` do mesmo SDK.

### Verificação Fase 8
- [x] **Spike**: `session/new` com `mcpServers` stdio e `session/load` no agy 1.5.11. Se o ACP falhar, trocar por `agy -p --input-format stream-json` (reaproveitando o `ndjson.ts`) e atualizar a Spec
- [x] Unit: `mapUpdates.ts`
- [x] Int: harness com `fake-agy`
- [x] Manual (via AgentManager, sem UI): pane agy real conversa, pede permissão e retoma a sessão

---

## Fase 9: Orquestração (MCP `quadro` completo)

### `src/daemon/orchestration/permissions.ts` (CRIAR, + testes)
- `canControl(callerPaneId, targetPaneId)`: verdadeiro só se o caller é master e `target.ownerPaneId === caller`. `list_panes`/`read_pane` enxergam o projeto inteiro (só leitura, com cap).

### `src/daemon/orchestration/layout.ts` (CRIAR, + testes)
- `placeNear(anchor: Rect, size, existing: Rect[], gap=24): Rect`: procura à direita do master, depois abaixo, em espiral de colunas, até achar um retângulo sem interseção (RF8).

### `src/daemon/orchestration/waits.ts` (CRIAR, + testes)
- `WaitRegistry`: `waitForTurnEnd(paneId, timeoutMs)`; `waitForAny(paneIds, timeoutMs)`, que resolve com o primeiro que terminar; se algum já está ocioso com resultado não lido, resolve na hora.
- Por worker, um flag de "resultado não lido" (fica verdadeiro no `turn.end` e é zerado no `read_worker_output` ou no `wait_*` que o retornou).
- Timeout ≤ `WAIT_MAX_MS` → resposta `{ timedOut: true, status }` (não é erro). O cancelamento ao fechar o pane resolve com `{ closed: true }`.

### `src/daemon/orchestration/masterPrompt.ts` (CRIAR)
- Texto (em inglês) explicando ao master: o que são workers, quando usar cada tool, que deve esperar com `wait_for_any` em vez de ficar em loop, que deve fechar o que não usa e que leituras são paginadas por cursor. Sem nomes de produtos de terceiros.

### `src/daemon/orchestration/orchestrator.ts` (CRIAR)
Implementa as 17 tools do PRD RF7 (as entradas são validadas de novo no daemon):

| Tool | Comportamento |
|---|---|
| `list_panes` | panes do projeto: `{ id, number, kind, title, agent?, status?, owner? }` |
| `read_pane {paneId, sinceCursor?}` | nota: corpo; terminal: `readLines`; agente: transcript resumido. Cap de 64 KB |
| `spawn_worker {agent, prompt, title?, model?}` | cria pane agente `role: worker`, `ownerPaneId = caller`, posição via `placeNear`, inicia e envia `prompt`; retorna `{ workerId, number }` |
| `send_to_worker {workerId, message}` | erro se o worker estiver `working` (`BUSY`) |
| `wait_for_worker {workerId, timeoutMs}` | `{ status, lastText (cap), cursor }` |
| `wait_for_any {ids, timeoutMs}` | `{ workerId, status, lastText, cursor }` do primeiro |
| `read_worker_output {workerId, sinceCursor?}` | itens do transcript com `seq > cursor`, cap de 64 KB, `nextCursor` |
| `list_workers` | workers do caller com estado |
| `interrupt_worker`, `close_worker` | `close` = `stop` + remove o pane |
| `spawn_terminal {command?, cwd?}` | pane terminal do caller; `cwd` precisa estar dentro do projeto |
| `send_terminal_input {terminalId, input, enter?}` | |
| `read_terminal_output {terminalId, sinceLine?}` | `mirror.readLines` |
| `wait_for_terminal_pattern {terminalId, regex, timeoutMs}` | regex com limite de 200 caracteres; timeout ≤ 300 000 |
| `close_terminal` | |
| `create_note {title, body}` | pane nota ao lado do master |
| `notify_user {message}` | evento `notify` → toast (Fase 10) + destaque no pane |

### `src/daemon/control/controlRoutes.ts` (MODIFICAR)
- `POST /control/tool/:name` → resolve o token do pane → `orchestrator[name](caller, args)`. Worker chamando tool de master → 403.
- Limite de taxa simples: 60 chamadas/min por pane.

### `src/mcp/tools.ts` (MODIFICAR)
- Registra as 17 tools (só para `role: master`), com descrições curtas e schemas zod idênticos aos do daemon (importados de `src/shared/mcpSchemas.ts`).

### `src/shared/mcpSchemas.ts` (CRIAR)
- Schemas zod das 17 tools + `permission_prompt`, usados pelo MCP e pelo daemon.

### `src/daemon/agents/agentManager.ts` (MODIFICAR)
- Pane `role: master` recebe `systemPrompt = masterPrompt`. Ao fechar o master, os workers dele continuam (viram `solo`) e o usuário é avisado.

### Verificação Fase 9
- [ ] Unit: `permissions.ts`, `layout.ts` (sem sobreposição em 50 casos aleatórios), `waits.ts` (timers falsos)
- [ ] Int: MCP real + daemon + fakes: master falso chama `spawn_worker` ×3 (claude/codex/agy fakes) → `wait_for_any` → `read_worker_output`
- [ ] Int: token de worker em `spawn_worker` → 403
- [ ] Manual (critério do PRD §2): master Claude real cria ≥ 3 workers de agentes diferentes, espera o primeiro e lê o resultado sem intervenção

---

## Fase 10: Ciclo de vida, retomada, notificações e bandeja

### `src/daemon/agents/resume.ts` (CRIAR)
- No boot do daemon: panes de agente cujo processo não existe mais ficam `exited` com `sessionId` guardado. A UI mostra "Retomar", que chama `agent.start` com `resumeSessionId`. Nada é retomado sozinho (evita gastar cota sem pedir).
- Terminais: no boot, panes terminal ficam `exited` com botão "reiniciar" (mesmo `cwd`/`command`). A tela anterior não é guardada entre reboots.

### `src/main/tray.ts` (CRIAR)
- Fechar a janela → esconde e vai para a bandeja (RF11). Menu: Abrir, Sair.
- Sair → diálogo: "Encerrar também os agentes e terminais?" [Encerrar tudo] [Só fechar a janela] [Cancelar]. "Encerrar tudo" → `daemon.shutdown`.

### `src/main/notifications.ts` (CRIAR)
- O bridge observa (sem alterar) `agent.event` com `turn.end`/`approval.request` e `notify`; se a janela não está em foco, mostra uma `Notification` (título: "#3 Codex terminou" / "#1 pede aprovação"). Clicar foca a janela e o pane (`ui.focusPane`).
- `app.setAppUserModelId('dev.bruno.quadro')` (exigido para toasts no Windows).

### `src/renderer/state/store.ts` (MODIFICAR)
- Ao reconectar: recarrega projetos, panes e transcripts visíveis; reanexa os terminais montados.

### Verificação Fase 10
- [ ] Reiniciar o PC (ou matar o daemon e apagar os processos): reabrir → canvas igual; "Retomar" num Claude, num Codex e num agy volta à conversa
- [ ] Toast aparece com a janela em segundo plano quando um worker termina e quando pede aprovação; clicar foca o pane
- [ ] Bandeja: fechar mantém os agentes; "Sair → Encerrar tudo" mata todos os processos (`tasklist` sem `claude`/`codex`/`agy` filhos)

---

## Fase 11: Endurecimento e pacote local

### `electron-builder.yml` (CRIAR)
- `appId: dev.bruno.quadro`, `productName: Quadro`, `directories.output: dist`, `npmRebuild: false` (node-pty não roda no Electron).
- `files`: `out/main`, `out/preload`, `out/renderer`.
- `extraResources`: `out/daemon`, `out/mcp`, `out/assets` (chunk compartilhado pelos dois bundles) e `node_modules/node-pty` → `resources/node/{daemon,mcp,assets,node_modules/node-pty}`. O daemon é executado de `resources/node/daemon/index.mjs`. **Ajuste feito na implementação:** o node-pty fica em `resources/node/node_modules/node-pty` e é achado pela resolução normal do Node (sobe de `daemon/` até `node/node_modules`); `NODE_PATH` não serve porque o ESM o ignora.
- `electronFuses`: `runAsNode: false`, `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`, `enableEmbeddedAsarIntegrityValidation: true`, `onlyLoadAppFromAsar: true`, `enableCookieEncryption: true`.
- Alvo: `dir` (sem instalador no MVP).

### `src/main/daemonLauncher.ts` (MODIFICAR)
- Caminhos de produção (`process.resourcesPath`) vs dev.

### `build/icon.ico` (CRIAR)
- Ícone provisório próprio (grade 2×2).

### `docs/Test-Plan.md` (CRIAR)
- Roteiro manual dos critérios do PRD §2 e da RNF5 (12 panes com pan/zoom; medir FPS no DevTools Performance).

### `README.md` (MODIFICAR)
- Requisitos (Node ≥ 24.13 e os CLIs logados), `npm install`, `npm run dev`, `npm run package`, onde ficam os dados, como apagar tudo.

### Verificação Fase 11
- [x] `npm run package` gera `dist/win-unpacked/Quadro.exe` e ele abre (`node tools/smoke-package.mjs`: daemon sobe de `resources/node/`, PTY real abre, `daemon.shutdown` encerra)
- [x] `npx @electron/fuses read --app dist/win-unpacked/Quadro.exe` mostra os fuses esperados
- [x] `ELECTRON_RUN_AS_NODE=1 Quadro.exe -e "console.log(1)"` **não** executa como Node
- [x] 12 panes ativos com pan/zoom sem quedas visíveis (Performance ≥ ~55 fps) — medido por `tools/perf-panes.mjs` (6 rodadas: 49–71 fps de média, 5 de 6 ≥ 55; p95 de quadro 25–42 ms, alguns quadros > 50 ms). Conferência manual no DevTools Performance segue no `docs/Test-Plan.md` §3
- [x] Revisão de segurança sem achados altos (revisão manual do diff; o skill `/security-review` exige `origin/HEAD` e o repo não tem remoto)

---

## Testes
- [ ] Unitário (Vitest, `npm test`): ids, repos/migrations, rpc, mirror, ndjson, claudeArgs/claudeEvents, jsonRpc, codex mapEvents, agy mapUpdates, permissions, layout, waits, viewport, arrange, transcriptModel
- [ ] Integração (`npm run test:int`): daemon HTTP/WS/auth, PTY real (cmd), harnesses com CLIs falsos, MCP real → daemon → fakes
- [ ] Manual/E2E: `docs/Test-Plan.md` (Fase 11), com os CLIs reais logados

## Ordem de implementação
1. Scaffold → 2. Daemon core → 3. Terminais → 4. UI shell/canvas → 5. Harness + Claude → 6. Pane de agente → 7. Codex → 8. agy → 9. Orquestração → 10. Ciclo de vida → 11. Endurecimento/pacote

Cada fase termina com `npm run typecheck && npm test` verdes, os `- [ ]` marcados e uma entrada no `docs/progress.md`.

## Notas / Não fazer
- **Não usar** `@anthropic-ai/claude-agent-sdk` (política de login claude.ai; ver PRD §6). Usar o CLI `claude` direto.
- **Não usar** `claude --bare` (ignora o login OAuth).
- **Não usar** `@openai/codex-sdk` (não tem streaming token a token); usar `codex app-server`.
- **Não usar** `ELECTRON_RUN_AS_NODE` para o daemon nem para o MCP: os dois rodam no Node 24 do sistema.
- **Não carregar** node-pty nem `node:sqlite` no processo do Electron.
- **Não usar** `@xyflow/react`, `better-sqlite3`, `nanoid`, `tree-kill` (usar `taskkill`) nem libs de UI pesadas (MUI etc.): CSS próprio.
- **Não expor** APIs no preload além do repasse do `MessagePort`. A IPC extra `quadro:pick-folder` e os comandos de main (sair, focar) passam por um segundo `MessagePort` de controle entre main e renderer, com uma lista fechada de mensagens validadas no main.
- **Não guardar** tokens/credenciais dos CLIs; não ler `~/.claude`, `~/.codex` nem `~/.gemini`/agy, exceto o que o próprio CLI expõe por protocolo.
- **Não logar** prompts, respostas ou tokens no `daemon.log` (só ids, tamanhos, códigos).
- **Sem telemetria.** `agy` sempre com `--disable-telemetry`.
- Todo spawn com `shell: false` e args em array. Nenhum texto do usuário vai para uma linha de comando de shell.
- Toda leitura para agentes tem cap (64 KB) e cursor.
- Código autoral: nenhum código, texto ou asset de terceiros.
- Se um spike invalidar uma decisão, **parar**, atualizar esta Spec e só então seguir.
