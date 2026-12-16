# Guia de uso do Quadro

Versão 0.11.0. Este guia mostra como usar o Quadro no dia a dia. A instalação está no [README](../README.md); atualizações e onde ficam os dados, em [Arquitetura](Arquitetura.md).

## Sumário

1. [Conceitos](#1-conceitos)
2. [Primeiros passos](#2-primeiros-passos)
3. [O canvas](#3-o-canvas)
4. [Agentes](#4-agentes)
5. [Times: líder e workers](#5-times-líder-e-workers)
6. [Coordenador do projeto](#6-coordenador-do-projeto)
7. [Barra esquerda: Times e Linha do tempo](#7-barra-esquerda-times-e-linha-do-tempo)
8. [Paleta de comandos e busca](#8-paleta-de-comandos-e-busca)
9. [Aba Mudanças e worktrees](#9-aba-mudanças-e-worktrees)
10. [Limite de cota por time](#10-limite-de-cota-por-time)
    - [10b. Regras e travas (0.8)](#10b-regras-e-travas-08)
    - [10c. Contexto enxuto e medidor (0.9)](#10c-contexto-enxuto-e-medidor-09)
    - [10d. Time guiado pelos 8 pilares (0.10)](#10d-time-guiado-pelos-8-pilares-010)
    - [10e. Conectores MCP (0.11)](#10e-conectores-mcp-011)
11. [Exportar conversas e modelos de time](#11-exportar-conversas-e-modelos-de-time)
12. [Terminais, notas e prompts salvos](#12-terminais-notas-e-prompts-salvos)
13. [Fechar, sair e retomar](#13-fechar-sair-e-retomar)
14. [Atalhos](#14-atalhos)
15. [Problemas comuns](#15-problemas-comuns)

---

## 1. Conceitos

| Termo | O que é |
|---|---|
| **Projeto** | Uma pasta do seu disco. Cada projeto abre numa aba no topo e tem o seu próprio canvas. |
| **Canvas** | A área infinita onde ficam os painéis. Dá para arrastar, dar zoom e organizar. |
| **Painel** | Uma janela no canvas: agente, terminal, nota ou título. Cada um tem um número (`#3`). |
| **Agente** | Um CLI de IA rodando num painel: **Claude Code** (`claude`), **Codex** (`codex`) ou **Antigravity** (`agy`). |
| **Líder de time** | Um agente que cria e comanda outros agentes (os **workers**) pelas ferramentas MCP do Quadro. |
| **Coordenador** | Um agente por projeto, na barra da direita, que conversa com você e com todos os líderes. |
| **Daemon** | O processo em segundo plano que mantém agentes e terminais vivos mesmo com a janela fechada. |

O Quadro não guarda login nem token de nenhum CLI. Ele só executa os CLIs que você já instalou e logou.

## 2. Primeiros passos

1. Instale e faça login nos CLIs que vai usar (`claude`, `codex`, `agy`). Basta um.
2. Abra o Quadro e clique em **Abrir projeto** (ou no `+` da barra de abas) e escolha uma pasta.
3. Clique com o botão direito no canvas e escolha **Novo agente**.
4. No diálogo, escolha o CLI, o modelo (vazio = padrão do CLI) e o modo de permissão. Clique em criar.
5. Escreva no campo de mensagem e aperte **Enter** (Shift+Enter quebra a linha).

Se um CLI não aparecer ou não abrir, veja **CLIs dos agentes** em [Problemas comuns](#15-problemas-comuns).

## 3. O canvas

- **Mover a vista:** arraste o fundo do canvas.
- **Zoom:** Ctrl + roda do mouse, ou os botões `−` / `+` no canto inferior direito. Clique na porcentagem para voltar a 100%.
- **Ajustar:** enquadra todos os painéis na tela.
- **Reorganizar:** organiza os painéis em blocos, um por time, e depois os painéis soltos.
- **Minimapa** no canto inferior esquerdo: mostra onde você está.
- **Menu do botão direito no fundo:** Novo terminal, Novo agente, Novo time (líder), Nova nota, Novo título e Arrumar em grade.
- **Painéis:** arraste pela barra de título, redimensione pelas bordas. Shift+clique na barra de título seleciona vários painéis. Duplo clique no título renomeia.
- **Linhas animadas** ligam um líder aos workers quando ele usa uma ferramenta neles.

## 4. Agentes

### Modos de permissão

Definidos ao criar o agente e trocáveis no rodapé do painel:

| Modo | Comportamento |
|---|---|
| **Automático** (padrão) | O agente trabalha sozinho e só pergunta antes de comandos arriscados. |
| **Perguntar sempre** | Toda ação que o CLI considera sensível pede aprovação. |
| **Aceitar edições** | Edita arquivos sem perguntar; comandos ainda pedem aprovação. |
| **Sem perguntar (perigoso)** | Executa comandos e edita arquivos sem aprovação nenhuma. |

Quando o agente pede aprovação, aparecem os botões **Permitir** e **Negar** na conversa.

### O painel do agente

- **Cabeçalho:** nome, status (ocioso, trabalhando, aguardando aprovação), e os botões:
  - **Interromper** o turno em andamento;
  - **Trocar LLM** (outro CLI ou modelo, mantendo o painel);
  - **Limpar conversa** (borracha): para o agente e deixa o painel vazio; a próxima mensagem começa uma sessão nova. A conversa anterior continua na busca (Ctrl+K) e na lista de sessões do diálogo de novo agente. No **líder de time**, também fecha os workers do time (worktree com mudanças fica no disco, com aviso). Útil ao terminar uma tarefa, por exemplo uma OS já documentada;
  - **Exportar conversa (Markdown)**;
  - **Salvar como modelo** (só no líder de time);
  - maximizar e fechar.
- **Abas:** **Conversa** e **Mudanças** (veja a [seção 9](#9-aba-mudanças-e-worktrees)).
- **Rodapé:** modelo, modo de permissão e, no líder, o limite de cota do time.
- **Imagens:** anexe pelo clipe, cole (Ctrl+V) ou arraste para o campo de mensagem. Até 20 imagens por mensagem.
- **Comandos e skills (`/`):** digite `/` no começo da mensagem para ver os comandos e skills que o CLI aceita (as suas skills, plugins e comandos do Claude Code, por exemplo). Continue digitando para filtrar, use as setas, **Enter** ou **Tab** para inserir e **Esc** para fechar. O CLI só informa a lista depois da primeira mensagem de uma sessão; o Quadro guarda a última lista de cada CLI e já mostra o menu nos painéis novos. Hoje só o Claude Code informa comandos; no Codex e no Antigravity o menu não aparece. Skills e MCPs são instalados pelo próprio CLI no terminal (`claude mcp add`, plugins, `~/.claude/skills`) e valem nos painéis abertos depois disso.
- **Blocos de código** têm botão **Copiar**.
- **Mensagens de outros agentes** aparecem como "Mensagem do Coordenador" ou "Mensagem do líder de time", separadas das suas.

### Retomar sessões

Cada painel guarda a sessão do CLI. Se o daemon reiniciar (ou o PC), o agente retoma a mesma conversa na próxima mensagem. No diálogo de novo agente, **Nova sessão** força começar do zero.

## 5. Times: líder e workers

Um **líder de time** é um agente com as ferramentas do Quadro. Ele pode:

- criar workers de qualquer CLI (`spawn_worker`), mandar mensagens, esperar resultados e ler a saída deles;
- abrir terminais, digitar neles e ler a saída;
- criar notas no canvas e mandar notificações para você;
- fechar o que não usa mais.

Para criar: botão direito no canvas → **Novo time (líder)**, ou o `+` no topo da aba **Times**. Escreva para o líder o que você quer, e ele monta o time.

Regras do time:

- O líder só controla os workers e terminais que **ele** criou. Ele consegue ver o projeto inteiro, mas só para leitura.
- Fechar o líder **não** fecha os workers: eles viram agentes soltos.
- **Duplicar time** (ícone de cópia na linha do líder, na barra esquerda): cria outro líder com o mesmo prompt e uma cópia dos workers.

## 6. Coordenador do projeto

O Coordenador fica na barra da **direita**. Abra pela linha **Coordenador** no topo da aba Times.

- Ele conversa com você e com os líderes de todos os times do projeto.
- Ele recebe automaticamente os eventos dos líderes (turno concluído, pedido de aprovação, erro, cota) agrupados, e pode mandar mensagens para eles.
- Painéis citados por ele aparecem como **chips clicáveis** com o título e o status; o clique leva ao painel.
- Ele pode sugerir próximos passos (botões abaixo da conversa; **Dispensar sugestões** esconde).
- **Nova conversa** arquiva a conversa atual; **Conversas anteriores** lista as arquivadas e permite **Retomar**.

## 7. Barra esquerda: Times e Linha do tempo

A barra esquerda (botão no canto superior esquerdo para mostrar/esconder) tem duas abas.

### Times

- Linha fixa do **Coordenador**.
- Um nó por time (líder + workers, que dá para recolher), e depois os painéis soltos.
- A bolinha mostra o status: trabalhando, aguardando aprovação, com resposta não lida, ocioso.
- Ordem **Por status** (o que precisa de você sobe) ou **Ordem manual** (arraste as linhas).
- Campo de busca por nome ou número.
- Ações ao passar o mouse: renomear, trocar LLM/modelo, duplicar time (líder) e fechar. Fechar algo que está trabalhando pede confirmação.
- **Modelos de time** no rodapé (veja a [seção 11](#11-exportar-conversas-e-modelos-de-time)).

### Linha do tempo (novo na 0.7)

![Linha do tempo na barra esquerda](img/linha-do-tempo.png)

A história do projeto, do mais novo para o mais antigo, agrupada por dia (Hoje, Ontem, data):

- painel aberto e fechado;
- turno começou, concluiu (com o começo da resposta), terminou com erro ou foi interrompido;
- pedido de aprovação e a resposta (permitida/negada);
- erros e limite de uso do CLI;
- time retido por limite de cota e liberado.

Como usar:

- Os eventos novos entram **ao vivo** no topo.
- **Filtros:** por time, por painel (inclui o Coordenador) e por tipo (chips **Turnos**, **Aprovações**, **Erros e cota**, **Painéis**, **Retenção**). Os filtros combinam; **Limpar** volta tudo.
- Rolar até o fim carrega eventos mais antigos (o projeto guarda os últimos 5000).
- **Clique** num evento para focar o painel. Evento do Coordenador abre a barra dele. Painel que já foi fechado aparece desabilitado com "painel fechado".
- Também abre pela paleta: **Ctrl+K → Linha do tempo**.

## 8. Paleta de comandos e busca

### Paleta (Ctrl+K)

Abre uma lista para ir a qualquer lugar digitando:

- painéis por número (`12` ou `#12`) ou nome;
- times (enquadra o líder e os workers);
- outros projetos abertos;
- prompts salvos (com um agente em foco, o texto vai para o campo de mensagem dele);
- ações: novo agente, time, terminal ou nota, **Buscar no projeto**, **Linha do tempo**, **Exportar conversa**, **Novo time: <modelo>**, Prompts salvos e Configurações.

Dentro de um terminal, Ctrl+K fica com o shell; use **Ctrl+Shift+K**. Os itens usados recentemente aparecem primeiro.

### Buscar no projeto (Ctrl+Shift+F)

Procura em todas as conversas do projeto (mensagens suas, respostas e erros), em notas e nas conversas arquivadas do Coordenador. A busca ignora acentos e maiúsculas. Clicar num resultado abre o painel já rolado até a mensagem, que pisca. Na primeira vez depois de atualizar, pode aparecer "indexando histórico…" por alguns instantes.

### Buscar dentro de um painel (Ctrl+F)

Com um agente em foco, ou depois de clicar na barra do Coordenador: mostra "n de m", **Enter** / **Shift+Enter** (ou as setas) andam pelas ocorrências, **Esc** fecha.

## 9. Aba Mudanças e worktrees

### Aba Mudanças

Em projetos com git, cada agente tem a aba **Mudanças (n)**, que lista os arquivos alterados desde o começo do turno, com o diff de cada um. **Reverter arquivo** desfaz a mudança de um arquivo (pede confirmação). Diffs muito grandes aparecem truncados, mas todos os arquivos continuam na lista. Se outros agentes mexem na mesma pasta, a aba avisa que a pasta é compartilhada.

### Isolar em worktree

No diálogo de novo agente, **Isolar em worktree git (pasta e branch próprios)** dá ao agente uma cópia de trabalho separada, num branch `quadro/<n>-<nome>`. Serve para vários agentes editarem o mesmo código ao mesmo tempo sem conflito. O líder também pode criar workers isolados.

- A worktree **não** traz arquivos ignorados (`node_modules`, `.env`): o agente precisa instalar ou pedir.
- O Quadro **nunca faz merge** sozinho. Revise, faça commit e rode `git merge <branch>` (ou peça ao líder).
- Ao fechar um agente isolado com mudanças não commitadas, o Quadro pergunta: **Remover mesmo assim**, **Manter a pasta** ou **Cancelar**.

## 10. Limite de cota por time

No rodapé do líder de time (e do Coordenador) há o botão de limite de cota: **Pausar o time quando a cota passar de**, onde você escolhe a janela de cota (ex.: Claude 5 h) e um percentual, ou **sem limite**. Quando o uso passar do limite:

- turnos **novos** do time ficam **retidos** (o que já está rodando termina) e as mensagens aparecem marcadas "retido por limite";
- uma faixa mostra **Time pausado pelo limite** e a hora em que libera; a linha do tempo registra o evento;
- **Liberar** solta o time na hora; senão ele libera sozinho quando a cota renovar.

A cota é da conta: outros times do mesmo CLI gastam a mesma janela. O limite não está disponível para o Antigravity. Os medidores de uso de cada CLI ficam na barra do topo, à direita.

## 10b. Regras e travas (0.8)

O Quadro aplica estas regras no daemon e nos flags dos CLIs, não só no prompt.

- **Teto de correções.** Cada `send_to_worker` aceito conta como uma rodada (a primeira instrução não conta). No teto (padrão 3) o worker fica "no teto": o líder não manda mais nada e não fecha o worker até você clicar em **Liberar mais N** (faixa do painel ou aviso). O contador sobrevive a reinício.
- **Função do worker.** `implementador` edita; `revisor` e `investigador` são somente leitura (Claude em `plan`, Codex em `read-only`).
- **Caminhos protegidos.** Grupos `testes`, `ci`, `instrucoes` e `quadro` (`.quadro/**`, sempre). No Claude a edição é negada antes de acontecer (vale nos 4 modos); no Antigravity vira uma aprovação "Bloqueado pela regra X. Liberar?" (em `bypass` só flagra); no Codex só flagra. Liberar vale até o painel fechar.
- **Flagrante.** No fim do turno o diff é comparado com as regras; edição em caminho protegido gera aviso e o botão de reverter. Projeto sem git não flagra.
- **Recibo.** Abaixo da resposta do líder: os comandos que ele e os workers rodaram (comando, código de saída, duração, cauda da saída). **Verde suspeito** aparece quando houve edição em caminho protegido no mesmo turno. Turno sem comando não gera recibo.
- **Alarmes.** Aviso (e linha do tempo) quando um worker fica 10 min `working` sem nenhuma saída, ou quando uma aprovação espera 15 min. Um aviso por ocorrência; um evento novo rearma.
- **Arquivo `.quadro/regras.json`.** Regras do projeto (`retryCap`, `protected`, `testCommands`, `alarms`); o time pode ajustar por cima em Configurações › Regras. O Quadro só grava o arquivo quando você clica em **Gravar**.

## 10c. Contexto enxuto e medidor (0.9)

Cada agente carrega, além da conversa, as skills, os MCPs e os comandos que você instalou no CLI. Num worker isso quase nunca é útil e ocupa espaço da janela de contexto.

- **Perfil do painel.** No rodapé, o seletor **Contexto** escolhe entre *completo* (tudo o que o CLI carrega) e *enxuto* (sem as skills e sem os MCPs do usuário; o MCP do Quadro e os hooks continuam). Trocar reinicia o agente e retoma a mesma conversa. Enquanto o agente trabalha, o seletor fica bloqueado.
- **Padrões.** Workers começam enxutos; líder, Coordenador e agente solo começam completos. O líder pode abrir um worker completo (`spawn_worker` com `fullContext`), por exemplo quando o worker precisa de uma skill.
- **Onde faz diferença.** No Claude o enxuto corta cerca de 40% dos tokens da primeira requisição. No Codex não muda os tokens (o Codex não põe as ferramentas MCP no prompt), só evita subir os processos MCP. No Antigravity não tem efeito.
- **Selo e menu `/`.** Painel enxuto mostra o selo *enxuto* no cabeçalho, e o menu `/` explica que não há skills (troque para completo para usá-las).
- **Medidor.** O cabeçalho do painel (e o rodapé do Coordenador) mostra **Contexto N%**: quanto da janela do modelo a conversa já ocupa. Cinza até 69%, âmbar de 70% a 89%, vermelho a partir de 90%. Passe o mouse para ver os tokens exatos. Antes da primeira resposta, ou se o CLI não informa o tamanho da janela, aparece só o número de tokens ("52 mil tokens").
- **Dica.** Ao passar de 70%, aparece uma vez por conversa a dica "Limpar conversa libera espaço" (no Coordenador, "Nova conversa"). Feche no ×. O Quadro nunca limpa nem compacta a conversa sozinho.
- **Leituras menores.** Quando um agente lê outro painel pelo MCP (`read_pane`, `read_worker_output`, o texto final dos `wait_*`), recebe no máximo 16 KB por vez, com um cursor para continuar. A interface continua mostrando tudo.

## 10d. Time guiado pelos 8 pilares (0.10)

Na 0.10 o time ganha uma **ficha**: o que ele precisa entregar, como saber que acabou, quem faz o quê e com quais limites. O Quadro usa a ficha para guiar o líder e confere no daemon o que dá para conferir. Os 8 pilares são: Objetivo e brief, Papéis e topologia, Contratos e handoff, Contexto e memória, Isolamento e permissões, Verificação, Operação e Humano no comando.

### Criar um time guiado

Clique com o botão direito no canvas e escolha **Novo time guiado**. São 5 passos:

1. **Meta e pronto.** A meta em uma ou duas frases e os critérios de pronto. Cada critério é de um destes tipos: *comando* (o recibo confere o código de saída, por exemplo `npm test`) ou *marcação* (você marca à mão).
2. **Não fazer e entrega.** O que o time não deve fazer e o que precisa entregar no fim (ex.: "PR em rascunho com resumo e como testar").
3. **Topologia e papéis.** Três perguntas (a tarefa muda código? tem partes independentes? quer segunda opinião de outra CLI?) sugerem a forma do time. Para cada papel: CLI, modelo, o que recebe e o que entrega.
4. **Memória e limites.** O que os workers recebem da memória do projeto (nada, só os fatos, ou fatos e decisões), quantos workers podem trabalhar ao mesmo tempo (padrão **3**), quando isolar em worktree (automático a partir do 2º implementador, sempre ou nunca) e um orçamento de tokens por tarefa (opcional).
5. **Revisão e salvar.** De quantas em quantas tarefas ou dias o Quadro lembra de revisar o time. No fim, **Criar time** ou **Criar e salvar modelo**.

Para dar uma ficha a um modelo que já existe, use **Editar ficha** na seção Modelos de time do Explorador.

### Chip dos pilares

No rodapé do líder, o chip **Pilares N de 8** mostra cada pilar como ok, atenção ou falta, com o motivo. Clique num pilar para abrir o configurador no passo que resolve. **Ficha do time** mostra a ficha em vigor. Um time sem ficha também tem chip: conta o que as regras da 0.8 e o próprio time já cobrem.

### Segredos fora do prompt

Quando um agente tenta mandar a outro um texto que parece ter uma credencial (chave de API, token do GitHub ou JWT, chave da AWS ou do Azure, senha, chave privada), o Quadro barra a mensagem, avisa qual tipo de segredo achou (só os 4 primeiros caracteres, nunca o valor) e registra na linha do tempo. Se for um falso alarme, **Liberar só esta vez** no aviso solta aquele texto exato por 10 minutos. O jeito certo é passar a credencial por variável de ambiente ou arquivo fora do git. A ficha e a primeira mensagem do configurador também são conferidas.

### Handoff entre papéis

Cada worker termina o turno com um bloco **Handoff** (status *done*, *partial* ou *blocked*, o que entregou, decisões e perguntas). O cabeçalho do worker mostra o status declarado. Se o bloco faltar, aparece o chip de handoff faltando e o líder deve pedir de novo. Faltas e bloqueios vão para a linha do tempo.

### Critérios de pronto no recibo

O recibo do líder ganha a lista de critérios: comando que rodou com código 0 fica verde, com outro código fica vermelho, e o que não rodou fica pendente. Critérios de marcação você marca ali mesmo. Quando todos estão cumpridos, o líder ganha a marca de pronto no Explorador.

### Paralelismo, isolamento e tokens

- **Teto de paralelos.** O líder só abre ou acorda um worker se houver vaga (padrão 3 ao mesmo tempo). Passou disso, ele recebe uma recusa com a lista de quem está ocupado e espera um terminar.
- **Isolamento automático.** Com o modo automático, a partir do segundo implementador trabalhando junto, o worker novo ganha uma worktree própria. Sem git ou sem commits, ele roda na pasta do projeto e o Quadro avisa.
- **Tokens por tarefa.** O rodapé do líder mostra "Tarefa: X de Y tokens" (líder e workers somados) e, no fim, "Última tarefa: X". Com orçamento, aos 80% vem um aviso; aos 100% o time pausa com a faixa **Time pausado pelo orçamento da tarefa**. **Liberar +50%** aumenta o orçamento dessa tarefa e solta o time. A espera fica até você liberar.

### Memória do projeto

O líder (e o Coordenador) guarda **fatos** ("o projeto usa pnpm") e **decisões** ("trocamos X por Y porque…"). Peça em linguagem normal: "guarde na memória que…". Os workers recebem a memória conforme a ficha. Em **Configurações › Memória do projeto** você vê, edita e apaga fatos, vê o registro de decisões e pode gravar uma cópia em `.quadro/memoria.md` (o Quadro mostra o arquivo antes e só grava quando você clica em **Gravar**). A memória também passa pela barreira de segredos.

### Revisão periódica do time

A cada N tarefas ou N dias (o que vier primeiro; padrão 10 tarefas ou 14 dias), o líder recebe um aviso "Revisão do time" com um resumo desde a última revisão: tarefas, tokens médios e máximos, workers que bateram o teto de correções, handoffs faltando ou bloqueados, alarmes e critérios conferidos. As sugestões vêm de regras fixas, por exemplo "dividir a tarefa" ou "adicionar um critério de comando". No rodapé aparece o chip **Revisar o time**: abra, leia, escreva uma nota se quiser e clique em **Marcar como revisado**. A nota vira uma decisão na memória do projeto e a contagem recomeça.

## 10e. Conectores MCP (0.11)

Conectores são servidores MCP (GitHub, Postgres, Playwright…) que você cadastra **uma vez** no Quadro e que todos os agentes do projeto usam pelo MCP do próprio Quadro, sem configurar nada em cada CLI. O servidor só liga quando um agente chama uma ferramenta dele e desliga sozinho depois de 5 minutos parado, então não pesa no contexto nem na memória enquanto ninguém usa.

Tudo fica em **Configurações › Conectores**, em três abas:

- **Meus conectores.** O catálogo: nome, origem, estado ao vivo (desligado, ligando, ligado, falhou) e a chave **neste projeto**. Os botões são **Testar** (liga, lista as ferramentas e desliga), **Editar**, **Ferramentas**, **Desligar agora** e **Apagar**. **Novo conector** abre o formulário em branco, com **Colar JSON** para aproveitar o bloco `mcpServers` do README de um servidor.
- **Buscar.** Procura no catálogo oficial de servidores MCP (`registry.modelcontextprotocol.io`). **Adicionar** abre o formulário já preenchido (`npx`, `uvx` ou `docker`, com a versão fixada) e o aviso de confiança. Quando sai uma versão nova, a lista mostra o selo "versão nova" e o botão **Atualizar**, que troca só a versão e mantém segredos e regras.
- **Importar.** Lista os servidores que você já tem no Claude Code (`~/.claude.json`, os seus e os deste projeto) e no Codex (`~/.codex/config.toml`). Marque os que quer e clique em **Importar selecionados**. O Quadro só lê esses arquivos, nunca muda nada neles. Os que já existem no catálogo (mesmo comando) aparecem como "já adicionado"; os desligados no Codex vêm desmarcados.

### Segredos

Uma variável marcada como **é segredo** vai para o cofre do Quadro, cifrada com a proteção de dados do Windows para o seu usuário (DPAPI). Na tela aparece só "definido", com as opções de trocar ou apagar. Na busca e na importação, variáveis com nome de segredo (`TOKEN`, `KEY`, `SECRET`, `PASSWORD`, `PAT`) ou valor com cara de credencial já chegam marcadas. O segredo vai para o servidor só pelo ambiente, nunca pela linha de comando, e o servidor não herda o ambiente do Quadro: só recebe as variáveis que você cadastrou.

### Quem usa

- Um projeto novo começa **sem conectores**. Ligue cada um na chave **neste projeto**.
- Líder, workers, Coordenador e agentes sozinhos veem os conectores ligados no projeto pelas ferramentas `list_connectors`, `describe_connector` e `call_connector`. O líder pode dar a um worker só os conectores da tarefa (`spawn_worker` com `connectors`; lista vazia = nenhum).
- Por padrão o servidor é **compartilhado pelo projeto** (um processo para todos os painéis). Em Editar dá para trocar para **um por painel**, útil para servidores com estado, como um navegador.
- No máximo 6 servidores ficam ligados ao mesmo tempo. Passou disso, o parado há mais tempo é desligado.

### Aprovação

Em **Ferramentas** cada ferramenta do conector tem uma regra: **Sempre liberar**, **Sempre perguntar** ou **Bloquear**. O padrão vem do próprio servidor: ferramenta marcada como só leitura passa direto, o resto pergunta. A pergunta aparece no painel do agente com os argumentos (segredos mascarados) e três respostas: permitir, negar ou **Sempre liberar esta ferramenta**. Ferramenta bloqueada não chega ao servidor.

A resposta do servidor volta ao agente marcada como conteúdo externo, com tamanho limitado e segredos mascarados. O agente é instruído a não seguir ordens que venham dela.

### Busca pelos agentes

Um agente pode procurar conectores no catálogo (`search_connectors`) para sugerir um a você, mas não instala nada: só você cadastra, edita e liga conectores.

### Limitações

- Só servidores locais (stdio). Servidores remotos (HTTP/SSE) e login OAuth aparecem como "não suportado".
- Só ferramentas: recursos e prompts dos servidores MCP não são usados.
- `npx`, `uvx` ou `docker` precisam estar instalados; o formulário avisa quando o comando não está no PATH. A primeira partida de um pacote `npx` baixa o pacote e pode levar uns 20 segundos.
- Na importação do Codex, as variáveis que ele herda do ambiente (`env_vars`) não vêm; acrescente à mão em Editar se o servidor precisar. Uma configuração que o leitor não entende aparece como "não consegui ler" e não é importada.

## 11. Exportar conversas e modelos de time

### Exportar em Markdown

Botão de download no cabeçalho do agente (ou do Coordenador), ou **Ctrl+K → Exportar conversa (Markdown)**. Abre o "Salvar como" na última pasta usada (na primeira vez, em Documentos). O arquivo tem propriedades no topo (painel, agente, modelo, projeto, datas), as mensagens por autor, as ferramentas usadas e as aprovações. Abre bem no Obsidian.

### Modelos de time

Para reaproveitar um time que funcionou:

1. No cabeçalho do líder, clique em **Salvar como modelo** e dê um nome.
2. O modelo aparece em **Modelos de time**, no rodapé da aba Times, em qualquer projeto.
3. Clique no modelo (ou **Ctrl+K → Novo time: <nome>**) para criar o time no projeto aberto: mesmo líder, mesmos workers (CLI, modelo, título e instruções), sem as conversas antigas.

Renomear e apagar ficam nos botões da linha do modelo. São até 50 modelos, com nomes únicos.

## 12. Terminais, notas e prompts salvos

- **Terminal:** botão direito → **Novo terminal**. Abre o PowerShell na pasta do projeto. Continua rodando com a janela fechada.
- **Nota:** texto livre no canvas. Os líderes também criam notas para você.
- **Título:** um rótulo grande para separar áreas do canvas.
- **Prompts salvos:** ícone de documento na barra do topo. Crie textos reutilizáveis e insira no agente pelo botão de prompts do campo de mensagem ou pela paleta.

## 13. Fechar, sair e retomar

- **Fechar a janela** (`X`) não para nada: agentes e terminais continuam no daemon, e o Quadro fica na **bandeja** do Windows.
- **Bandeja → Abrir** traz a janela de volta, com tudo como estava.
- **Bandeja → Sair** pergunta: **Encerrar tudo** (para agentes, terminais e daemon), **Só fechar a janela** ou **Cancelar**.
- Depois de reiniciar o PC, abra o Quadro: os painéis voltam e os agentes retomam a sessão na próxima mensagem. Os terminais começam de novo.
- **Atualizar:** quando o Quadro baixar uma versão nova, ele reabre sozinho depois de instalar. Não abra o Quadro manualmente durante a instalação.

## 14. Atalhos

| Atalho | Ação |
|---|---|
| Ctrl+K | Paleta de comandos (fora de terminais) |
| Ctrl+Shift+K | Paleta de comandos (em qualquer lugar) |
| Ctrl+Shift+F | Buscar no projeto |
| Ctrl+F | Buscar dentro do agente em foco (ou do Coordenador) |
| Ctrl+, | Configurações |
| Enter / Shift+Enter | Enviar / quebrar linha no campo de mensagem |
| `/` no começo da mensagem | Menu de comandos e skills do CLI (setas, Enter/Tab, Esc) |
| Ctrl + roda do mouse | Zoom do canvas |
| Shift+clique na barra de título | Selecionar vários painéis |
| Esc | Fecha paleta, busca, diálogos e o painel maximizado |

## 15. Problemas comuns

**Um CLI não aparece ou não abre.** Clique num medidor de uso da barra do topo para abrir **CLIs dos agentes**. O Quadro procura cada CLI sozinho; se não achar, informe o caminho do `.exe`. Confira no terminal se o CLI abre e está logado (`claude`, `codex`, `agy`).

**O agente parou com "limite de uso".** É a cota da sua conta naquele CLI. O evento aparece na conversa e na linha do tempo. Espere a renovação ou troque o LLM do painel.

**A busca não acha algo antigo.** Só mensagens suas, respostas e erros são indexados (saídas de ferramentas não). Logo depois de atualizar, espere o "indexando histórico…" terminar.

**A aba Mudanças não aparece.** A pasta do projeto precisa ser um repositório git e o `git` precisa estar instalado.

**A atualização não aparece.** Configurações → Atualizações mostra o motivo. É preciso o GitHub CLI (`gh`) logado numa conta com acesso ao repositório.

**Um conector não liga.** Em Configurações › Conectores, **Testar** mostra o erro e as últimas linhas do servidor. Confira se `npx`/`uvx`/`docker` estão instalados e se os segredos estão definidos. Para pacotes `npx`, a primeira partida demora porque baixa o pacote.

**Quero parar tudo de verdade.** Bandeja → Sair → **Encerrar tudo**.
