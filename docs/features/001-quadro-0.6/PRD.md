# PRD: Quadro 0.6 — confiança e produtividade

> Data: 2026-11-25 · Status: rascunho

## 1. Problema
O Quadro 0.5.5 já faz o essencial (canvas, três CLIs, líderes de time, Coordenador, atualizador), mas três coisas limitam o uso no dia a dia:
1. **Confiança baixa no que já existe.** Boa parte dos testes manuais das fases 4–11 e U1–C5 nunca foi feita com os CLIs reais (`docs/progress.md`). O daemon depende do Node 24 instalado no sistema, e o script de teste visual por CDP vive no scratchpad e se perde a cada sessão.
2. **Agentes trabalhando juntos sem rede de proteção.** Todos os workers escrevem na mesma pasta, não há como ver o que cada um mudou e nada impede que um time em loop gaste a cota inteira da conta.
3. **Atrito para achar e reaproveitar as coisas.** Não há atalho de teclado global, busca nos transcripts, exportação de conversa, modelo de time reutilizável nem uma visão cronológica do que aconteceu no projeto.

## 2. Objetivo e resultado esperado
- Instalar o Quadro numa máquina **sem Node** e ele abrir e rodar agentes normalmente.
- Um teste E2E automatizado (`npm run test:e2e`) abre o app empacotado, cria terminal e agente (CLI falso) e confere o transcript. Ele roda dentro do `tools/publish.ps1`.
- Dois workers isolados editando o mesmo arquivo no mesmo repositório não se atrapalham, e o diff de cada um aparece no painel dele.
- Quando um time passa do limite de cota configurado, nenhum turno novo começa sem a liberação do usuário. O turno em andamento não é cortado.
- Qualquer painel, prompt, time ou ação fica a no máximo um Ctrl+K e poucas letras de distância. Uma frase dita por um agente semana passada é encontrada em menos de 1 s.

## 3. Usuários e cenários de uso
- **Bruno (único usuário)**, Windows 11, monitor grande:
  - Pede ao líder "corrija o bug X com dois workers em paralelo". O líder cria os dois com `isolate: true`. Cada um trabalha na sua worktree, Bruno vê o diff de cada um e o líder faz o merge.
  - Deixa o time de atendimento rodando à noite com limite de 80% na janela de 5 h. Ao chegar no limite, recebe um toast e o time para de começar turnos novos.
  - Aperta Ctrl+K, digita "12" e cai no painel 12. Digita "atendimento" e recria o time a partir do modelo salvo.
  - Busca "ECONNRESET" e acha em qual agente e em qual turno o erro apareceu. Exporta a conversa em Markdown para o vault do Obsidian.

## 4. Escopo
### Dentro
**Bloco A — Confiabilidade**
- **A1. Node embutido:** o instalador leva um `node.exe` (Node 24 LTS, versão fixa) em `resources/node/`. O app empacotado usa sempre esse Node. Em dev continua o Node do sistema.
- **A2. Manifesto de integridade:** na hora de empacotar, gera um SHA-256 de tudo em `resources/node/**` (daemon, mcp, assets, node-pty, node.exe), gravado **dentro do asar** (coberto pela validação de integridade do asar). O main confere antes de lançar o daemon e recusa com uma mensagem clara se algo não bater.
- **A3. E2E automatizado:** o script CDP vira parte do repositório (`tests/e2e/`). Ele roda o app empacotado copiado para **fora do repo** (armadilha do `node_modules` já registrada), com `QUADRO_DATA_DIR` e `--user-data-dir` isolados e CLIs falsos (`tests/fakes`). Entra no `publish.ps1` depois do smoke.
- **A4. Build único no `test:int`:** um `globalSetup` do Vitest monta o `out/` uma vez, em vez de cada arquivo montar no `beforeAll`. Isso remove a causa da corrida (hoje só contornada com `fileParallelism: false`) e acelera a suíte.
- **A5. Persistir a configuração pendente** do `configure_team_lead` (hoje só em memória, `coordinatorTools.ts:96`) em settings, como a fila `leadQueue`.
- **A6. Roteiro manual consolidado:** um único checklist em `docs/Test-Plan.md` com tudo que ficou "manual pendente" no `progress.md`, marcando o que o A3 passou a cobrir. O que exige CLI real ou reiniciar o PC continua manual, e o Bruno executa.

**Bloco B — Controle dos agentes**
- **B1. Worktree opcional por worker:** `spawn_worker` ganha `isolate?: boolean`. O diálogo "Novo agente" ganha um checkbox. Se o projeto não for um repositório git, o pedido é recusado com um erro claro para o líder. O Quadro cria a worktree (`git worktree add -b quadro/<n>-<slug> <dir> HEAD`), inicia o agente com `cwd` nela e remove ao fechar o painel (pergunta se houver mudança não commitada). O **merge é feito pelo líder** com git. O Quadro não faz merge.
- **B2. Painel de diff:** a aba "Mudanças" no painel do agente mostra os arquivos alterados e o diff unificado:
  - worker isolado: diff da worktree contra o commit base (inclui arquivos não rastreados);
  - agente não isolado: diff do projeto desde o início do turno atual (snapshot via `git stash create` no começo do turno; sem atribuição por agente quando vários dividem a pasta, o que fica avisado na UI).
  - Ação "Reverter arquivo" (com confirmação). Sem edição inline.
- **B3. Limite de cota por time:** cada líder de time (e o Coordenador) pode ter um limite em % de uma janela de cota da conta do CLI do time (ex.: Claude 5 h ≥ 80%). Ao passar do limite: toast do SO, aviso no Coordenador e no líder, e **novos turnos do time ficam retidos** (mensagens enfileiradas como no `leadQueue`) até o Bruno clicar em "Liberar" ou a janela zerar. O turno em andamento continua.
- **B4. Falha por cota vira evento próprio:** os erros de limite de uso de cada CLI viram `error` com `reason: 'quota'` (e `resetsAt` quando houver). O líder ou o Coordenador recebe um evento `quota` (novo `LeadEventKind`) com uma sugestão explícita: trocar o worker para outro CLI (`configure_team_lead`/recriar) ou esperar até o horário do reset. O Quadro não troca sozinho.

**Bloco C — Produtividade**
- **C1. Paleta de comandos (Ctrl+K):** busca difusa sobre painéis (número, título, CLI), projetos, times, prompts salvos e ações (novo agente, novo terminal, nova nota, novo time de modelo, configurações, exportar, buscar). Usa só teclado: setas, Enter, Esc.
- **C2. Busca nos transcripts:**
  - Ctrl+F dentro do painel de agente, que destaca e navega entre as ocorrências do transcript carregado.
  - Busca global (Ctrl+Shift+F) no projeto via **FTS5** sobre `transcript` + `transcript_archive` + notas, ignorando acento. O resultado mostra o painel, o trecho e a data, e o clique foca o painel e rola até o item.
- **C3. Exportar conversa em Markdown:** a ação no painel de agente e no Coordenador abre o diálogo "Salvar como…" (lembrando a última pasta). O arquivo traz um frontmatter YAML (painel, CLI, modelo, projeto, datas) e as mensagens, as respostas e as ações resumidas. As imagens viram só a menção `[imagem]`.
- **C4. Modelos de time:** "Salvar como modelo" num líder guarda o líder (CLI, modelo, modo, briefing) e os workers (CLI, modelo, título, briefing), sem transcript. "Novo time a partir de modelo" vale em qualquer projeto (pela paleta e pelo Explorador). Reaproveita `createTeam`/`duplicateTeam.ts`.
- **C5. Linha do tempo do projeto:** uma visão (aba lateral ou modal) com os eventos em ordem cronológica: turno iniciado/concluído, aprovação pedida/respondida, erro, cota, painel criado/fechado. Tem filtro por time/painel e o clique foca o painel. Ela é montada a partir do que já está no transcript e nos eventos do daemon.

### Fora (não fazer agora)
- Merge automático, resolução de conflitos ou PR pelo Quadro (o líder usa git e `gh` por conta própria).
- Custo em dólares por time ou orçamento em moeda. O limite é só por % da cota que os CLIs reportam.
- Troca automática de CLI quando a cota acaba (o Quadro só avisa e sugere).
- Busca semântica/embeddings; busca no conteúdo dos terminais (só transcripts e notas).
- Exportar em PDF/HTML; gravar direto no vault sem diálogo.
- Compartilhar ou importar modelos de time entre máquinas (só local).
- Assinatura de código do instalador.
- Rodar o roteiro manual pelo Bruno: isso não é implementação, o Quadro só entrega o checklist.

## 5. Restrições
- Stack atual: TypeScript strict, Electron 45 + React 19 + Vite 8, daemon Node 24 com `node:sqlite`, Vitest 5. **Nenhuma lib nova** sem registrar na Spec. A paleta difusa, o diff e o FTS são feitos à mão ou com o que já existe.
- Regras do `CLAUDE.md` do Quadro: sem rede além dos CLIs e do `gh` (o download do Node acontece **só no build**, no `publish.ps1`, nunca no app); servidores só em 127.0.0.1 com token; sem guardar credenciais; código e comentários em inglês, docs em português; Conventional Commits sem Co-Authored-By.
- `git` vem do sistema (já é pré-requisito prático dos CLIs). Sem git no PATH, o B1/B2 ficam desligados com um aviso.
- Onde roda: Windows 11, instalação por usuário (Inno Setup).
- Tamanho: o Setup passa de ~111 MB para ~145 MB (aceito pelo usuário em 2026-11-25).

## 6. Contexto técnico encontrado
### Código existente para reutilizar / copiar padrão
- `src/main/daemonLauncher.ts` — `findNode()` (linhas 57–74) procura o Node no PATH e `resolveDaemonEntry` resolve o caminho empacotado. O A1 adiciona o "Node embutido primeiro quando `process.resourcesPath` existe".
- `src/daemon/agents/agentManager.ts:200` — o MCP é lançado com `command: process.execPath`, então com o daemon no Node embutido o MCP passa a usá-lo **sem mudança**.
- `src/daemon/agents/agentManager.ts:192` — os agentes iniciam com `cwd: project.path`. O B1 precisa de um `cwd` por painel (novo campo `worktree` em `AgentConfigSchema`, `src/shared/types.ts`).
- `src/daemon/orchestration/orchestrator.ts:416` — validação de `cwd` dentro do projeto (para terminais). A worktree fica **fora** do projeto (ver §8), então a validação precisa de exceção explícita para a worktree do próprio painel.
- `src/daemon/store/migrations.ts` — migrações append-only. O C2 entra como v4 (tabela FTS5 + gatilhos em `transcript`, `transcript_archive` e `notes`).
- `src/daemon/store/repos/transcriptRepo.ts` — `append` grava `json` com `{text, meta}`. O FTS indexa o `text` e o gatilho extrai com `json_extract(json,'$.text')`.
- `src/daemon/orchestration/leadQueue.ts` + `coordinatorTools.ts` (`pendingConfig`, linha 84) — padrão para persistir a fila/config (A5) e reter mensagens quando o time passa do limite (B3).
- `src/daemon/orchestration/leadEvents.ts` — `leadEventOf`/`LeadEventBatcher`. O B4 acrescenta o tipo `quota`.
- `src/daemon/usage/usageService.ts` + `src/shared/usage.ts` — janelas `{id,label,used 0..1,resetsAt}` por CLI. O B3 compara `used` com o limite do time a cada `usage.update`.
- `src/daemon/harnesses/codex/mapEvents.ts:97`, `src/daemon/harnesses/agy/mapUpdates.ts:136`, harness Claude — pontos onde os erros são mapeados. O B4 classifica os erros de cota.
- `src/daemon/panes/duplicateTeam.ts` (`createTeam`, `teamNote`, `rectForFirstLead`) e `src/daemon/prompts/promptLibrary.ts` (biblioteca em settings) — base do C4.
- `src/main/daemonBridge.ts:162` — `dialog.showOpenDialog` via MessagePort. O C3 segue o mesmo padrão com `showSaveDialog`.
- `src/renderer/App.tsx`, `canvas/Canvas.tsx` — atalhos de teclado atuais. A paleta (C1) se registra no `App.tsx`.
- `src/renderer/state/store.ts` (`focusPane`, `showPanes`) — focar e enquadrar um painel a partir da paleta, da busca e da linha do tempo.
- `tools/smoke-package.mjs`, `tools/publish.ps1`, `tests/fakes/*` — base do A3. `electron-builder.yml` — `extraResources` para `node.exe` (A1) e geração do manifesto (A2).
- `vitest.config.ts` — projeto `integration` com `fileParallelism: false` e o comentário da corrida (A4).

### Documentação e APIs (com fonte)
- **SQLite FTS5 em `node:sqlite` (Node 24.13)** — verificado localmente em 2026-11-25: `CREATE VIRTUAL TABLE ... USING fts5(x, tokenize='unicode61 remove_diacritics 2')` funciona e a busca por `acao` encontra "ação concluída". Tabela de conteúdo externo + gatilhos: https://www.sqlite.org/fts5.html#external_content_tables
```sql
CREATE VIRTUAL TABLE transcript_fts USING fts5(
  text, pane_id UNINDEXED, seq UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2');
-- busca com trecho destacado
SELECT pane_id, seq, snippet(transcript_fts, 0, '[', ']', '…', 12)
  FROM transcript_fts WHERE transcript_fts MATCH ? ORDER BY rank LIMIT 50;
```
- **git worktree** — https://git-scm.com/docs/git-worktree
```
git worktree add -b <branch> <path> <commit-ish>   # cria
git worktree list --porcelain                       # lista (para limpar órfãs)
git worktree remove [--force] <path>                # remove
git worktree prune                                  # limpa registros de pastas apagadas
```
  Base do diff: `git -C <worktree> diff <base>` + `git ls-files --others --exclude-standard` para os arquivos novos. Snapshot sem mexer na árvore: `git stash create` devolve o hash de um commit com o estado atual (não inclui arquivos não rastreados) — https://git-scm.com/docs/git-stash
- **Node.js embutido** — binário oficial `node-v24.x-win-x64.zip` + `SHASUMS256.txt` em https://nodejs.org/dist/. O `node.exe` 24.13.0 tem 89,9 MB (medido no sistema), ~30 MB comprimido no Setup. Licença MIT: incluir `LICENSE` do Node em `resources/node/`.
- **Electron `dialog.showSaveDialog`** — https://www.electronjs.org/docs/latest/api/dialog#dialogshowsavedialogwindow-options (`defaultPath`, `filters`).
- **Erros de cota por CLI** (formatos a confirmar na Spec com captura real):
  - Claude `stream-json`: `rate_limit_event` já é lido (`claudeUsageWindows`). O fim de turno por limite chega como `result` com `is_error` e texto de limite.
  - Codex app-server: `turn/completed` com `status: failed` e `error.message` (ex.: "rate limit", `mapEvents.test.ts:90`). `account/rateLimits/updated` traz as janelas.
  - agy ACP: só `stopReason` (`max_tokens`, `max_turn_requests`). A cota da conta não é reportada, então o limite (B3) **não se aplica** a times agy (a UI avisa).

### Repositórios de referência
- Nenhum novo.

## 7. Requisitos
### Funcionais
- **RF1 (A1):** no app empacotado, o daemon é iniciado com `resources/node/node.exe`. Se o arquivo faltar, aparece um erro claro e o app **não** cai silenciosamente no Node do sistema. Em dev, o comportamento atual não muda.
- **RF2 (A1):** o `publish.ps1` baixa a versão fixa do Node, confere o SHA-256 contra o `SHASUMS256.txt` e guarda em cache (`build/node-cache/`, fora do git).
- **RF3 (A2):** `resources/node/**` é conferido contra o manifesto antes de lançar o daemon. Uma divergência mostra os arquivos afetados e não inicia.
- **RF4 (A3):** `npm run test:e2e` roda contra `dist/win-unpacked` copiado para um diretório temporário e cobre: abrir, criar terminal e ver saída, criar agente com CLI falso e ver resposta, aprovar uma permissão, fechar/reabrir a janela e manter o estado, e o `daemon.shutdown` limpo. Ao terminar, mata só os processos que ele mesmo criou.
- **RF5 (A4):** `npm run test:int` monta o `out/` uma vez (globalSetup). Os arquivos podem voltar a rodar em paralelo se não houver outro conflito, a confirmar na Spec.
- **RF6 (A5):** a config pendente de líder ocupado sobrevive a reiniciar o daemon e é aplicada no fim do turno, como hoje.
- **RF7 (B1):** `spawn_worker`/`create_team_lead`/diálogo aceitam `isolate`. A worktree é criada em `<raiz do repo>/../.quadro-worktrees/<nome-do-repo>/<n>-<slug>` com o branch `quadro/<n>-<slug>`. Fechar o painel remove a worktree. Se houver mudança não commitada, um diálogo pergunta "remover mesmo assim / manter a pasta". Na inicialização, o daemon aplica `git worktree prune` e lista as órfãs.
- **RF8 (B1):** o líder recebe nas tools (`list_workers`, `read_worker_output`) o caminho da worktree e o branch de cada worker isolado, para conseguir fazer o merge.
- **RF9 (B2):** a aba "Mudanças" lista os arquivos (A/M/D), mostra o diff unificado com cores e atualiza no fim de cada turno e por um botão. "Reverter arquivo" pede confirmação. O diff é limitado (cap de bytes por arquivo e total, com aviso "diff truncado").
- **RF10 (B3):** o limite é configurado no rodapé do líder e no Coordenador (janela + %). Ao cruzar o limite: um toast, um item no transcript do líder e um evento para o Coordenador. As mensagens novas para o time (do usuário, do Coordenador ou do líder para os workers) ficam retidas com um selo "retido por limite". Há um botão "Liberar" por time. A janela zerada (`resetsAt`) libera sozinha.
- **RF11 (B4):** um erro de cota gera o evento `quota {paneId, agent, resetsAt?}` para o líder (workers) e para o Coordenador (líderes), com o texto de sugestão em inglês, como os outros eventos automáticos.
- **RF12 (C1):** Ctrl+K abre a paleta de qualquer lugar (exceto quando o foco está num terminal xterm, onde fica o Ctrl+Shift+K). A ordenação é difusa com peso para correspondência no início e no número do painel. Os itens recentes aparecem primeiro.
- **RF13 (C2):** Ctrl+F no painel de agente busca no transcript carregado, com "n de m" e setas. Ctrl+Shift+F faz a busca global no projeto (FTS5, 50 resultados, trecho destacado). O clique foca o painel e carrega o item (pagina o transcript se preciso).
- **RF14 (C3):** exportar gera um `.md` válido com o frontmatter `{pane, agent, model, project, exported_at, first_item, last_item}`. O nome padrão é `<projeto>-painel-<n>-<aaaa-mm-dd>.md`. A pasta usada fica guardada em settings.
- **RF15 (C4):** os modelos ficam guardados em settings (`team.templates`), com até 50. "Salvar como modelo", "Novo time a partir de modelo", renomear e apagar. Na criação, valida o CLI e o modelo contra o catálogo (como `create_team_lead`).
- **RF16 (C5):** a linha do tempo lista até 500 eventos mais recentes do projeto, paginando para trás, com filtro por painel/time/tipo.

### Não funcionais
- **RNF1:** abrir o app empacotado com a checagem do manifesto (A2) custa no máximo +1 s no total (hash de ~100 MB).
- **RNF2:** a busca global responde em < 300 ms com 200 mil itens de transcript. A migração v4 indexa o histórico existente uma vez, sem travar a UI (o daemon sobe antes e indexa em lote).
- **RNF3:** toda saída de `git` lida pelo daemon é limitada (cap de bytes + timeout de 15 s), seguindo a regra do `CLAUDE.md`. Os comandos git rodam com `execFile` (sem shell), com argumentos validados e caminhos dentro da raiz do repo ou da pasta de worktrees.
- **RNF4:** testes Vitest para toda lógica nova (classificação de erro de cota, ordenação da paleta, montagem do Markdown, parse do diff, regras de limite, manifesto). Integração para worktree com um repo git temporário.
- **RNF5:** o FPS do canvas não piora (o `tools/perf-panes.mjs` continua passando).
- **RNF6:** a UI em pt-BR, os textos automáticos enviados aos agentes em inglês (padrão atual).

## 8. Riscos e dúvidas em aberto
- [ ] **Onde ficam as worktrees:** fora do projeto (`../.quadro-worktrees/`) evita que o agente principal e o vigia de arquivos vejam cópias duplicadas, mas escreve ao lado da pasta do projeto. A alternativa é `%LOCALAPPDATA%\Quadro\worktrees\` (pasta limpa, mas fica longe e em outro disco se o repo estiver em G:). Recomendação: ao lado do repo. Decidir na Spec.
- [ ] **Worktree sem `node_modules`/`.env`:** arquivos ignorados não vão para a worktree, então o worker pode precisar rodar `npm install`. Proposta: o prompt do worker isolado avisa isso. Copiar arquivos ignorados fica fora do escopo.
- [ ] **Sandbox do Codex/agy na worktree:** o `workspace-write` do Codex e o modo do agy usam o `cwd`, então o worker isolado só escreve na worktree. Confirmar com captura real que a worktree fora do projeto não dispara pedidos de aprovação a cada escrita.
- [ ] **Limite por time x cota por conta:** a cota é da conta, não do time. Dois times Claude dividem a mesma janela de 5 h. O limite do B3 é "não começar turno novo neste time se a janela da conta passou de X%". A UI deve deixar isso claro. O agy não reporta cota (limite indisponível).
- [ ] **Formato exato dos erros de cota** de Claude e agy: capturar com o CLI real durante a Spec (ou usar o texto do erro + `rate_limit_event` com `used ≥ 1`).
- [ ] **Diff de agente não isolado:** `git stash create` não pega arquivos novos não rastreados. Complementar com `git ls-files --others` comparando o antes e o depois do turno. A atribuição por agente é impossível com vários agentes na mesma pasta, o que deve ficar avisado.
- [ ] **FTS sobre `json`:** o texto é truncado a `ITEM_TEXT_CAP`, então a busca não acha o que passou do cap. Isso é aceitável. Os gatilhos dobram o custo de escrita do transcript; medir no teste de carga.
- [ ] **Atalho Ctrl+K dentro do xterm:** o shell usa Ctrl+K (apagar até o fim da linha). Proposta: o Ctrl+K do terminal fica com o terminal, e a paleta abre por Ctrl+Shift+K ou pelo botão quando o foco está num terminal.
- [ ] **Versão do Node embutido:** fixar 24.13.0 (a mesma testada) ou a última 24.x LTS no momento da Spec. A atualização do Node passa a vir com a release do Quadro.
- [ ] **Ordem de entrega sugerida:** A (confiabilidade) → B1/B2 → B3/B4 → C1/C2 → C3/C4/C5. A Spec pode dividir em duas releases (0.6.0 = A+B, 0.7.0 = C).
