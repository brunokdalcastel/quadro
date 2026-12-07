---
tags: [quadro, spec, ui]
date: 2026-11-23
---

# Spec — Reformulação visual + Coordenador do projeto + Atualizações (0.5.0)

Ordem das fases: U1 → U2 → U3 → U4 → U5 → C1 → C2 → C3 → C4 → C5 → U6 → U7 → U8.

> Adendo à `docs/Spec.md`. Objetivo: dar ao Quadro uma casca visual mais limpa e densa (janela sem moldura, abas na barra de título, medidores compactos, minimapa, barra de status do canvas, painel de agente com cabeçalho/rodapé próprios) e uma tela de **Configurações** cuja primeira seção é **Atualizações**. Sem conta, login, organização, dispositivos, telemetria ou qualquer serviço próprio: é um app pessoal.
>
> Tudo escrito do zero: nenhum código, texto, ícone ou asset de terceiros entra no repo.

## 0. Decisões

| # | Decisão |
|---|---|
| D1 | Escopo de Configurações nesta versão: **só Atualizações**. A tela já nasce com navegação lateral para receber seções futuras. O painel "CLIs" e a "Biblioteca de prompts" continuam como estão (modais próprios). |
| D2 | Atualizações vêm das **releases do repo privado** `brunokdalcastel/quadro` via **GitHub CLI (`gh`)** já logado na máquina. O Quadro não guarda token. Sem `gh` ou sem login → a seção explica e oferece "Tentar de novo". **Exige ajustar a restrição do `CLAUDE.md`** ("sem chamadas de rede além das dos CLIs dos agentes") para: "…e as do `gh` para consultar/baixar releases do próprio repo do Quadro". O Quadro em si continua sem abrir conexão: quem acessa a rede é o `gh`. |
| D3 | Integridade: o instalador baixado só é executado se o SHA-256 bater com o `digest` que a API de releases informa para o asset (`sha256:…`). Sem digest → não instala automaticamente (só botão "Abrir pasta"). |
| D4 | Instalação: "Instalar e reiniciar" encerra o daemon (`daemon.shutdown`), roda `Quadro-Setup.exe /SILENT /SUPPRESSMSGBOXES /NORESTART /RELAUNCH=1 /LOG=<pasta>/install.log` destacado (janela de progresso visível) e sai. Grava `userData/install-attempt.json`; abrir o app à mão durante a instalação (até 3 min) só avisa e sai, e uma tentativa que não terminou não é repetida sozinha (0.5.4). O `.iss` reabre o app só quando `/RELAUNCH=1`. Com agentes trabalhando, pede confirmação; com "instalar automaticamente" ligado, agenda para quando nenhum agente estiver trabalhando. |
| D5 | Janela **sem moldura** (`frame: false`), barra de título própria de 36 px com área de arrasto e botões minimizar/maximizar/fechar. Menu do app removido (`Menu.setApplicationMenu(null)`); atalhos que ele dava (recarregar no dev, DevTools no dev, copiar/colar) são mantidos por código. |
| D6 | Paleta nova, neutra e escura (preto/grafite + acento ciano), em tokens CSS próprios. Fonte da UI: Segoe UI Variable/Segoe UI; mono: Cascadia Code/Consolas. Um tema só nesta versão. |
| D7 | Na parte visual (U1–U6), o protocolo do daemon só ganha **um** RPC novo de layout (`panes.arrange`) para o botão "Reorganizar". Atualizações ficam inteiramente no processo main. O Coordenador (C1–C5) traz o próprio protocolo, descrito nas fases dele. |
| D8 | **Hierarquia em 3 níveis.** Novo **Coordenador do projeto**: um agente por projeto que conversa com o usuário numa **barra à direita** do canvas (não é painel do canvas). Abaixo dele, os **líderes de time** (o antigo "coordenador"/master, renomeado em toda a UI e nos prompts) e, abaixo deles, os workers, como hoje. Roles: `coordinator` (novo), `master` (exibido como "Líder de time"), `worker`, `solo`. |
| D9 | O Coordenador é um pane `kind:'agent'`, `role:'coordinator'`, com `hidden:true`: reaproveita harness, transcript, retomada e aprovações, mas não aparece no canvas nem no minimapa. Um por projeto, criado na 1ª abertura da barra. |
| D10 | O Coordenador **não faz trabalho de código**: ele cria e acompanha líderes de time. Fica com as tools próprias (§C2) e sem as de worker/terminal. |
| D11 | A antiga "barra de coordenação" à esquerda vira o **Explorador de times** (§C4). Barra de título: 1º ícone à esquerda = explorador, 2º ícone = barra do Coordenador; o botão Prompts vai para a direita, ao lado da engrenagem. |

## 1. Paleta e tokens (`src/renderer/theme.css`)

| Token | Valor | Uso |
|---|---|---|
| `--bg-0` | `#0b0b0c` | canvas |
| `--bg-1` | `#141416` | barra de título, barras laterais |
| `--bg-2` | `#1b1b1e` | corpo dos painéis |
| `--bg-3` | `#26262a` | elementos elevados (menus, modais, minimapa, barra de status) |
| `--line` | `#2b2b30` | bordas |
| `--line-strong` | `#3f3f46` | bordas de modal |
| `--fg` | `#f2f2f3` | texto |
| `--fg-2` | `#a1a1aa` | texto secundário |
| `--fg-3` | `#5c5c66` | texto apagado |
| `--accent` | `#3ab7f0` | foco, seleção, botões primários |
| `--ok` / `--warn` / `--err` / `--busy` | `#22c55e` / `#eab308` / `#ef4444` / `#fb923c` | status |
| `--hover` | `color-mix(in srgb, var(--fg) 9%, transparent)` | hover |
| `--inset` | `color-mix(in srgb, var(--fg) 5%, transparent)` | aba ativa, campos |
| `--radius` | `8px` | painéis, popovers |

Medidas: barra de título 36 px; cabeçalho de painel 30 px; rodapé de painel 28 px; grade de pontos do canvas 24 px, ponto `#1e1e22`.

`styles.css` passa a usar só esses tokens (os antigos `--bg/--panel/--panel-2/--border/--text/--muted/--accent` são substituídos).

## 2. Layout alvo

Com as duas barras abertas (C4 e C5):

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ [◧][◨] │ Projeto A │ +                              (●9%)(◆0%)(▲0%) [📋][⚙]  ─ □ ✕ │
├────────────────┬───────────────────────────────────────────┬─────────────────────────────┤
│ ◉ Coordenador   │                                           │ Coordenador   + ⤢ ⟲ ✕      │
│ 🔍 buscar       │        canvas                             │ Criei o [✳ Time OS ○] e…    │
│ ▾ ● Time OS  #7 │                                           │ › Status do líder de time   │
│     worker #8   │                                           │   [✳ Time OS ○] concluiu…   │
│     worker #9   │                                           │ 23/11 15:33 · 39 s          │
│ ▸ ◌ Time NF #12 │                                           │ [O que está rodando?] [✕]   │
│   terminal #3   │ ┌minimapa┐        [1 agente][Reorg][Fit][−94%+]│ Mensagem para o Coordenador…│
│                 │                                           │ ✳ Opus 5.5 ▾ │ Perguntar ▾  │
└────────────────┴───────────────────────────────────────────┴─────────────────────────────┘
```

Só a área central (sem barras):

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ [◧][◨] │ Projeto A │ Projeto B │ +       (●2%)(◆0%)(▲0%) [📋][⚙] ─ □ ✕ │ 36px, arrastável
├──────────────────────────────────────────────────────────────────────────────┤
│ barra de           canvas (grade de pontos)                                  │
│ coordenação          ┌ Atualização pronta: v0.5.0 · Novidades · Depois · [Instalar e reiniciar] ✕ ┐
│ (opcional)           ┌─────────────────────────────────────┐                 │
│                      │✳ Título do agente [Coordenador][ocioso]  ⤢ ⇄ ⏹ ✕│     │
│                      │  ✎ Ação  argumentos em mono …         │                │
│                      │  Resposta em markdown…                │                │
│                      │  23/11 15:32 · 53 s                   │                │
│                      │ ┌ continuar · Enter envia ───📎 📋 [Enviar]┐            │
│                      │ ✳ Opus 5.5 ▾ │ Pedir aprovação ▾     painel 7│          │
│                      └─────────────────────────────────────┘                 │
│ ┌minimapa┐                              [2 agentes][Reorganizar][Ajustar][− 94% +]│
└──────────────────────────────────────────────────────────────────────────────┘
```

## 3. Fases

### Fase U1 — Tema e tokens
- Criar `src/renderer/theme.css` com a tabela da §1 e importá-lo antes de `styles.css`.
- Reescrever `styles.css` com os tokens novos (botões, inputs, modais, toasts, sidebar, painéis, grupos, links). Botões: fundo transparente, borda `--line`, hover `--hover`; `.primary` com fundo `--accent` e texto `--bg-0`.
- Scrollbars finas (8 px, polegar `--line-strong`).
- `window.ts`: `backgroundColor: '#0b0b0c'`.
- **Aceite:** app abre sem cores antigas (`grep -E '#14161a|#1b1e24|#23272f|#7fb4ff' src/renderer` vazio); typecheck/build/test verdes; print via CDP conferido.

### Fase U2 — Janela sem moldura e barra de título
- `main/window.ts`: `frame: false`, `minWidth 900`, `minHeight 560`; lembrar tamanho/posição/maximizado em `userData/window-state.json` (limitado à área de algum monitor visível).
- `main/index.ts`: `Menu.setApplicationMenu(null)`. Atalhos por `before-input-event`: Ctrl+Shift+I (DevTools) e Ctrl+R só com `ELECTRON_RENDERER_URL` (dev). Copiar/colar/desfazer funcionam nativamente nos campos.
- Canal de janela no MessagePort já existente (`{t:'main'}`): `window.minimize | window.toggleMaximize | window.close` e evento `window.state {maximized}` para o ícone do botão. `window.close` mantém o comportamento atual (esconde na bandeja).
- `tabs/TabBar.tsx` → `titlebar/TitleBar.tsx`:
  - esquerda: botão do Explorador de times (ícone de painel à esquerda), botão da barra do Coordenador (ícone de painel à direita), abas planas (altura total, aba ativa com `--inset` e texto `--fg`, fechar aparece no hover), `+`.
  - direita: medidores compactos, botão Prompts (ícone), botão Configurações (engrenagem; ponto `--accent` quando há atualização), aviso de conexão, botões da janela (46 px de largura cada, fechar com hover vermelho).
  - `-webkit-app-region: drag` na barra; `no-drag` em tudo que é clicável; duplo clique na área vazia maximiza/restaura.
- Ícones: componente `components/Icon.tsx` com SVGs desenhados à mão (traço 1.5 px, 16 px): painel lateral, prompts, engrenagem, minimizar, maximizar, restaurar, fechar, mais, maximizar painel, trocar, parar, clipe, enviar, chave inglesa, seta. Sem biblioteca de ícones.
- **Aceite:** arrastar a janela pela barra, maximizar por duplo clique, minimizar/maximizar/fechar pelos botões; Alt não mostra menu; teste unitário do clamp de `window-state`.

### Fase U3 — Medidores compactos
- `UsageBar` vira pílulas de 20 px (borda `color-mix(--fg 18%)`, raio 10 px, fonte 10 px): ícone do CLI + **maior %** entre as janelas (ou "—"). Cor do texto por nível (normal/`--warn` ≥ 70%/`--err` ≥ 90%).
- Tooltip mantém o detalhe atual (janelas, reset, plano, atualizado há). Clique abre o painel dos CLIs (como hoje).
- **Aceite:** testes de `usageFormat` cobrindo "maior %" e nível; print conferido.

### Fase U4 — Canvas: minimapa, barra de status, seleção
- `canvas/Minimap.tsx` (canto inferior esquerdo, 160×100, fundo `--bg-3` 94% + blur, borda `--line`, raio 8): retângulos dos painéis em escala (focado/selecionado em `--accent`), retângulo do viewport; clicar centraliza ali, arrastar move o viewport. Escala calculada sobre a caixa que envolve painéis + viewport (função pura `minimapTransform` com testes).
- `canvas/StatusBar.tsx` (canto inferior direito, mesmo estilo): `N agentes` (agentes trabalhando / total; clique abre a barra de coordenação), **Reorganizar**, **Ajustar** (enquadra todos os painéis com margem 48 px, zoom limitado a [0.25, 1]), `−` / `%` (clique volta a 100%) / `+` (passos de 10%). Substitui o `zoom-badge`.
- **Reorganizar** → RPC novo `panes.arrange { projectId }` no daemon: organiza em grade por time (coordenador seguido dos seus workers/terminais/notas na ordem de número; soltos ao final), reaproveitando `orchestration/layout.ts`; grava os rects numa transação e emite os tópicos de pane já existentes. Teste de unidade da função de layout + teste de integração do RPC.
- Seleção/foco: borda 1.5 px `--accent`; alças de redimensionar visíveis como pontos de 7 px no meio de cada borda do painel focado (as áreas de arrasto continuam as de hoje).
- Grade de pontos: 24 px, ponto `#1e1e22`.
- **Aceite:** testes puros de `minimapTransform` e `fitToPanes`; print com minimapa e barra; Reorganizar move painéis e sobrevive a recarregar.

### Fase U5 — Painel de agente
- O cabeçalho genérico do `PaneFrame` é substituído, **só para agentes**, por um cabeçalho único (30 px) que também arrasta: ícone do CLI · título (duplo clique renomeia) · chip `Coordenador` (se master) · chip de status (`ocioso`, `trabalhando…` com cor `--busy`, `aguardando aprovação` `--warn`, `encerrado`) · espaço · ações em ícone: maximizar/restaurar painel (ocupa o viewport, Esc restaura, só visual), trocar LLM (abre o `SwitchAgentDialog`), interromper (só trabalhando) / retomar (só encerrado), fechar. A barra `ag-top` atual some.
- Lista de mensagens: margens 14 px; ações em linha com ícone de chave inglesa, rótulo em negrito, argumentos em mono `--fg-3` truncados em uma linha, badge `falhou` em `--err`; grupos de ações como hoje; fim de turno vira linha discreta `data hora · duração` (`--fg-3`, 11 px).
- Composer: caixa única com borda `--line`, textarea sem borda (placeholder `continuar · Enter envia · Shift+Enter quebra linha`), à direita clipe, prompts e **Enviar** (desabilitado em cinza). Anexos acima, como hoje.
- Rodapé (28 px): seletor de **modelo** (lista do `agent.models` do mesmo CLI; trocar chama `agent.switch` com o mesmo CLI → retoma a sessão com o modelo novo), seletor de **modo de permissão** (mesmo fluxo de `agent.switch`, só muda `permissionMode`; desabilitado enquanto trabalha), e `painel N` à direita.
- Terminal e nota mantêm o `PaneFrame` com o cabeçalho restilizado (30 px, número em chip discreto, tipo em `--fg-3`).
- **Aceite:** testes de componente onde já há (transcriptModel/agrupamento inalterados); print do coordenador e de um worker; troca de modelo e de modo pelo rodapé com Claude real; arrastar pelo cabeçalho novo.

### Fase C1 — Coordenador: modelo, renomeação e ciclo de vida
- `role` ganha `coordinator`; `Pane` ganha `hidden?: boolean` (migração SQLite aditiva). `list_panes`, minimapa, `Ajustar`, `Reorganizar`, links e busca ignoram panes `hidden`.
- RPC `coordinator.ensure { projectId } → { paneId }`: devolve o Coordenador do projeto ou cria um (CLI/modelo/modo padrão em settings `coordinator.defaults`, inicialmente Claude + modelo padrão + `ask`). Não inicia turno.
- RPC `coordinator.newConversation { projectId }`: guarda a sessão atual em `agent.sessions.<projectId>` (já existe, com marca `coordinator`) e zera `sessionId`/transcript visível. `coordinator.history { projectId }` lista as conversas anteriores; `coordinator.resume { projectId, sessionId }` reabre uma.
- Renomeação na UI e nos prompts: "Coordenador" → **"Líder de time"** (chip, menu "Novo time (líder)", diálogo, toasts, `masterPrompt.ts`). O nome "Coordenador" passa a ser só do agente do projeto.
- **Aceite:** testes de migração e de `coordinator.ensure` (idempotente, um por projeto, sobrevive a reinício do daemon); `grep -ri "coordenador" src/renderer` só encontra o novo papel.

### Fase C2 — Coordenador: tools e prompt
Servidor MCP `quadro` registra para `role:'coordinator'` (e só para ele) as tools abaixo, com zod em `shared/mcpSchemas.ts`, envelope `{ok,result|error}` e limite de 60 chamadas/min, como as atuais. Escopo: **só o projeto do Coordenador**.

| Tool | O que faz |
|---|---|
| `list_teams` | Líderes de time com CLI, modelo, modo, status, título, nº do painel, última atividade e a árvore (workers/terminais/notas). |
| `list_panes` | Todos os painéis visíveis do projeto (nº, tipo, título, status, dono). |
| `read_pane` | Últimos 64 KB de um painel (transcript de agente ou saída de terminal), com cursor. |
| `create_team_lead` | Cria um líder de time com `prompt` (1ª mensagem), `title?`, `agent?`, `model?`, `permissionMode?`. Valida CLI/modelo contra o catálogo **antes** de criar; nada é trocado em silêncio. Posição: 1ª vaga livre numa grade de times (reserva a faixa abaixo do líder para os workers). Devolve nº do painel, rect e se a 1ª mensagem foi entregue. |
| `send_message` | Manda uma mensagem a um líder. Se ele estiver trabalhando, entra na fila e é entregue ao fim do turno (`queued:true`). Só aceita líderes. |
| `configure_team_lead` | Troca CLI, modelo ou modo de um líder (usa `agent.switch`); se ele estiver trabalhando, aplica ao fim do turno. |
| `interrupt_panes` | Interrompe até 10 agentes (líderes ou workers). |
| `close_panes` | Fecha até 10 painéis; `includeTeam` fecha o time do líder. Painéis trabalhando são recusados (o usuário interrompe antes). |
| `rename_panes` | Renomeia até 10 painéis. |
| `focus_panes` | Mostra painéis/time no canvas: ativa o projeto, seleciona e enquadra (evento para a UI). |
| `subscribe_pane_events` / `unsubscribe_pane_events` | Segue líderes (`paneIds` ou `all`); as mudanças de status chegam como mensagens automáticas (§C3). Assinaturas persistem com a conversa. |
| `notify_user` | Notificação do Windows (só com o Quadro fora de foco). |
| `suggest_next_actions` | Até 4 sugestões curtas (`label`, `prompt`) que aparecem como botões acima da caixa de mensagem ao fim do turno; clicar envia o `prompt` como mensagem do usuário. Substitui as anteriores; lista vazia limpa. |

- `daemon/orchestration/coordinatorPrompt.ts`: prompt de sistema do Coordenador (papel, quando criar um líder × mandar mensagem a um existente, sempre seguir os líderes que cria, citar painéis como `[[painel:N]]`, terminar o turno com `suggest_next_actions` quando houver próximo passo claro, não fazer trabalho de código).
- Permissões: Claude com `--allowedTools=mcp__quadro`; agy auto-permite `mcp_quadro_*`; Codex aceita a elicitação do `quadro`, como hoje.
- **Aceite:** testes de unidade por tool (escopo, validação, fila do `send_message`, grade do `create_team_lead`); integração com o MCP real + fakes: Coordenador cria 2 líderes, segue os dois e recebe o evento de fim.

### Fase C3 — Eventos dos líderes para o Coordenador
- `daemon/orchestration/leadEvents.ts`: ouve `agent.status` dos líderes seguidos. Gera evento em: turno concluído (com as 1ª ~300 letras da última resposta), aguardando aprovação, erro, encerrado.
- Entrega: eventos que chegam em até 2 s viram **uma** mensagem automática. Com o Coordenador trabalhando ou aguardando aprovação, ficam retidos e saem ao fim do turno. Máx. 20 eventos por mensagem (o resto vira "+N eventos").
- No transcript, a mensagem automática é um item `leadStatus` (não `user`), exibido recolhido como "› Status do líder de time" com o chip do painel e o resumo; expandir mostra o texto completo.
- Fila do `send_message`: mensagens a um líder ocupado ficam em `leadQueue` (persistida) e saem quando ele fica ocioso.
- **Aceite:** testes de unidade do agrupamento (janela de 2 s, retenção, limite) e da fila; integração com fakes.

### Fase C4 — Explorador de times (barra esquerda)
- Substitui `sidebar/Sidebar.tsx`. Largura ajustável (220–420 px, lembrada).
- No topo, a linha fixa **Coordenador** (status; clique abre a barra dele). Abaixo, um item por **time** (líder + árvore de workers, terminais e notas, recolhível) e os painéis soltos.
- Ponto de status por linha: `trabalhando` (`--busy`, pulsando), `aguardando aprovação` (`--warn`), **não lido** (`--accent`: terminou um turno desde a última vez que o painel teve foco) e `ocioso` (sem ponto). O estado "não lido" vive no store (`unread` por pane), limpo ao focar.
- Ordem padrão: agrupado por status (aguardando → trabalhando → não lido → ocioso) e, dentro do grupo, pela última atividade. Um seletor alterna para "Ordem manual" (arrastar para reordenar, salvo em settings `explorer.order.<projectId>`).
- Busca por título/nº. Ações no hover: renomear, trocar LLM, duplicar time (já existe), fechar (com confirmação se houver alguém trabalhando).
- Clique foca o painel no canvas (`focusPane`).
- **Aceite:** testes puros de ordenação e de "não lido"; print.

### Fase C5 — Barra do Coordenador (direita)
- `coordinator/CoordinatorPanel.tsx`: barra à direita, largura ajustável (320–640 px, lembrada); visibilidade lembrada **por projeto**. Animação curta ao abrir/fechar.
- Cabeçalho: "Coordenador" · ações `+` (nova conversa), expandir (ocupa ~60% da janela; Esc volta), histórico (lista de conversas anteriores com data e 1ª mensagem; clique retoma), fechar.
- Corpo: mesmos itens do painel de agente (U5), mais:
  - **chips de painel**: `[[painel:N]]` na resposta vira um chip com ícone do CLI, título truncado e ponto de status; clique foca o painel;
  - ações do turno recolhidas numa linha "Trabalhou por 39 s ⌄ · N ações";
  - item `leadStatus` (§C3);
  - rodapé de cada resposta: `data hora · duração`.
- Sugestões (`suggest_next_actions`) como botões acima da caixa de mensagem, com ✕ para dispensar.
- Composer: "Mensagem para o Coordenador…", clipe, prompts, **Enviar**. Rodapé: seletor de CLI+modelo (troca o Coordenador via `agent.switch`) e de modo de permissão.
- Estado vazio (conversa nova): texto curto do que ele faz + 3 sugestões fixas ("O que está rodando?", "Crie um time para…", "Resuma o andamento dos times").
- **Aceite:** teste do parser de `[[painel:N]]`; print com conversa real (Claude) criando um líder, recebendo o status dele e mostrando sugestões; abrir/fechar/expandir; histórico retoma conversa anterior.

### Fase U6 — Tela de Configurações
- `settings/SettingsModal.tsx`: 760×80vh, raio 12, fundo `--bg-3`, borda `--line-strong`, sombra forte; grade com navegação à esquerda (itens com ícone 16 px, 13 px, borda esquerda de 3 px na ativa) e versão `Quadro x.y.z` no pé da navegação; conteúdo com título + subtítulo da seção. Esc/clique fora fecha.
- Abrir pela engrenagem da barra de título ou `Ctrl+,`.
- Seções declaradas numa lista (`settings/sections.ts`) para crescer depois; nesta versão só **Atualizações**.
- **Aceite:** abre/fecha por clique, Esc e `Ctrl+,`; print.

### Fase U7 — Atualizações
**Main (`src/main/updater/`)**
- `gh.ts`: resolve `gh.exe` no PATH (sem shell, args em array, timeout 30 s). Erros classificados: `gh-missing`, `gh-auth`, `network`, `not-found`.
- `releases.ts` (puro, testado): parse do JSON de `gh release view --repo brunokdalcastel/quadro --json tagName,name,publishedAt,body,assets`; comparação semver (`0.10.0 > 0.9.9`; prerelease ignorado); escolha do asset `Quadro-Setup.exe` e do digest `sha256:<hex>`.
- `updater.ts` — estado único `{ current, status: 'idle'|'checking'|'up-to-date'|'available'|'downloading'|'ready'|'scheduled'|'installing'|'error', latest?, notes?, lastCheckedAt?, error?, auto }`:
  - verifica 30 s após abrir e a cada 6 h, e no botão "Verificar agora";
  - havendo versão nova, baixa sozinho para `%TEMP%\quadro-update\<tag>\` (`gh release download <tag> -p Quadro-Setup.exe --clobber`), confere SHA-256 → `ready`; digest diferente → apaga o arquivo e `error`;
  - `install()`: se algum agente está `working`/`awaiting_approval` e não é instalação agendada → devolve `needs-confirm`; senão `daemon.shutdown` (via bridge interna), `spawn(setup, ['/SILENT','/SUPPRESSMSGBOXES','/NORESTART','/RELAUNCH=1','/LOG=…'], {detached:true, stdio:'ignore'}).unref()` e `app.quit()`;
  - `auto` (padrão **desligado**) salvo em `userData/updates.json`; ligado + `ready` → `scheduled`: instala quando todos os agentes ficarem sem trabalho por 60 s (ouve `agent.status` pelo bridge);
  - "Cancelar instalação agendada" volta a `ready`.
- Canal no MessagePort: `updates.get`, `updates.check`, `updates.install {confirm?}`, `updates.cancelSchedule`, `updates.setAuto`, evento `updates.state`.

**Instalador (`installer/Quadro.iss`)**
- `[Run]` extra: `Filename: "{app}\Quadro.exe"; Flags: nowait; Check: ShouldRelaunch` com `ShouldRelaunch = ExpandConstant('{param:RELAUNCH|0}') = '1'`.
- O `StopQuadro()` atual já fecha app e daemon; mantido.

**Renderer**
- Seção Atualizações: linhas `Versão atual`, `Status` (texto por estado), `Versão baixada` (quando `ready`/`scheduled`), `Última verificação`; alternador `Instalar atualizações automaticamente` (explica: "quando nenhum agente estiver trabalhando"); botões `Verificar agora`, `Instalar e reiniciar`, `Cancelar instalação agendada`; notas da versão (markdown do corpo da release, com `react-markdown` já existente, links abrem no navegador do sistema).
- Faixa flutuante no topo do canvas quando `ready`: `Atualização pronta: vX` · `Novidades` (abre Configurações → Atualizações) · `Depois` (esconde até a próxima versão) · `Instalar e reiniciar` · ✕.
- Confirmação quando `needs-confirm`: "N agentes estão trabalhando e serão interrompidos. Instalar agora?" [Instalar agora] [Agendar para quando terminarem] [Cancelar].

**Aceite**
- Testes unitários: semver, parse/escolha de asset, verificação de digest (arquivo com hash certo/errado), máquina de estados do `updater` com `gh` falso (sem rede).
- Manual (prereleases são ignoradas, então o teste usa uma versão real): instalar a 0.5.0 a partir do pacote local, publicar a 0.5.1 e ver o Quadro 0.5.0 detectar, baixar, conferir digest, instalar e reabrir na 0.5.1 (com confirmação explícita do usuário antes de fechar o Quadro).

### Fase U8 — Fechamento
- `package.json` → `0.5.0`; README (prints novos, seção Atualizações, requisito do `gh` logado para atualizar); `docs/progress.md`; `docs/Test-Plan.md` com os itens manuais novos.
- `tools/publish.ps1` (testes → pacote → smoke → instalador) e release `v0.5.0` com `Quadro-Setup.exe`.

## 4. Riscos

| Risco | Mitigação |
|---|---|
| Janela sem moldura perde encaixe do Windows (Snap) | `frame:false` mantém Snap por teclado; arrasto no topo da tela maximiza nativamente. Se faltar o menu de Snap no hover do maximizar, aceito nesta versão. |
| `gh` ausente/deslogado | Seção mostra o motivo e o comando (`gh auth login`); nada quebra no resto do app. |
| Instalar com agentes no meio do turno | Confirmação ou agendamento (D4); sessões retomam pelo `ResumeTracker` existente. |
| Instalador adulterado no `%TEMP%` entre download e execução | Hash conferido imediatamente antes do `spawn`, não só após o download. |
| Regressão visual em painéis existentes | Prints via CDP (cópia isolada + `QUADRO_DATA_DIR`) a cada fase. |
