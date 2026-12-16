# Test Plan: Quadro

Roteiro de verificação dos critérios do PRD §2 e da RNF5. Tudo aqui roda na máquina do Bruno (Windows 11), com os CLIs `claude`, `codex` e `agy` já logados. Use o pacote local (`npm run package`) para o que for sobre o app instalado e `npm run dev` para o resto.

## 0. Automatizado (antes de qualquer teste manual)

| Comando | O que cobre | Esperado |
|---|---|---|
| `npm run typecheck` | tipos node + web | sem erros |
| `npm test` | unitários (Vitest) | todos verdes |
| `npm run test:int` | daemon HTTP/WS, PTY real, harnesses com CLIs falsos, MCP real → daemon → fakes | todos verdes |
| `npm run package` | build + `electron-builder --dir` | gera `dist/win-unpacked/Quadro.exe` |
| `node tools/smoke-package.mjs` | app empacotado abre, daemon sobe de `resources/node/`, node-pty abre um PTY, `daemon.shutdown` encerra | 6 × PASS |
| `npm run test:e2e` | app empacotado (cópia fora do repo) dirigido por CDP com CLIs falsos: canvas, terminal, agente Claude, aprovação, reabrir a janela com o daemon vivo, `daemon.shutdown` sem processo sobrando | 6 × PASS |
| `node tools/perf-panes.mjs 15` | RNF5 automatizado: 12 terminais ativos, pan + Ctrl+roda, FPS por `requestAnimationFrame` via CDP | `avgFps ≥ 55` |

Os dois scripts de `tools/` usam um diretório de dados temporário (`QUADRO_DATA_DIR`), então não tocam no seu `%APPDATA%\Quadro`.

## 1. Endurecimento do pacote

1. Fuses: `npx @electron/fuses read --app dist/win-unpacked/Quadro.exe`
   - Esperado: `RunAsNode` Disabled; `EnableNodeOptionsEnvironmentVariable` Disabled; `EnableNodeCliInspectArguments` Disabled; `EnableEmbeddedAsarIntegrityValidation` Enabled; `OnlyLoadAppFromAsar` Enabled; `EnableCookieEncryption` Enabled.
2. `ELECTRON_RUN_AS_NODE`: no PowerShell, `$env:ELECTRON_RUN_AS_NODE=1; .\dist\win-unpacked\Quadro.exe -e "console.log('NODE')"`
   - Esperado: **não** imprime `NODE` (o app abre normalmente, ignorando o `-e`). Feche o app depois e limpe a variável (`Remove-Item Env:ELECTRON_RUN_AS_NODE`).
3. O renderer não tem Node: no DevTools do app (`Ctrl+Shift+I` só existe no dev), `typeof require` e `typeof process` devem ser `undefined`.
4. `/security-review` sem achados altos.

## 2. Critérios do PRD §2

### 2.1 Projeto pronto em menos de 10 s
1. Abra o `Quadro.exe`. Cronometre: abrir a pasta como projeto → canvas com um agente master pronto para receber o pedido.
2. Esperado: < 10 s até o master aceitar uma mensagem.

### 2.2 Master com ≥ 3 workers de agentes diferentes, sem intervenção
1. Crie um agente master (Claude).
2. Peça: "Crie 3 workers, um Claude, um Codex e um agy; cada um deve responder o nome do próprio modelo. Espere o primeiro terminar (`wait_for_any`) e leia o resultado."
3. Esperado: 3 panes novos ao lado do master sem sobreposição (RF8); o master chama `spawn_worker` ×3 → `wait_for_any` → `read_worker_output` e responde com o resultado, sem você aprovar nada além do que o modo de permissão pedir.

### 2.3 Fechar a janela não mata nada (RF11)
1. Com um terminal rodando um laço (`while ($true) { Get-Date; Start-Sleep 1 }`) e um agente no meio de um turno, feche a janela.
2. Esperado: o ícone fica na bandeja; `tasklist | findstr /i "node pwsh claude codex agy"` ainda lista os processos.
3. Abra pela bandeja: o terminal mostra o laço continuando e o agente terminou o turno.

### 2.4 Sair → Encerrar tudo
1. Bandeja → Sair → **Encerrar tudo**.
2. Esperado: nenhum `claude`, `codex`, `agy`, `pwsh` filho nem o `node` do daemon em `tasklist`. "Só fechar a janela" encerra só o app e mantém o daemon; "Cancelar" não faz nada.

### 2.5 Reiniciar o PC e retomar
1. Deixe um Claude, um Codex e um agy com uma conversa curta e um terminal. Reinicie o Windows.
2. Reabra o Quadro. Esperado: canvas idêntico (posições, zoom, grupos, notas); agentes e terminal em estado `exited`, nada iniciado sozinho.
3. "Retomar" em cada agente: a conversa volta (`--resume` / `thread/resume` / `session/load`). "Reiniciar" no terminal: abre no mesmo `cwd`.

### 2.6 Notificações (RF10)
1. Com a janela em segundo plano, faça um worker terminar um turno e outro pedir aprovação.
2. Esperado: um toast para cada ("#N … terminou" / "#N pede aprovação"); clicar foca a janela e o pane. Com a janela em foco, nenhum toast.

### 2.7 Linhas entre coordenador e workers
1. Crie um coordenador (menu → Novo time) e peça para criar 2 workers e um terminal.
2. Esperado: uma linha azul (agente) ou verde (terminal) liga o coordenador a cada um. Quando o coordenador envia, lê ou espera um worker, a linha acende e anima por ~2,5 s com o texto "#1 → #2 · enviando".
3. Arraste um pane: a linha acompanha.

### 2.8 Medidor de uso e painel dos CLIs
1. A barra do topo mostra Claude, Codex e Agy. Codex aparece ao abrir o app; Claude só depois do primeiro turno de um agente Claude; Agy mostra o contexto da conversa.
2. Passe o mouse num medidor: tooltip com a janela, % e quando renova. Clique: abre o painel dos CLIs com caminho e versão.
3. Compare o % do Codex com o do `codex` no terminal (/status) e o do Claude com o `/usage`.

## 3. RNF5: desempenho com 12 panes

O script `tools/perf-panes.mjs` já mede a média. Para conferir à mão:
1. Abra 12 terminais com saída contínua (`while ($true) { 1..5 | % { Get-Date }; Start-Sleep -Milliseconds 100 }`).
2. DevTools do app (dev: `npm run dev`) → Performance → gravar enquanto faz pan (arrastar o fundo) e zoom (Ctrl+roda) por ~10 s.
3. Esperado: média ≥ ~55 fps, sem quedas visíveis. Na medição automatizada de 2026-11-19 a média variou de 49 a 71 fps entre rodadas (5 de 6 acima de 55), com alguns quadros acima de 50 ms; rode mais de uma vez e olhe a média, não uma rodada só. Panes fora da viewport não montam xterm (confira `document.querySelectorAll('.xterm').length` depois de afastar o zoom).

## 4. Versão 0.5.0: casca visual, Coordenador e atualizações

Itens manuais novos da `docs/Spec-UI.md`. Use o app instalado pelo `Quadro-Setup.exe` (ou um pacote isolado com `QUADRO_DATA_DIR`).

### 4.1 Janela e barra de título (U2)
1. Arraste a janela pela barra do topo; duplo clique maximiza/restaura; os botões minimizar/maximizar/fechar funcionam; `Alt` não abre menu.
2. Feche e reabra: posição e tamanho voltam (inclusive maximizada).

### 4.2 Canvas (U3, U4)
1. Medidores em pílula no topo: maior % por CLI, cor de aviso ≥ 70% e de erro ≥ 90%; tooltip com o detalhe; clique abre o painel dos CLIs.
2. Minimapa (canto inferior esquerdo): clique centraliza, arrastar move a vista. Barra de status: `N agentes`, **Reorganizar** (sobrevive a recarregar), **Ajustar**, zoom `−` / `%` / `+`.

### 4.3 Painel de agente (U5)
1. Cabeçalho único arrasta o painel; duplo clique no título renomeia; chip de status muda (`ocioso`, `trabalhando…`, `aguardando aprovação`).
2. Com Claude real: trocar modelo e modo pelo rodapé; ações aparecem agrupadas, fim de turno como linha discreta.

### 4.4 Coordenador do projeto (C1–C5)
1. Explorador (esquerda): linha **Coordenador** no topo; times com líder e workers, ordenados por status; ponto de "não lido" some ao focar o painel.
2. Clique em **Coordenador**: abre a barra à direita (largura arrastável e lembrada; visibilidade lembrada por projeto).
3. Peça "crie um time para X": o Coordenador cria um líder, os chips `[[painel:N]]` focam o painel, o status do líder chega agrupado quando ele termina e aparecem sugestões.
4. `+` inicia nova conversa; o histórico lista a anterior e retoma ao clicar; expandir ocupa ~60% e `Esc` volta.

### 4.5 Configurações e atualizações (U6, U7)
1. Engrenagem ou `Ctrl+,` abre Configurações; `Esc` fecha. Seção Atualizações mostra versão atual, status e última verificação.
2. Sem `gh` no PATH (ou deslogado): a seção mostra o motivo e o comando `gh auth login`; o resto do app funciona.
3. Ponta a ponta (versão real, prereleases são ignoradas): com a 0.5.0 instalada, publique a 0.5.1 (`pwsh tools\publish.ps1` + `gh release create v0.5.1 artifacts\Quadro-Setup.exe`). Em **Verificar agora** o Quadro detecta, baixa, confere o SHA-256, mostra a faixa no topo; **Instalar e reiniciar** fecha, instala e reabre na 0.5.1. Com um agente trabalhando, a confirmação oferece instalar agora, agendar ou cancelar. Confirme com o Bruno antes de fechar o Quadro em uso.
4. **Instalar atualizações automaticamente** ligado: instala sozinho depois de 1 minuto sem agentes trabalhando.

## 5. 0.6 — roteiro consolidado

Todos os itens que o `docs/progress.md` deixou como manual/pendente (Fases 4–11, U1–C5, 0.5.x), num lugar só. "E2E" indica se o `npm run test:e2e` já cobre o item (com CLI falso). O que precisa de CLI real, reiniciar o PC ou atualizar a partir de uma versão publicada continua manual.

| ID | Origem | Passo | Resultado esperado | Coberto pelo E2E? |
|---|---|---|---|---|
| M1 | Fase 4 | No canvas, mover, redimensionar, dar zoom (Ctrl+roda) e pan (espaço/botão do meio) em painéis | Tudo segue o mouse sem saltos; posição e tamanho voltam ao reabrir | Não (só a renderização do canvas) |
| M2 | Fase 4 | No terminal, copiar um texto e colar com o botão direito | O texto colado aparece no shell | Não (digitar e ver a saída: sim, cenário 2) |
| M3 | Fases 5–6 | Com o `claude` real na UI: conversar, ver o streaming, um tool call, aprovar e negar | Resposta em streaming; aprovar executa, negar mostra a recusa e o turno termina | Parcial: conversa e "Permitir" com o Claude falso (cenários 3 e 4); negar e o CLI real, não |
| M4 | Fase 5 | Com o `claude` real: interromper um turno e mandar outra mensagem no mesmo painel | O turno para e a mensagem nova é respondida sem reabrir o agente | Não |
| M5 | Fase 7 | Com o `codex` real na UI: conversar, aprovar e retomar a sessão depois de fechar o painel | Aprovação aparece e funciona; "Retomar sessão" traz o histórico | Não |
| M6 | Fase 8 | Com o `agy` real na UI: conversar e aprovar um comando | Aprovação aparece; o comando roda depois de Permitir | Não |
| M7 | Fase 9 | Líder de time **Codex** e líder **Antigravity** reais criando 3 workers | Workers criados, `wait_for_any` devolve os resultados sem intervenção; no agy, tool longa não estoura o timeout | Não |
| M8 | Fase 9 | Worker Codex com cota disponível num time real | O worker trabalha e devolve o resultado ao líder | Não |
| M9 | Fase 10 | Matar o daemon (Gerenciador de Tarefas) com o app aberto | "Reconectando…", o daemon volta e os painéis reaparecem; terminais do boot anterior ficam `exited` até "Reiniciar" | Não |
| M10 | Fase 10 | Reiniciar o PC e usar "Retomar" em agentes claude, codex e agy | Cada um retoma a sessão anterior com o histórico | Não (precisa reiniciar o PC) — ver §2.5 |
| M11 | Fase 10 | Toasts: um agente termina o turno com a janela escondida; clicar no toast | Toast aparece; o clique abre a janela no painel certo | Não — ver §2.6 |
| M12 | Fase 11 | Todo o §2 deste roteiro (master + 3 workers, fechar janela, Encerrar tudo, reiniciar, toasts, linhas, medidores) | Conforme cada item do §2 | Parcial: fechar e reabrir a janela com o daemon vivo (cenário 5) e `daemon.shutdown` sem sobras (cenário 6) |
| M13 | Fase 11 | FPS com 12 painéis no DevTools (além do `perf-panes.mjs`) | ≥ 55 fps no pan/zoom | Não — ver §3 |
| M14 | U5 | Com Claude real: trocar modelo e modo de permissão pelo rodapé do painel | O próximo turno usa o modelo/modo novo | Não — ver §4.3 |
| M15 | C2/C3 | Coordenador e líder de time com CLI real (C2/C3 só tiveram teste de integração) | Coordenador cria o líder, recebe os eventos agrupados e responde | Não — ver §4.4 |
| M16 | C1–C5 | Itens visuais do §4.4 (explorador, barra do Coordenador, chips, histórico) | Conforme o §4.4 | Não |
| M17 | U6/U7 | Seção Atualizações e faixa do topo (conferência visual) | Conforme o §4.5 itens 1 e 2 | Não |
| M18 | U7/0.5.4 | Atualizador in-app ponta a ponta a partir da versão instalada para uma release publicada (não reabrir o Quadro durante o Setup) | Detecta, baixa, confere o SHA-256, instala e reabre na versão nova; abrir no meio só avisa e sai | Não — ver §4.5 item 3 (0.5.2→0.5.3 funcionou em 24/11; a proteção de 3 min da 0.5.4 ainda não foi exercitada numa atualização real) |
| M19 | 0.5.2 | Botão Copiar nos blocos de código e anexos de imagem (até 20) | "Copiado" por 1,5 s; as imagens chegam ao agente | Não |
| M20 | 0.5.2 | Imagem anexada para o **Codex** real | O Codex descreve a imagem | Não (Claude e Antigravity já testados ao vivo) |
| M21 | 0.5.5 | Mensagem do Coordenador ao líder e do líder ao worker | Aparece como "Mensagem do Coordenador"/"do líder de time", com o chip do painel, não como mensagem do usuário | Não |
| M22 | 0.6 Fase 1 | Primeira abertura do app instalado (RNF1) | A 1ª abertura de uma pasta nova não passa de +1 s sobre a 0.5.5 (na Fase 1 passou: ver progress, provável antivírus no node.exe novo) | Parcial: o smoke e o E2E sobem o daemon do Node embutido |
| M23 | 0.6 Fase 3 | Num projeto que é repo git: Novo agente com "Isolar em worktree git" marcado; ver o selo "worktree · quadro/…" no cabeçalho; criar um arquivo na pasta do selo e fechar o painel | O agente roda na pasta `../.quadro-worktrees/<repo>/<n>-<nome>`; ao fechar aparece "Mudanças não commitadas" com Remover/Manter/Cancelar; Manter deixa a pasta e o branch e mostra um aviso | Não (só o checkbox desabilitado fora de repo, cenário 3) |
| M24 | 0.6 Fase 3 | Líder de time real com 2 workers `isolate: true` (Claude e Codex) editando o mesmo arquivo; o líder faz o merge dos branches | Nenhum pedido de aprovação a cada escrita na worktree (Codex `workspace-write`); o merge fica no projeto; `close_worker` com arquivo sujo devolve `kept` | Não (integração com CLI falso cobre `cwd`, `list_workers` e `kept`) |
| M25 | 0.6 Fase 4 | Agente (Claude/Codex/Agy reais) num projeto git, sem worktree: pedir uma edição; abrir a aba "Mudanças (n)", escolher um arquivo, Reverter arquivo | A aba aparece só em repo git; lista A/M/D com diff colorido e o aviso de pasta compartilhada; Reverter (com confirmação) volta o arquivo ao início do turno e apaga um arquivo novo; ao fim de cada turno a contagem atualiza | Parcial: cenário 5 do E2E (Claude falso) e `tests/changes.int.test.ts` |
| M26 | 0.6 Fase 4 | Agente isolado (worktree) editando e commitando no branch; depois um arquivo de ~5 MB alterado | A aba mostra tudo desde a criação do branch (inclusive o que já foi commitado); com o arquivo grande aparece "diff truncado" e a UI não trava | Parcial: integração cobre os caps e o modo worktree |
| M27 | 0.6 Fase 5 | Líder de time real (Claude ou Codex) com limite "5 h ≥ X%" um pouco abaixo do uso atual; mandar uma mensagem | Toast "pausado pelo limite", aviso no transcript do líder e evento para o Coordenador; a mensagem nova fica com o selo "retido por limite"; o turno em andamento não é cortado; **Liberar** entrega; com a janela renovada (horário do reset) libera sozinho | Parcial: unit + integração (Claude falso) + conferência via CDP no pacote |
| M28 | 0.6 Fase 5 | Erro de cota **real** de Claude e Codex (conta sem cota) | O erro vira `reason: quota` com `resetsAt`; o Coordenador/líder recebe a sugestão (esperar ou recriar em outro CLI) | Não: o spike não conseguiu capturar amostra real sem esgotar a conta; só amostras sintéticas em `quotaError.test.ts`, `claudeEvents.test.ts` e `mapEvents.test.ts`. Ao acontecer, salvar a saída em `tests/fixtures/<cli>/quota-*.jsonl` |
| M29 | 0.6.0 | Instalar o `Quadro-Setup.exe` numa conta/máquina **sem Node no PATH** e abrir um agente | O app abre e o daemon roda com o Node embutido | Parcial: o smoke e o E2E rodam a cópia do pacote com PATH sem Node |
| M30 | 0.7 Fase 7 | Paleta: Ctrl+K no canvas e no composer, Ctrl+Shift+K dentro de um terminal, Ctrl+K dentro do terminal; escolher um prompt salvo com um agente em foco; "Projeto: …" com dois projetos abertos | Ctrl+K não abre dentro do terminal (o shell recebe), Ctrl+Shift+K abre em qualquer lugar; o prompt entra na caixa de mensagem do agente em foco; o projeto troca; recentes aparecem primeiro na próxima abertura | Parcial: cenário 6 do E2E (número do painel, terminal, Esc) |
| M31 | 0.7 Fase 7 | Busca global (Ctrl+Shift+F) num projeto real com histórico longo: resultado de uma mensagem antiga (mais de 200 itens atrás), de uma nota e de uma conversa anterior do Coordenador | A mensagem antiga abre com o painel paginando até ela e piscando; a nota recebe o foco; a conversa anterior abre a barra do Coordenador com "Conversas anteriores"; "indexando histórico…" aparece no primeiro uso depois de atualizar da 0.6 | Parcial: cenário 6 do E2E (resposta do fake, item exato pelo `seq`); paginação, nota e arquivo não |
| M32 | 0.7 Fase 7 | Ctrl+F num agente com respostas em Markdown (código, listas, negrito) e no Coordenador | "n de m", ↑/↓, Enter/Shift+Enter e Esc; a ocorrência atual destacada e no meio da lista; com o canvas em zoom 50% a rolagem continua certa | Parcial: cenário 6 do E2E (3 ocorrências, Enter dá a volta) |
| M33 | 0.7 Fase 8 | Exportar um agente com conversa longa (código, ferramentas, imagem) pelo botão de download do cabeçalho; exportar o Coordenador; exportar de novo | Abre o "Salvar como" em Documentos com `<projeto>-painel-<n>-<data>.md`; o toast mostra o caminho; o arquivo abre no Obsidian com as propriedades (pane, agent, model, project, datas) reconhecidas e os blocos de código intactos; na segunda vez o diálogo abre na pasta da primeira | Não (o diálogo nativo não é automatizável no E2E) |
| M34 | 0.7 Fase 8 | "Salvar como modelo…" (marcador no cabeçalho do líder) num time com 2 workers; criar a partir dele em **outro projeto** pelo Explorador e pela paleta ("Novo time: …"); renomear e apagar o modelo | O time novo tem líder e workers com o mesmo CLI, modelo, título e instruções, sem as conversas antigas; o líder recebe o briefing e usa os workers já abertos; nome repetido é recusado; o modelo some do Explorador e da paleta ao apagar | Parcial: `tests/teamTemplates.int.test.ts` (daemon com Claude falso) |
| M35 | 0.7 Fase 9 | Linha do tempo (aba ao lado de "Times" na barra esquerda, ou paleta → "Linha do tempo") num projeto real com um time trabalhando: filtros por time, painel e tipo; rolar até o fim; clicar num evento de painel fechado e num do Coordenador; virar a meia-noite com a aba aberta | Eventos aparecem ao vivo no topo, agrupados por dia (Hoje/Ontem/data); filtros combinam e "Limpar" volta tudo; rolar carrega páginas antigas; painel fechado fica desabilitado com "painel fechado"; evento do Coordenador abre a barra dele; o clique em outro painel foca e centraliza | Parcial: cenário 7 do E2E (turno ao vivo, chip Aprovações, clique foca) |
| M36 | 0.9 Fases 2–3 | Worker Claude real criado pelo líder (enxuto por padrão) e um solo Claude completo no mesmo projeto: comparar o "Contexto" dos dois após a 1ª resposta; trocar o solo para enxuto pelo rodapé e mandar outra mensagem | O worker mostra o selo "enxuto" e menos tokens que o completo; a troca reinicia com a mesma conversa em menos de 5 s; o menu `/` do enxuto mostra a nota | Parcial: cenário 12 do E2E (CLI falso recebe os argumentos) |
| M37 | 0.9 Fase 5 | Medidor com CLIs reais: um líder Claude, um agente Codex e um Antigravity; conferir a % com o log da sessão (`modelUsage.contextWindow` do Claude, `modelContextWindow` do Codex) | A % bate com used/size do log; a cor muda em 70% e 90%; a dica aparece uma vez e volta só depois de Limpar conversa | Parcial: cenário 13 do E2E (CLI falso), Claude haiku real conferido fora da interface (24.706 / 1.000.000) |
| M38 | 0.9 Fase 4 | Líder lendo a saída longa de um worker (`read_worker_output` com mais de 16 KB) | O líder recebe 16 KB, nota o corte e continua pelo cursor sem perder texto | Não |
| M39 | 0.11 Fase 5 | Busca real no MCP Registry pela aba Buscar (github, playwright, postgres); **Adicionar** um resultado npm | Resultados com versão, tipo de pacote e selo `deprecated`; remotos desabilitados com o motivo; o formulário vem preenchido com a versão fixada e o aviso de confiança | Parcial: busca real conferida pelo daemon na Fase 5 (`progress.md`); a tela não |
| M40 | 0.11 Fase 6 | Aba Importar com os arquivos reais (`~/.claude.json` com servidores do usuário e do projeto, `~/.codex/config.toml`); importar dois | Lista com origem, segredos destacados, "já adicionado" e remotos como não suportado; os importados aparecem em Meus conectores com os segredos em "definido"; os arquivos dos CLIs não mudam | Parcial: leitura dos arquivos reais conferida pelo daemon (6 servidores, 1 remoto); a tela não |
| M41 | 0.11 | Servidor npm real com token (ex.: GitHub com PAT) ligado no projeto; um agente Claude lista, descreve e chama uma ferramenta de leitura | Liga em até ~20 s na 1ª vez, responde dentro de `<connector-output>`; o token não aparece no transcript, no log nem no Gerenciador de Tarefas (linha de comando); desliga 5 min depois | Não (integração com servidor MCP falso) |
| M42 | 0.11 | Aprovação de ferramenta de escrita de conector com **Codex** e com **Antigravity** reais; clicar **Sempre liberar** | A pergunta aparece no painel com os argumentos; depois de Sempre liberar a 2ª chamada passa direto e a regra aparece em Ferramentas | Parcial: cenário 14 do E2E (Claude falso) |
| M43 | 0.11 | Worker criado pelo líder com `connectors: []` e outro com um conector só | O primeiro vê "nenhum conector"; o segundo vê só o dele | Parcial: `tests/connectorGateway.int.test.ts` |

## 6. Registro de execução

| Item | Data | Resultado | Notas |
|---|---|---|---|
| Automatizado (§0) | 2026-11-19 | typecheck, 226 unitários, 55 de integração, smoke do pacote (6 PASS) e perf rodados | perf: 6 rodadas, 49–71 fps |
| Fuses e RUN_AS_NODE (§1) | 2026-11-19 | OK | `-e` não executou como Node; `/security-review` não roda sem remoto, feita revisão manual |
| 2.1 Projeto < 10 s | | | |
| 2.2 Master + 3 workers | | | |
| 2.3 Fechar a janela | | | |
| 2.4 Encerrar tudo | | | |
| 2.5 Reiniciar o PC | | | |
| 2.6 Notificações | | | |
| 3 FPS (12 panes) | 2026-11-19 | automatizado: 49–71 fps | conferência manual no DevTools pendente |
| Automatizado (§0), 0.5.0 | 2026-11-23 | typecheck, 410 unitários, 60 de integração, smoke do pacote rodados | instalador gerado pelo `publish.ps1` |
| 4.1 Janela | | | |
| 4.2 Canvas | | | |
| 4.3 Painel de agente | | | |
| 4.4 Coordenador | | | |
| 4.5 Configurações/atualizações | 2026-11-23 | parcial: verificação real via `gh` respondeu "versão mais recente" (0.5.0 > release 0.4.0) | ponta a ponta 0.5.0 → 0.5.1 pendente |
| M23 | 2026-11-26 | OK | Cópia isolada do pacote 0.7.0 + Claude real (haiku). Selo `worktree · quadro/1-agent-1`, pasta `../.quadro-worktrees/projA/1-agent-1`, arquivo criado sem pedido de aprovação; ao fechar, "Mudanças não commitadas" com Remover/Manter/Cancelar; Manter deixou pasta e branch e mostrou o aviso. Aviso com caminho longo estourava a borda: corrigido (`overflow-wrap`). |
| M24 | 2026-11-26 | OK | Líder Codex + workers Codex e Antigravity com `isolate` (Antigravity no lugar do Claude: cota semanal do Claude em 95%). Merge dos dois branches no projeto com o conflito em `calc.js` resolvido pelo líder; `close_worker` do worker sujo devolveu `kept`, o limpo `branchKept`; nenhum pedido de aprovação para o usuário. Observação: o 1º `git commit` do worker Codex falha no sandbox (`index.lock` na `.git` principal; o sandbox do Codex no Windows protege `.git` mesmo com `writable_roots`) e o Codex repete com permissão elevada, aceita sozinha pelo modo automático. |
| M30 | 2026-11-26 | OK | Ctrl+K no terminal não abre (o shell recebe ^K), Ctrl+Shift+K abre, Esc fecha; Ctrl+K no canvas e no composer; prompt salvo entra no composer do agente em foco; "Projeto: projA" troca a aba; a última ação aparece primeiro ao reabrir. |
| M31 | 2026-11-26 | OK | Histórico de 330 itens (CLI falso): o resultado do seq 1 abre o painel paginando até ele e destacando a linha; a nota recebe o foco; a conversa arquivada abre a barra do Coordenador em "Conversas anteriores". "indexando histórico…" depois de atualizar da 0.6 não foi visto (banco novo). |
| M32 | 2026-11-26 | OK (com correção) | Markdown real do Codex: 8 ocorrências pintadas em negrito, lista e código; Enter/Shift+Enter, botões ↑/↓ e Esc. Zoom 50% com 110 ocorrências: a atual ficou visível em 25 passos. **Faltava Ctrl+F na barra do Coordenador**: implementado (abre quando o último clique foi na barra; os painéis ignoram o atalho nesse caso). |
| M33 | 2026-11-26 | Parcial | Conteúdo conferido pelo daemon: frontmatter YAML válido (js-yaml), cercas de código pareadas, nome `projA-painel-1-2026-11-26.md`; o "Salvar como" abre em Documentos. `model` faltava quando o painel usa o modelo padrão do CLI: agora vem o modelo que a sessão informou (depois do primeiro turno desde que o daemon subiu). **Falta (manual):** salvar pelo diálogo, toast com o caminho, abrir no Obsidian e a 2ª vez abrir na pasta da 1ª. |
| M34 | 2026-11-26 | OK | Time Codex (líder + Revisor Codex + Pesquisador Antigravity) salvo como modelo; nome repetido recusado; criado no projB pelo Explorador e pela paleta com mesmos CLIs, títulos e instruções, sem conversa antiga; o líder recebeu o briefing e não abriu workers novos; renomear e apagar refletem no Explorador e na paleta. |
| M35 | 2026-11-26 | OK (com correções) | Filtros por time, painel e tipo combinam e "Limpar" volta tudo; painel fechado desabilitado com "painel fechado"; clique foca o painel; evento do Coordenador abre a barra. **Corrigido:** (1) Coordenador criado fora da barra (outra janela/daemon) aparecia como "#0 Coordenador" e não abria: o store agora registra o id no `pane.created`; (2) rolar até o fim enquanto uma página carregava parava a paginação: a lista agora continua carregando enquanto estiver no fim. Virada da meia-noite não testada ao vivo (coberta pelo `groupByDay` + recálculo a cada minuto). |
| M33 (cont.) | 2026-11-27 | OK, menos o Obsidian | Pacote 0.7.1, cópia isolada, diálogo nativo dirigido por UI Automation + mensagens Win32 (BM_CLICK). "Salvar como" abre em Documentos com `projA-painel-1-2026-11-27`; salvar grava o arquivo (YAML válido, cercas pareadas) e o aviso "Exportado para <caminho>" aparece, quebrando a linha; a pasta usada fica em `export.lastDir` e o próximo diálogo abre nela. Não conferido: abrir no Obsidian (o frontmatter é YAML simples, que o Obsidian lê como propriedades). |
| M35 (cont.) | 2026-11-27 | OK | Depois da virada do dia, os eventos de 26/11 aparecem agrupados em "Ontem". |
