# CLAUDE.md

## Projeto
Quadro: app desktop pessoal (Windows) com um canvas infinito onde agentes de IA de linha de comando (Claude Code, Codex, Antigravity) e terminais rodam lado a lado, e um agente "master" coordena "workers" por MCP.

## Stack
- TypeScript (strict) em tudo
- Electron + React + Vite (UI)
- Daemon em Node.js 24 **embutido no instalador** (em dev, o Node do sistema), processo separado, dono dos PTYs e dos agentes
- node-pty + xterm.js; persistência com `node:sqlite`
- MCP: `@modelcontextprotocol/sdk` (servidor stdio)
- Só Windows 11 no MVP; código portável, mas só validado no Windows

## Fluxo de trabalho
- Spec-Driven Development: `docs/PRD.md` → `docs/Spec.md` → implementação por fases.
- Implementar uma fase por vez e registrar em `docs/progress.md`.
- Commits em Conventional Commits, sem linha Co-Authored-By.

## Padrões
- Código, nomes e comentários em inglês; docs em português
- Testes (Vitest) para toda função nova de lógica
- Toda leitura de saída de agente/terminal é limitada (cap de bytes + cursor)

## Restrições
- Código 100% autoral. Não copiar código, textos, nomes ou assets de produtos de terceiros.
- Sem telemetria e sem chamadas de rede além das que os próprios CLIs dos agentes fazem e das do GitHub CLI (`gh`) para consultar/baixar as releases do próprio repo do Quadro (atualizações), e GET de leitura ao MCP Registry oficial (`registry.modelcontextprotocol.io`), só quando o Bruno ou um agente usa a busca de conectores. Fora isso, o Quadro em si não abre conexões de rede.
- Nunca guardar tokens/credenciais dos agentes: o Quadro só executa os CLIs instalados, que usam o login do próprio usuário. Exceção (0.11): segredos de **conectores** cadastrados pelo Bruno ficam cifrados com DPAPI do usuário; continua proibido guardar login dos CLIs.
- Servidores locais só em 127.0.0.1, sempre com token.
- Não adicionar libs sem registrar na Spec.
