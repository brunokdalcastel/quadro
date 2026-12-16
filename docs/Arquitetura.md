# Quadro por dentro

Como o Quadro é montado, como rodar o projeto e onde ficam os dados. Para usar o app, veja o [Guia de uso](Guia-de-Uso.md).

## Arquitetura

```mermaid
flowchart LR
  UI["Janela Electron<br/>(React + xterm.js)"] -- "MessagePort" --> Main["Processo main"]
  Main -- "WebSocket 127.0.0.1 + token" --> D["Daemon<br/>(Node 24 embutido)"]
  D --> PTY["Terminais<br/>(node-pty)"]
  D --> H["Harnesses<br/>claude · codex · agy"]
  H -- "stdio" --> MCP["Servidor MCP do Quadro<br/>(token por painel)"]
  MCP -- "spawn_worker, send_to_worker…" --> D
  D --> DB[("SQLite<br/>node:sqlite + FTS5")]
```

- **Três CLIs em modo estruturado.** Claude Code (`stream-json`), Codex (`app-server`, JSON-RPC) e Antigravity (ACP). O Quadro sabe exatamente quando um turno acaba, quais ferramentas foram chamadas e quando há uma aprovação pendente, sem adivinhar pelo texto da tela.
- **Times por MCP.** O líder recebe ferramentas do servidor MCP do próprio Quadro: `spawn_worker`, `send_to_worker`, `wait_for_any`, `read_worker_output`, `interrupt_worker` e outras. Cada painel tem um token MCP próprio, então um worker só enxerga e comanda o que é dele.
- **A interface não fala com a rede nem com os processos.** O renderer só conversa com o processo main, que repassa ao daemon. Os fuses do Electron ficam endurecidos (sem `RunAsNode`, ASAR com integridade).
- **O daemon é dono de tudo que roda:** PTYs, agentes e o banco. Ele continua vivo com a janela fechada e roda no Node 24 que vem dentro do instalador, conferido por um manifesto SHA-256 a cada abertura.
- **Nenhum token de IA é guardado.** O Quadro só executa os CLIs que você já instalou e logou.
- **Sem telemetria.** Servidores locais só em `127.0.0.1`, sempre com token. Os logs guardam ids, tamanhos e códigos, nunca prompts ou respostas. Toda leitura de saída de agente ou terminal tem limite de bytes e cursor.

**Stack:** Electron · React 19 · Vite · TypeScript estrito · Zustand · xterm.js · node-pty · `node:sqlite` (FTS5) · Model Context Protocol SDK · Inno Setup.

### Conectores MCP (0.11)

```mermaid
flowchart LR
  A["Agente<br/>(claude · codex · agy)"] -- "list / describe / call_connector" --> Q["MCP do Quadro<br/>(token do painel)"]
  Q -- "/control/connectors/*" --> S["ConnectorService<br/>quem pode · regra da ferramenta"]
  S -- "ask" --> AP["Aprovação no painel"]
  S --> HUB["ConnectorHub<br/>liga na 1ª chamada · ocioso 5 min · teto 6"]
  HUB -- "stdio, só o ambiente cadastrado" --> SRV["Servidor MCP<br/>(npx · uvx · docker · exe)"]
  V[("Cofre<br/>DPAPI do usuário")] -- "segredos decifrados ao ligar" --> HUB
  UI["Configurações › Conectores"] -- "connectors.* (WebSocket /ui)" --> ADM["ConnectorAdmin<br/>único que grava o catálogo"]
  ADM --> DB[("SQLite<br/>connectors")]
  ADM -. "GET só na busca" .-> REG["MCP Registry oficial"]
  ADM -. "só leitura" .-> CFG[".claude.json<br/>config.toml do Codex"]
```

- **O daemon é o único dono.** Guarda o catálogo, decifra os segredos, liga e desliga os servidores, decide a aprovação e corta a saída. O servidor MCP de cada painel só repassa as 4 ferramentas (`list_connectors`, `describe_connector`, `call_connector`, `search_connectors`) para `/control/connectors/*`, que só lê e chama. Cadastrar, editar e ligar no projeto é só pela tela.
- **Sob demanda.** O processo do servidor nasce na primeira chamada e é compartilhado pelo projeto (ou um por painel, se o conector pedir). Fica ligado enquanto é usado e desliga depois do tempo ocioso; ao desligar, o Quadro encerra a árvore inteira de processos (`npx` deixa filhos).
- **Segredos.** Cifrados com DPAPI (`CurrentUser`) por um PowerShell com script fixo; os valores trafegam por stdin, nunca por argumento. O valor decifrado vive só no objeto do servidor ligado e vai para ele só pelo ambiente. O servidor não herda o ambiente do daemon.
- **Saída.** O resultado de `call_connector` volta mascarado (segredos), cortado e envolto em `<connector-output>` com o aviso de que é conteúdo externo. O log guarda só nome, ferramenta, duração e código.
- **Rede.** A única chamada de rede do daemon é o GET ao MCP Registry, quando alguém busca (10 s de limite, 1 MB de corpo).


## Desenvolvimento

Precisa de Node.js 24.13 ou superior.

```
npm install
npm run typecheck
npm test            # unitários
npm run test:int    # integração (daemon, PTY real, harnesses com CLIs falsos)
npm run test:e2e    # interface, via Chrome DevTools Protocol
npm run dev
```

- `npm run package` gera `dist/win-unpacked/Quadro.exe` (sem instalador). Ele baixa uma vez o Node fixado em `tools/node-version.json`, conferido pelo `SHASUMS256.txt` oficial; é o único acesso de rede do build. Para conferir o pacote: `node tools/smoke-package.mjs`.
- `pwsh tools\publish.ps1` faz typecheck → testes → pacote → smoke → `artifacts\Quadro-Setup.exe`, com o SHA-256 no fim. A versão vem do `package.json` (um teste mantém `src/shared/version.ts` igual).

## Atualizações

Engrenagem no topo (ou `Ctrl+,`) → **Atualizações**. O Quadro consulta as releases deste repositório pelo GitHub CLI (`gh`) ao abrir e a cada 6 horas (prereleases são ignoradas) e só instala o Setup se o SHA-256 bater com o digest publicado. Se houver agentes trabalhando, ele pergunta antes de instalar ou agenda para quando terminarem; há também a opção de instalar sozinho depois de 1 minuto sem agentes trabalhando.

Sem o `gh` logado, a seção mostra o motivo e o comando para resolver; o resto do app funciona normalmente. O Quadro não guarda token do GitHub. O download fica em `%TEMP%\quadro-update`.

![Configurações → Atualizações](img/atualizacoes.png)

## Onde ficam os dados

Tudo em `%APPDATA%\Quadro` (no dev: `%APPDATA%\Quadro-dev`):

| Arquivo | O que é |
|---|---|
| `quadro.db` | projetos, painéis, notas e conversas (SQLite) |
| `token` | token local do daemon (ACL só do seu usuário) |
| `daemon.json` | porta e PID do daemon em execução |
| `logs\` | log do daemon (só ids, tamanhos e códigos) |
| `updates.json` | preferências de atualização |

**Para apagar tudo:** Bandeja → Sair → **Encerrar tudo**; apague `%APPDATA%\Quadro`; desinstale em Configurações do Windows → Aplicativos.

## Como o projeto foi conduzido

*Spec-Driven Development* com Claude Code: um PRD, uma Spec dividida em fases e uma fase implementada por vez, cada uma registrada em [`progress.md`](progress.md).

- [`PRD.md`](PRD.md) e [`Spec.md`](Spec.md): o MVP (11 fases)
- [`Spec-UI.md`](Spec-UI.md): a interface e o Coordenador
- [`features/001-quadro-0.6/`](features/001-quadro-0.6/): as versões 0.6 e 0.7
- [`Test-Plan.md`](Test-Plan.md): o roteiro de testes manuais
