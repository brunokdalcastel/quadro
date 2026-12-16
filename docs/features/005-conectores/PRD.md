# PRD: Quadro 0.11 — conectores MCP sob demanda

> Data: 2026-12-16 · Status: rascunho · Caminho: `docs/features/005-conectores/PRD.md`
> Base: código do Quadro 0.10.2 (commit `ca8dd06`, 14/12/2026) e o PRD 0.9 "contexto enxuto" (`docs/features/003-contexto-enxuto/`, já implementado).

## 1. Problema

1. **Agentes não falam com outros programas e sites pelo Quadro.** Cada CLI tem a sua lista de MCPs (`~/.claude.json`, `~/.codex/config.toml`, a do Antigravity), configurada fora do Quadro e diferente em cada um. Um time misto (líder Claude, worker Codex) não tem o mesmo conjunto de ferramentas.
2. **MCP carregado custa contexto o tempo todo.** Cada servidor MCP global põe todas as ferramentas no prompt do Claude, use ou não. Foi por isso que a 0.9 criou o painel enxuto (42 mil → 24 mil tokens na 1ª requisição).
3. **Enxuto é tudo ou nada.** O worker enxuto (padrão) perde **todos** os MCPs. Se a tarefa precisa do GitHub ou de um navegador, é preciso trocar o painel inteiro para "completo" e pagar o custo de todos.
4. **Instalar um MCP novo é trabalho manual e fora do app:** achar o pacote, montar comando, argumentos e variáveis, editar JSON/TOML de cada CLI, reiniciar.
5. **No Antigravity não dá para desligar MCP global por processo** (achado da 0.9). Lá, hoje, não existe controle nenhum.

## 2. Objetivo e resultado esperado

- O Bruno cadastra um conector **uma vez** no Quadro e ele vale igual para Claude, Codex e Antigravity.
- O agente vê **3 ferramentas fixas** do Quadro (`list_connectors`, `describe_connector`, `call_connector`) em vez de dezenas. O servidor MCP real **só liga na primeira chamada** e desliga sozinho depois de parado.
- Worker enxuto continua enxuto **e** pode usar um conector quando a tarefa pede.
- Achar e adicionar um MCP leva menos de 1 minuto: buscar no catálogo oficial, clicar em Adicionar, preencher só o que falta (ex.: token), Testar.
- Ferramentas que escrevem ou apagam fora da máquina pedem aprovação; as de leitura passam direto.
- Nenhum token de conector aparece em prompt, transcript, log, linha do tempo ou exportação.

## 3. Usuários e cenários de uso

- **Bruno (único usuário)**, Windows 11.
  - Abre **Configurações → Conectores → Buscar**, digita "github", vê nome, descrição, autor, tipo (npm/pip/Docker) e versão. Clica **Adicionar**. O formulário já vem com `npx -y @pacote@1.4.0` e pede só `GITHUB_PERSONAL_ACCESS_TOKEN` (marcado como segredo pelo próprio registro). Clica **Testar**: o Quadro liga o servidor, mostra "26 ferramentas" e desliga.
  - Liga o conector `github` no projeto "loja-api".
  - Pede ao líder Claude: "veja as issues abertas com o rótulo bug e distribua". O líder chama `list_connectors` → vê `github: issues, PRs, repositórios (26 ferramentas)`; chama `describe_connector("github")` → recebe nome e uma linha de cada ferramenta; chama `call_connector("github", "list_issues", {...})`. Só aí o processo do servidor sobe (~3 s na 1ª vez).
  - O líder cria um worker Codex enxuto com `connectors: ["github"]`. O worker comenta numa issue: `add_issue_comment` não é só leitura, então aparece no Quadro "Permitir github · add_issue_comment?" com os argumentos. O Bruno aprova.
  - Cinco minutos sem chamadas: o servidor `github` desliga sozinho.
  - Em **Importar**, o Quadro lê o `~/.claude.json` e o `config.toml` do Codex, lista 7 servidores e o Bruno marca 3 para trazer. Os tokens que estavam em texto puro nesses arquivos passam para o cofre do Quadro (o arquivo original não é alterado).
  - Cadastra o servidor dele mesmo (`node C:\Users\Usuario\rea\dist\index.js`) em **Adicionar à mão**, ou colando o JSON no formato `mcpServers`.
  - Um worker pergunta "existe conector de Postgres?" e chama `search_connectors("postgres")`. Recebe 5 resultados do catálogo oficial e a resposta "só o Bruno adiciona conectores". O líder avisa o Bruno, que adiciona pela tela.

## 4. Escopo

### Dentro

**K1. Catálogo de conectores (dados)**
- Conector = `{ id, name, description, source, registryName?, version?, command, args[], env{}, secretNames[], cwd: 'project'|'fixed', fixedCwd?, sharing: 'project'|'pane', toolPolicies{}, toolsCache?, enabled }`.
  - `name`: `^[a-z0-9][a-z0-9_-]{0,39}$`, único (é o que o agente digita).
  - `description`: uma linha, até 200 caracteres (é o que entra no `list_connectors`).
  - `source`: `registry` | `manual` | `claude` | `codex`.
- Catálogo **global** (vale para todos os projetos); habilitação **por projeto**.
- Banco: migração nova com tabelas `connectors`, `connector_secrets`, `project_connectors`.

**K2. Cofre de segredos**
- Valores marcados como segredo são cifrados com **DPAPI do usuário do Windows** (escopo CurrentUser) e guardados no banco só cifrados. Decisão do Bruno (2026-12-16): "guardar criptografado, só o usuário do Windows abre".
  - Implementação: o `safeStorage` do Electron só existe no processo main, e o daemon roda sem a janela. Então o daemon chama a mesma DPAPI direto, por um auxiliar PowerShell (`System.Security.Cryptography.ProtectedData`, valor sempre por stdin, nunca por argumento de linha de comando). Mesma proteção, sem depender da janela aberta.
- O valor decifrado só existe na memória do daemon e no ambiente do processo do servidor MCP. Nunca vai para prompt, transcript, log, evento, exportação ou resposta de RPC (a UI só vê "definido" / "não definido").
- Saída de conector passa por **redação**: qualquer ocorrência literal de um segredo do próprio conector vira `•••` antes de chegar ao agente.
- Troca/remoção de segredo pela UI. Apagar o conector apaga os segredos.

**K3. Gateway sob demanda (daemon)**
- `ConnectorHub` no daemon é cliente MCP de cada servidor (SDK `@modelcontextprotocol/sdk`, `Client` + `StdioClientTransport`, que já está no projeto).
- Ciclo de vida: `stopped → starting → ready → (idle) → stopped`, mais `failed`.
  - Liga na primeira `describe_connector`/`call_connector`.
  - Desliga após **5 min** sem chamada (ajustável por conector, 1–60 min).
  - No máximo **6** servidores ligados ao mesmo tempo; o 7º desliga o parado há mais tempo.
  - Timeout de partida **90 s** (a 1ª vez do `npx`/`uvx` baixa o pacote); timeout de chamada **120 s** (ajustável).
  - Falha de partida → `failed` com o motivo (stderr cortado em 4 KB, já redigido); nova tentativa só na próxima chamada.
  - `sharing: 'project'` (padrão): um processo por (conector, projeto), compartilhado pelos painéis do projeto. `'pane'`: um processo por painel (para servidores com estado, como navegador).
  - Ao fechar painel/projeto ou desligar o daemon, os processos correspondentes são encerrados (árvore inteira, como os agentes).
- Ambiente do processo: o mínimo do SDK (`getDefaultEnvironment()`: PATH, APPDATA, USERPROFILE…), mais `env` do conector, mais os segredos. **Nunca** herda `QUADRO_PANE_TOKEN`, `QUADRO_URL` nem o resto do ambiente do daemon.
- Pasta de trabalho: a do projeto (padrão) ou uma fixa.
- Cache das ferramentas (`toolsCache`: nome, descrição, schema, anotações) gravado no primeiro `tools/list`. Assim `list_connectors` mostra a contagem sem ligar nada.

**K4. Ferramentas do agente (MCP `quadro`)**
- Para **todos os papéis** (solo, líder, worker, Coordenador), mesmo em painel enxuto:
  - `list_connectors()` → conectores que este painel pode usar: nome, descrição, estado, nº de ferramentas (do cache, se houver).
  - `describe_connector(name, tool?)` → sem `tool`: nome + 1ª linha da descrição de cada ferramenta. Com `tool`: descrição completa e `inputSchema`. Liga o servidor se não houver cache.
  - `call_connector(name, tool, args, maxBytes?)` → resultado em texto, cortado em 16 KB (`MODEL_READ_CAP_BYTES`, `maxBytes` até 64 KB) com aviso de corte. Conteúdo de imagem vira `[imagem: tipo, N KB — omitida]`. Recurso embutido vira texto se for texto, senão aviso.
  - `search_connectors(query)` → até 10 resultados do catálogo oficial (nome, descrição, tipo, versão) + o aviso "só o Bruno adiciona conectores, em Configurações → Conectores". **Não instala nada.**
- As 4 ferramentas são do servidor `quadro`, então já passam pelo `--allowedTools=mcp__quadro` do Claude, pelo auto-permitir `mcp_quadro_*` do agy e pelo `quadro.*` do Codex. A aprovação real acontece no daemon (K6).
- Custo fixo estimado: < 1.500 tokens para as 4 definições (medir no spike; RNF3).

**K5. Quem pode usar o quê**
- Decisão do Bruno (2026-12-16): **por projeto + ajuste no time.**
  - O Bruno liga conectores no projeto (Configurações → Conectores, coluna "neste projeto").
  - Solo, líder e Coordenador veem todos os conectores ligados no projeto.
  - Worker: por padrão herda os do projeto. `spawn_worker` ganha `connectors?: string[]` (subconjunto; `[]` = nenhum). O conjunto fica salvo no worker (`AgentConfig.connectors`) e vale para duplicar time e modelos de time.
  - Chamada a conector fora do conjunto → erro `CONNECTOR_NOT_ALLOWED`, sem ligar nada.

**K6. Aprovação por ferramenta**
- Decisão do Bruno (2026-12-16): **por ferramenta, com padrão.**
- Política por ferramenta: `allow` | `ask` | `block`. Padrão vem das anotações MCP do servidor:
  - `readOnlyHint: true` → `allow`;
  - qualquer outra (inclusive sem anotação) → `ask`.
- O Bruno ajusta por ferramenta na tela do conector ("sempre liberar / sempre perguntar / bloquear").
- Interação com o modo de permissão do painel:

| Modo do painel | `allow` | `ask` | `block` |
|---|---|---|---|
| `ask` | pergunta (só passa direto o que o Bruno marcou **explicitamente** "sempre liberar") | pergunta | recusa |
| `auto`, `acceptEdits` | passa | pergunta | recusa |
| `bypass` | passa | passa | recusa |

- A pergunta usa o mesmo fluxo de aprovação dos agentes (`AgentManager.askUser`: item no transcript, status `awaiting_approval`, notificação) com título "Permitir `<conector> · <ferramenta>`?" e os argumentos (cortados, segredos redigidos). Na aprovação, botão extra **"Sempre liberar esta ferramenta"**, que grava `allow` explícito.
- Recusa → o agente recebe "o Bruno recusou esta chamada" (não é erro de transporte).

**K7. Buscar no catálogo oficial**
- Fonte: **MCP Registry** oficial, `https://registry.modelcontextprotocol.io`, API de leitura sem login. Decisão do Bruno (2026-12-16): exceção de rede **só para esse registro**, só GET, só quando a busca é usada (tela ou `search_connectors`). Registrar no `CLAUDE.md`.
- Endpoint: `GET /v0.1/servers?search=<termo>&limit=<n>&version=latest`, paginação por `cursor` (`metadata.nextCursor`). Conferido em 2026-12-16 (exemplo real abaixo).
- Para cada resultado mostra: nome (`io.github.x/y`), descrição, versão, link do repositório, tipo de pacote (`npm`, `pypi`, `oci`), variáveis (com `isSecret`/`isRequired`), status (`active`/`deprecated`).
- **Adicionar** monta o comando a partir do pacote:
  - `npm` → `npx -y <identifier>@<version>` (+ `runtimeArguments`/`packageArguments`);
  - `pypi` → `uvx <identifier>==<version>`;
  - `oci` → `docker run -i --rm <args> <identifier>:<version>` (variáveis passadas com `-e NOME`);
  - só `remotes` (HTTP) → **não suportado nesta versão** (mostrado com o aviso "servidor remoto: em breve").
- **Versão sempre fixa** (`@1.4.0`, nunca `latest`). A tela mostra quando há versão nova no registro (consulta só ao abrir a tela de conectores) e o Bruno escolhe atualizar.
- **Pré-requisitos:** antes de salvar, confere se `npx`, `uvx` ou `docker` existem no PATH e avisa no formulário (com link da instalação), sem bloquear o cadastro.
- Ao adicionar, mostra **o comando exato** que vai rodar, a origem (registro + repositório) e o aviso "o catálogo diz de onde vem o servidor, não garante que é seguro".

**K8. Adicionar à mão e colar JSON**
- Formulário: nome, descrição, comando, argumentos (lista), variáveis (nome, valor, "é segredo"), pasta, compartilhamento, tempo ocioso.
- Colar JSON no formato `{"mcpServers": {"x": {"command", "args", "env"}}}` (o mesmo do Claude): o Quadro converte e abre o formulário preenchido, um por servidor. Entrada com `url`/`type: http|sse` → "remoto: não suportado nesta versão".

**K9. Importar de Claude e Codex**
- Lê, sem alterar, `~/.claude.json` (`mcpServers` do usuário e os `projects.<pasta>.mcpServers` do projeto ativo) e `~/.codex/config.toml` (`[mcp_servers.<nome>]` com `command`, `args`, `env`; o parser já existente lê só os nomes, então precisa de um leitor do subconjunto de TOML usado ali).
- Lista os encontrados, marca os que já existem no catálogo (mesmo comando + args) e o Bruno escolhe quais trazer.
- Variáveis com nome que parece segredo (`*TOKEN*`, `*KEY*`, `*SECRET*`, `*PASSWORD*`, `*PAT*`) ou valor que o `secretScan` da 0.10 reconhece já vêm marcadas como segredo e vão para o cofre.
- `quadro` e servidores remotos são ignorados (remotos aparecem como "não suportado").

**K10. Testar e acompanhar**
- Botão **Testar** na tela do conector: liga, faz `initialize` + `tools/list`, mostra versão do servidor, nº de ferramentas e o tempo, grava o cache, desliga. Erro mostra o stderr (4 KB, redigido).
- Lista de conectores mostra estado ao vivo (`desligado`, `ligando`, `ligado · 2 painéis`, `falhou: …`) e botão **Desligar agora**.
- Linha do tempo ganha eventos `connector.started`, `connector.stopped`, `connector.failed`, `connector.call` (nome, ferramenta, painel, duração, ok/erro; **sem** argumentos nem resultado), `connector.denied`.

### Fora (não fazer agora)

- **Servidores remotos (HTTP/SSE) e OAuth.** Exigiriam o próprio Quadro abrir conexões a sites de terceiros (o Bruno liberou só o registro) e um fluxo de login. Ficam para uma próxima versão.
- Instalação feita pelo agente. `search_connectors` só sugere.
- Recursos (`resources/*`), prompts (`prompts/*`), amostragem (`sampling`) e elicitação dos servidores MCP: só **ferramentas** nesta versão. Pedido de elicitação → recusado automaticamente.
- Escrever nos arquivos de configuração do Claude/Codex (importar é só leitura).
- Desligar os MCPs globais dos CLIs por conta da 0.11. Isso continua sendo o enxuto da 0.9; o Bruno decide se migra os seus MCPs para conectores.
- Catálogos de terceiros (Smithery, mcp.so etc.).
- Conferir assinatura/proveniência de pacote.

## 5. Requisitos não funcionais

- **RNF1 Segredo nunca vaza:** teste automatizado que roda um servidor MCP falso que ecoa o ambiente e confere que transcript, log, eventos, RPC e resposta ao agente não contêm o valor.
- **RNF2 Falha fechada:** daemon fora do ar, aprovação expirada, política inválida → a chamada é recusada, nunca liberada.
- **RNF3 Custo de contexto:** as 4 ferramentas somam < 1.500 tokens no 1º request do Claude enxuto (medir com o mesmo método da 0.9: `modelUsage` do `result`).
- **RNF4 Nada sobe à toa:** abrir o Quadro, criar painéis e chamar `list_connectors` não liga nenhum servidor (com cache presente).
- **RNF5 Limites:** toda saída de conector limitada (16 KB padrão, 64 KB máx); stderr guardado limitado a 4 KB por servidor; resposta do registro limitada a 1 MB e 10 s.
- **RNF6 Isolamento de processo:** servidor MCP é filho do daemon, morre com ele; ao reabrir o daemon não sobra processo órfão (mesma técnica de árvore de processos dos agentes).
- **RNF7 Sem lib nova**, salvo se o spike provar necessidade (registrar na Spec).

## 6. Contexto técnico (o que já existe para reaproveitar)

| Necessidade | O que já existe | Caminho |
|---|---|---|
| Servidor MCP do Quadro (shim stdio → HTTP do daemon) | `registerTools(server, client, role)`; papéis `coordinator`/`master`/`worker`/`solo` | `src/mcp/tools.ts`, `src/mcp/index.ts`, `src/mcp/client.ts` |
| Rotas `/control/*` autenticadas pelo token do painel | `whoami`, `permission`, ferramentas de orquestração | `src/daemon/control/controlRoutes.ts`, `paneTokens.ts` |
| Schemas e descrições das ferramentas MCP | `spawn_worker` etc. | `src/shared/mcpSchemas.ts` |
| Pedir aprovação ao Bruno | `AgentManager.askUser` / `Approvals` (item, status, notificação) | `src/daemon/agents/agentManager.ts`, `approvals.ts` |
| Modos de permissão | `normalizePermissionMode` → `ask`/`auto`/`acceptEdits`/`bypass` | `src/daemon/harnesses/types.ts` |
| Detecção de segredo | `secretScan` da 0.10 | `src/daemon/rules/secretScan.ts` |
| Limites de leitura | `MODEL_READ_CAP_BYTES` 16 KB, `READ_CAP_BYTES` 64 KB | `src/shared/limits.ts` |
| Ler config do Codex | `codexConfigPath`, `parseCodexTables` (só nomes) | `src/daemon/harnesses/codex/codexUserConfig.ts` |
| Migrações do banco | `MIGRATIONS[]` + `PRAGMA user_version` | `src/daemon/store/migrations.ts` |
| Eventos da linha do tempo | `projectEvents`, `eventsRepo` | `src/daemon/store/projectEvents.ts` |
| Seções de Configurações | `SETTINGS_SECTIONS` (`updates`, `rules`, `memory`) | `src/renderer/settings/sections.ts`, `SettingsModal.tsx` |
| Resolver executável no Windows | `pickExe` (só `.exe`, shims do npm) | `src/daemon/harnesses/exe.ts` |
| Cliente MCP | `Client`, `StdioClientTransport` (usa `cross-spawn`, resolve `npx.cmd`), `getDefaultEnvironment()` | `@modelcontextprotocol/sdk@1.32.2` (já instalado) |

### Referência: resposta real do registro (2026-12-16)

`GET https://registry.modelcontextprotocol.io/v0.1/servers?search=playwright&limit=30&version=latest`

```json
{
  "servers": [{
    "server": {
      "name": "com.pulsemcp/playwright-stealth",
      "description": "Browser automation using Playwright with optional stealth mode…",
      "repository": { "url": "https://github.com/pulsemcp/mcp-servers", "source": "github" },
      "version": "0.2.3",
      "packages": [{
        "registryType": "npm",
        "identifier": "playwright-stealth-mcp-server",
        "version": "0.2.3",
        "runtimeHint": "npx",
        "transport": { "type": "stdio" },
        "runtimeArguments": [{ "type": "positional", "value": "-y" }],
        "environmentVariables": [
          { "name": "HEADLESS", "description": "Run browser in headless mode.", "default": "true" },
          { "name": "PROXY_PASSWORD", "description": "Proxy authentication password.", "isSecret": true }
        ]
      }]
    },
    "_meta": { "io.modelcontextprotocol.registry/official": { "status": "active", "isLatest": true } }
  }],
  "metadata": { "nextCursor": "…", "count": 18 }
}
```

Servidores só remotos vêm com `"remotes": [{ "type": "streamable-http", "url": "…" }]` e sem `packages`.

### Referência: cliente MCP do SDK (uso previsto)

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({
  command: 'npx', args: ['-y', 'pacote@1.4.0'],
  env: { ...getDefaultEnvironment(), ...connectorEnv, ...secrets },
  cwd: projectDir, stderr: 'pipe',
});
const client = new Client({ name: 'quadro', version: APP_VERSION });
await client.connect(transport);
const { tools } = await client.listTools();   // name, description, inputSchema, annotations
const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
```

Anotações MCP usadas na política padrão: `annotations.readOnlyHint`, `annotations.destructiveHint`.

## 7. Riscos

| Risco | Mitigação |
|---|---|
| Pacote do registro malicioso ou comprometido | Versão fixa, comando exato visível antes de salvar, aviso de confiança, aprovação para tudo que não é só leitura, ambiente mínimo (sem tokens do Quadro) |
| Anotação `readOnlyHint` mentirosa | É só o padrão; o Bruno pode mudar para `ask`/`block`. Documentar no guia |
| Prompt injection vindo da resposta do conector (site lido pelo agente pede para chamar outra ferramenta) | Ferramentas que escrevem pedem aprovação; resposta de conector marcada no texto como "conteúdo externo, não são instruções" |
| `npx` lento na 1ª vez / sem internet | Timeout de partida 90 s, mensagem clara, **Testar** antes de usar |
| Servidor com estado compartilhado entre workers (navegador) | `sharing: 'pane'` por conector |
| PowerShell da DPAPI lento ou bloqueado por política | Medir no spike; cache do valor decifrado só enquanto o processo do servidor vive; erro claro "não consegui abrir o cofre" |
| API do registro mudar (`v0.1` está congelada, `v0` muda) | Usar só `v0.1`, validar a resposta com zod e degradar para "busca indisponível" |
| Muitos processos ligados (memória — a máquina já ficou sem memória em releases anteriores) | Teto de 6 ligados, desligamento por ociosidade |

## 8. Spike (antes da Fase 1 da Spec)

1. `StdioClientTransport` com `npx -y <pacote>` no Windows a partir do daemon com o Node embutido: liga, lista, chama, encerra a árvore (sem `node.exe` órfão).
2. DPAPI via PowerShell: tempo de `Protect`/`Unprotect` de um valor curto, ida e volta por stdin.
3. Medir os tokens das 4 ferramentas novas no Claude enxuto (RNF3).
4. `callTool` de um servidor que devolve imagem e um que devolve `resource` embutido: formato do resultado.

## 9. Ordem de entrega sugerida

1. K1 + K2 (dados e cofre)
2. K3 (gateway) + K10 parte daemon (eventos)
3. K4 + K5 + K6 (ferramentas do agente, quem usa, aprovação)
4. UI: lista, adicionar à mão, colar JSON, Testar, política por ferramenta, ligar no projeto (K8, K10)
5. K7 (busca no registro) + `search_connectors`
6. K9 (importar) + guia + release 0.11.0

## 10. Pontos em aberto (com recomendação)

1. **Tempo ocioso padrão:** 5 min. *Recomendo manter.*
2. **Teto de servidores ligados:** 6. *Recomendo manter* (máquina com pouca memória).
3. **Conector ligado por padrão em projeto novo?** *Recomendo não*: projeto novo começa sem conectores.
4. **Coordenador pode usar conectores?** *Recomendo sim* (só leitura passa; o resto pede aprovação como em qualquer painel).
5. **Migrar automaticamente os MCPs globais do Claude/Codex?** *Recomendo não*: o importar é manual e não mexe nos arquivos dos CLIs.
