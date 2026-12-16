<h1 align="center">Quadro</h1>

<p align="center">
  <b>Seus agentes de IA trabalhando em time, numa tela só.</b><br/>
  Claude Code, Codex e Antigravity lado a lado num canvas infinito, com um agente comandando os outros.
</p>

<p align="center">
  <a href="https://github.com/brunokdalcastel/quadro/releases/latest/download/Quadro-Setup.exe"><img alt="Baixar para Windows" src="https://img.shields.io/badge/Baixar_para_Windows-Quadro--Setup.exe-0078D4?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>

<p align="center">
  <img src="docs/img/demo.gif" alt="Um líder de time (Claude Code) cria dois workers (Codex), cada um faz uma parte da tarefa e o líder junta o resultado" width="100%">
  <br/>
  <sub>Uma mensagem só: o líder cria dois workers, um escreve a função e o outro os testes; no fim ele roda os testes e entrega o resumo. Tempo real: 1min29s.</sub>
</p>

---

## O problema

Quem usa agentes de IA no terminal conhece a cena: o Claude Code numa janela, o Codex em outra, três terminais abertos, e você no meio copiando a resposta de um para colar no outro, sem saber quem já terminou.

Um agente sozinho já resolve muita coisa. Mas tarefas maiores têm partes que podem andar em paralelo (escrever o código, escrever os testes, revisar, rodar), e hoje quem faz essa divisão e esse leva-e-traz é você.

O Quadro põe um agente para fazer esse papel de gerente.

## Como funciona

```mermaid
flowchart LR
  V(["Você"]) --> C["Coordenador<br/>(um por projeto)"]
  V --> L1["Líder de time"]
  C --> L1
  C --> L2["Outro líder"]
  L1 --> W1["Worker<br/>(Claude)"]
  L1 --> W2["Worker<br/>(Codex)"]
  L1 --> T["Terminal"]
  L2 --> W3["Worker<br/>(Antigravity)"]
```

- **Cada projeto é uma pasta**, e cada pasta vira um quadro infinito. Nele ficam os **painéis**: agentes, terminais e notas, que você arrasta, agrupa e acompanha de longe.
- **Cada agente é o CLI de verdade**, o mesmo `claude`, `codex` ou `agy` que você já usa, com o seu login e o seu plano. O Quadro só mostra a conversa de um jeito melhor: respostas formatadas, as ferramentas que ele usou e botões de **Permitir/Negar** quando ele pede autorização.
- **O líder de time é um agente com superpoderes.** Além de programar, ele ganha ferramentas do Quadro para **criar outros agentes** (os workers), mandar tarefas, esperar o resultado, ler o que cada um fez, abrir terminais e fechar quem já terminou. Ele escolhe qual IA usar em cada worker.
- **Os workers são agentes normais.** Aparecem no quadro ligados ao líder por uma linha, e você pode abrir a conversa de qualquer um e falar direto com ele.
- **O Coordenador** é um chat na barra da direita que enxerga todos os times do projeto. Ele cria líderes, manda recado, acompanha o andamento e te avisa do que importa.

**O que aconteceu no vídeo lá em cima**, passo a passo:

1. Você manda **uma** mensagem para o líder: *"crie 2 workers Codex: um adiciona a função `filtrar` em `app.js`, o outro escreve os testes; depois rode `npm test` e me resuma"*.
2. O líder lê o projeto e cria os dois workers, cada um com instruções detalhadas que **ele mesmo** escreveu. Os painéis aparecem no quadro.
3. Os dois trabalham ao mesmo tempo. O líder espera o primeiro terminar, lê o que ele fez e espera o outro.
4. O líder roda `npm test` (8 de 8 passaram), fecha os workers e te entrega um resumo de três linhas.

Tudo isso levou 1min29s, e você só escreveu a primeira mensagem.

## Para que usar: exemplos reais

Os cinco primeiros exemplos abaixo foram **rodados de verdade** no Quadro 0.7.3, cada um num projeto pequeno de demonstração, com o Claude Code como líder. O texto citado é o que foi pedido; o resto é o que os agentes fizeram, e os testes foram conferidos depois.

### 1. Implementar e testar ao mesmo tempo

> *"Adicione exportação para CSV no relatório de vendas (vendas.js). Crie um worker Codex para o código e outro worker Codex para os testes com node:test; no fim rode `npm test` e me diga o que mudou."*

**Em 1min27s:** o líder definiu antes o formato exato da função `exportarCSV`, para que um worker escrevesse o código e o outro os testes **ao mesmo tempo**, sem um esperar o outro. O `npm test` passou (8 de 8), e o líder ainda avisou de dois riscos que ninguém tinha pedido para olhar: o Excel em português espera `;` como separador, e um campo que começa com `=` pode virar fórmula na planilha.

<img src="docs/img/exemplo-1-implementar-e-testar.png" alt="Líder à esquerda com o resumo e os dois workers Codex à direita" width="85%">

### 2. Segunda opinião de outra IA

> *"Implemente um cache de sessões em auth.js para não ir ao banco em toda requisição. Use um worker Claude para implementar. Quando ele terminar, peça para um worker Codex revisar procurando bugs e problemas de segurança, e corrija o que ele achar."*

**Em cerca de 8 minutos:** o worker Claude implementou o cache, com 11 testes. O worker Codex revisou e achou **1 problema grave, 2 médios e 3 baixos**. O grave: dava para continuar logado logo depois de revogar a sessão, porque o cache só era limpo quando o banco respondia. O líder mandou o Claude corrigir tudo e terminou com 20 testes passando.

<img src="docs/img/exemplo-2-segunda-opiniao.png" alt="Líder com o resumo, worker Claude que implementou e worker Codex com a tabela de achados da revisão" width="85%">

### 3. Caçar um bug por vários caminhos

O projeto tinha um bug plantado de propósito: um *retry* que, depois de um timeout do gateway, cobra o cliente de novo.

> *"Clientes reclamam que às vezes são cobrados duas vezes. Investigue: um worker lê os logs, outro tenta reproduzir num teste, outro olha os commits recentes. Junte as pistas, corrija e rode os testes."*

**Em 1min45s**, três investigações em paralelo:
- **Logs:** os pedidos 1042 e 1051 foram cobrados duas vezes, sempre um segundo depois de um timeout.
- **Teste:** reproduziu o defeito (2 cobranças onde deveria haver 1).
- **Commits:** apontou o commit exato que introduziu o retry.

O líder juntou as pistas, corrigiu com uma chave de idempotência, acrescentou dois testes (3 de 3 passando) e lembrou que os clientes dos dois pedidos precisam ser reembolsados.

<img src="docs/img/exemplo-3-cacar-bug.png" alt="Líder e três workers: logs, teste que reproduz o bug e análise dos commits" width="60%">

### 4. Comparar duas soluções e escolher a melhor

> *"parse.js quebra com vírgulas e aspas dentro de um campo. Crie dois workers isolados em worktree: um resolve com expressão regular e o outro com uma máquina de estados, cada um com testes. Compare e me diga qual você escolheria e por quê. Não faça merge."*

**Em 2min10s:** cada worker trabalhou na **própria cópia do repositório** (`git worktree`), sem um atrapalhar o outro. As duas versões passaram nos seus 7 testes. O líder ainda rodou as duas lado a lado em 12 casos difíceis e montou a comparação: a expressão regular ficou com 22 linhas e a máquina de estados com 57, mas só a segunda acertou a entrada vazia e o `\r` sozinho e dá erros com a posição exata. Ele recomendou a máquina de estados. Nada foi mesclado: a decisão fica com você, olhando o diff de cada uma na aba **Mudanças**.

<img src="docs/img/exemplo-4-comparar-solucoes.png" alt="Líder com a recomendação e dois workers, cada um na sua worktree" width="85%">

### 5. Infraestrutura com revisão embutida

> *"Escreva o Terraform de uma VM Linux com disco gerenciado e rede própria no Azure. Um worker escreve, outro revisa as regras de rede e segurança; abra um terminal, rode `terraform init` e `terraform validate` antes de me mostrar o resultado."*

**Em 4min12s:** um Codex escreveu os 6 arquivos (rede, firewall, VM Ubuntu com login só por chave SSH, disco de dados). O outro revisou e pegou, entre outras coisas, que a lista de IPs liberados para SSH aceitava `0.0.0.0/1` + `128.0.0.0/1`, o que **abriria a porta 22 para a internet inteira**. O autor corrigiu, e o líder abriu um terminal no próprio quadro, rodou `terraform init` e `terraform validate` e só respondeu depois do *"The configuration is valid."*

<img src="docs/img/exemplo-5-terraform.png" alt="Líder, worker que escreveu o Terraform, worker revisor e o terminal com terraform validate passando" width="60%">

### 6. Vários times de uma vez, pelo Coordenador

> Para o Coordenador: *"Crie dois times: um adiciona busca por nome no catálogo, com testes; o outro escreve a documentação da API. Me avise quando os dois terminarem."*

O Coordenador cria os dois líderes, cada um monta o seu time, e ele te avisa no fim. Dá para fechar a janela no meio, porque os agentes continuam rodando em segundo plano. Com o **limite de cota**, um time pausa sozinho se passar do percentual que você definir; na volta, a **linha do tempo** mostra tudo o que aconteceu.

**E quando um agente só basta?** Para uma pergunta rápida ou um ajuste pequeno, crie um agente solo. O Quadro continua útil como um lugar organizado para vários agentes avulsos, cada um na sua pasta, com histórico e busca.

## Por dentro de cada tela

### Um time inteiro à vista

O líder e seus workers ficam ligados por linhas no canvas. À esquerda, o explorador mostra quem está trabalhando, quem terminou e quem espera aprovação.

![Líder de time e os dois workers no canvas, ligados por linhas, com o explorador de times à esquerda](docs/img/canvas.png)

### Um chat para o projeto todo

O **Coordenador** fica na barra da direita e enxerga todos os times. Pergunte como as coisas estão, peça um próximo passo ou mande recado para um líder sem procurar o painel.

![Coordenador respondendo na barra da direita o que o time entregou e qual o próximo passo](docs/img/coordenador.png)

### Você sempre sabe o que mudou

<table>
  <tr>
    <td width="45%" valign="top">
      <img src="docs/img/mudancas.png" alt="Aba Mudanças com o diff do arquivo app.js">
    </td>
    <td valign="top">
      <p><b>Mudanças, arquivo por arquivo.</b> Cada agente tem uma aba com o diff do que ele mexeu, e você reverte um arquivo com um clique.</p>
      <p><b>Workers isolados, se quiser.</b> Um worker pode trabalhar na própria <code>git worktree</code>, sem pisar no código dos outros; o líder faz o merge no fim.</p>
      <p><b>Linha do tempo.</b> Agentes criados, turnos, aprovações e erros, em ordem, com link para o painel.</p>
      <p><b>Busca em todo o histórico</b> com <code>Ctrl+Shift+F</code>, e <code>Ctrl+K</code> para pular para qualquer painel ou ação.</p>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/img/busca.png" alt="Busca no projeto por 'filtrar' encontrando trechos das conversas" width="80%">
</p>

## E mais

- **Fechou a janela, nada parou.** Os agentes e terminais continuam rodando em segundo plano e voltam do jeito que estavam.
- **Limite de cota por time.** Diga até quantos % da cota um time pode gastar; passou disso, ele pausa e te avisa.
- **Modelos de time.** Salve um time que deu certo e recrie com um clique.
- **Time guiado pelos 8 pilares (0.10).** Uma ficha diz o objetivo, os papéis, o que cada um entrega e quando a tarefa está pronta; o Quadro confere segredos no prompt, limita os workers em paralelo (3 por padrão), mede tokens por tarefa, guarda a memória do projeto e lembra de revisar o time.
- **Conectores MCP sob demanda (0.11).** Cadastre GitHub, Postgres, Playwright e outros servidores MCP uma vez (busque no catálogo oficial ou importe do Claude Code e do Codex) e todos os agentes do projeto usam pelo Quadro. O servidor só liga quando alguém chama, os segredos ficam cifrados no Windows e cada ferramenta tem sua regra: liberar, perguntar ou bloquear.
- **Terminais e notas** no mesmo canvas, ao lado dos agentes.
- **Exporta qualquer conversa** em Markdown.
- **Se atualiza sozinho**, conferindo o SHA-256 de cada versão antes de instalar.
- **Seu login, suas chaves.** O Quadro só executa os CLIs que você já usa: não guarda token nenhum e não tem telemetria.

O passo a passo de cada recurso está no **[Guia de uso](docs/Guia-de-Uso.md)**, e como ele funciona por dentro em **[Arquitetura](docs/Arquitetura.md)**.

---

## Instalar

1. Baixe o **[Quadro-Setup.exe](https://github.com/brunokdalcastel/quadro/releases/latest/download/Quadro-Setup.exe)** e execute. Ele instala só para o seu usuário, sem pedir administrador.
2. Tenha instalados e logados os CLIs que for usar: [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex) e/ou Antigravity.
3. Abra o Quadro, escolha a pasta de um projeto e crie seu primeiro time.

Funciona no Windows 11 e não precisa de Node.js instalado. O instalador ainda não é assinado, então o SmartScreen pode avisar na primeira vez: **Mais informações → Executar assim mesmo**.

<details>
<summary><b>In English</b></summary>

Quadro is a Windows desktop app with an infinite canvas where CLI coding agents (Claude Code, Codex and Antigravity) run side by side with terminals and notes. One agent can lead a team: through Quadro's own MCP server it spawns workers, hands out tasks, waits for them and reads their output, optionally in isolated git worktrees. A project-wide Coordinator chat sees every team, a background daemon keeps agents alive when the window closes, and every change is shown as a per-file diff.

Architecture notes (in Portuguese): [docs/Arquitetura.md](docs/Arquitetura.md).

</details>

## Licença

O código está aberto para leitura, mas todos os direitos são reservados: você pode baixar e usar o Quadro à vontade; copiar, modificar ou redistribuir o código exige autorização do autor (veja o [LICENSE](LICENSE)). Os tipos do protocolo do Codex em `src/daemon/harnesses/codex/protocol/` são gerados pelo próprio Codex (Apache-2.0); veja o [NOTICE](NOTICE).
