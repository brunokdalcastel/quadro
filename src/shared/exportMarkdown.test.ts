import { describe, expect, it } from 'vitest';
import { defaultExportName, EXPORT_TRUNCATED_NOTE, transcriptToMarkdown, yamlString, type ExportItem } from './exportMarkdown.js';

const T0 = Date.UTC(2026, 10, 26, 12, 0, 0);
let seq = 0;
const item = (kind: string, text: string, meta?: unknown): ExportItem => ({ seq: ++seq, kind, text, meta, ts: T0 + seq * 1000 });

const lead = { role: 'lead', paneId: 'p1', number: 1, title: 'Líder', agent: 'claude' } as const;
const event = { paneId: 'p2', number: 2, title: 'Worker', agent: 'codex', kind: 'turn', text: 'feito', ts: T0 } as const;

describe('transcriptToMarkdown', () => {
  it('renders every kind of item', () => {
    seq = 0;
    const items = [
      item('user', 'Faça o relatório', { thumbs: ['data:a', 'data:b'] }),
      item('text', 'Vou começar.\n\n```ts\nconst x = 1;\n```'),
      item('tool.start', 'mcp__quadro__spawn_worker', { itemId: 't1', input: { title: 'Revisor' } }),
      item('tool.end', 'ok', { itemId: 't1', ok: true }),
      item('tool.start', 'Bash', { itemId: 't2', input: { command: 'ls' } }),
      item('tool.end', 'boom', { itemId: 't2', ok: false }),
      item('approval.request', 'Executar npm test', { approvalId: 'a1', detail: 'npm test' }),
      item('approval.resolved', 'deny', { approvalId: 'a1' }),
      item('error', 'quebrou\nstack', {}),
      item('turn.end', 'fim', { reason: 'completed' }),
      item('user', 'Continue', { from: lead }),
      item('text', 'Ok.'),
      item('leadStatus', 'texto antigo', { events: [event], more: 2 }),
    ];
    const md = transcriptToMarkdown(
      { pane: 'Time: "A"', number: 3, agent: 'claude', model: 'opus', project: 'Demo', exportedAt: T0 },
      items,
    );
    expect(md).toMatchInlineSnapshot(`
      "---
      pane: "Time: \\"A\\""
      pane_number: 3
      agent: "Claude Code"
      model: "opus"
      project: "Demo"
      exported_at: "2026-11-26T12:00:00.000Z"
      first_item: "2026-11-26T12:00:01.000Z"
      last_item: "2026-11-26T12:00:13.000Z"
      ---

      # Time: "A"

      ## Usuário

      Faça o relatório

      [imagem] [imagem]

      ## Claude Code

      Vou começar.

      \`\`\`ts
      const x = 1;
      \`\`\`

      > ferramenta: Abriu o agente "Revisor" — ok

      > ferramenta: Bash — falhou

      > aprovação: Executar npm test — negada

      > erro: quebrou

      ## Mensagem do líder de time

      Continue

      ## Claude Code

      Ok.

      > status dos líderes: painel 2 concluiu o turno · +2 eventos
      "
    `);
  });

  it('marks a tool without result and omits the model when unset', () => {
    seq = 0;
    const md = transcriptToMarkdown({ pane: 'X', number: 0, agent: 'codex', project: 'P', exportedAt: T0 }, [
      item('tool.start', 'shell', { itemId: 'z' }),
    ]);
    expect(md).not.toContain('model:');
    expect(md).toContain('## Codex');
    expect(md).toContain('> ferramenta: shell — sem resposta');
  });

  it('cuts at the size cap and says so', () => {
    seq = 0;
    const items = Array.from({ length: 50 }, (_, i) => item('text', `${i} ${'x'.repeat(1000)}`));
    const md = transcriptToMarkdown({ pane: 'X', number: 1, agent: 'claude', project: 'P', exportedAt: T0 }, items, 10_000);
    expect(new TextEncoder().encode(md).length).toBeLessThanOrEqual(10_000);
    expect(md.trimEnd().endsWith(EXPORT_TRUNCATED_NOTE)).toBe(true);
    expect(md).toContain('0 xxx');
    expect(md).not.toContain('49 xxx');
  });

  it('exports an empty transcript with only the frontmatter and title', () => {
    const md = transcriptToMarkdown({ pane: 'Vazio', number: 2, agent: 'antigravity', project: 'P', exportedAt: T0 }, []);
    expect(md).not.toContain('first_item');
    expect(md.trimEnd().endsWith('# Vazio')).toBe(true);
  });
});

describe('yamlString', () => {
  it('escapes quotes, backslashes and control characters', () => {
    expect(yamlString('a "b" \\ c\nd\u0001')).toBe('"a \\"b\\" \\\\ c\\nd\\x01"');
  });
});

describe('defaultExportName', () => {
  it('builds <project>-painel-<n>-<date>.md', () => {
    expect(defaultExportName('Demo', 4, new Date(2026, 10, 6))).toBe('Demo-painel-4-2026-11-06.md');
  });
  it('makes the project name safe for Windows', () => {
    expect(defaultExportName('a:b/c*?"<>|d. ', 1, new Date(2026, 0, 1))).toBe('a-b-c------d-painel-1-2026-01-01.md');
    expect(defaultExportName('...', 1, new Date(2026, 0, 1))).toBe('quadro-painel-1-2026-01-01.md');
  });
});
