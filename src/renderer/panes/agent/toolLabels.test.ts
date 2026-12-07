import { describe, expect, it } from 'vitest';
import { toolLabel, toRows } from './toolLabels.js';
import type { Item } from './transcriptModel.js';

const tool = (key: number, name: string, input: unknown = {}): Item => ({ key, ts: 0, kind: 'tool', itemId: `i${key}`, name, input, done: true, ok: true, output: '' });
const text = (key: number): Item => ({ key, ts: 0, kind: 'assistant', itemId: `a${key}`, text: 'oi', streaming: false });

describe('toolLabel', () => {
  it('turns quadro tools into sentences and keeps other names', () => {
    expect(toolLabel('mcp__quadro__send_to_worker', { workerId: '2', message: 'x' })).toBe('Enviou para painel 2');
    expect(toolLabel('mcp__quadro__spawn_worker', { agent: 'codex', title: 'Documentador' })).toBe('Abriu o agente "Documentador"');
    expect(toolLabel('mcp__quadro__list_panes', {})).toBe('Consultou os painéis');
    expect(toolLabel('Bash', { command: 'ls' })).toBe('Bash');
  });

  it('recognises the names each CLI gives our tools', () => {
    expect(toolLabel('mcp_quadro_wait_for_worker', { workerId: 3 })).toBe('Aguardou painel 3');
    expect(toolLabel('quadro.list_panes', {})).toBe('Consultou os painéis');
  });

  it('shows the pane title instead of an internal id', () => {
    const names = (ref: string) => (ref === 'pane_abc' ? 'Documentador' : undefined);
    expect(toolLabel('mcp__quadro__wait_for_worker', { workerId: 'pane_abc' }, names)).toBe('Aguardou Documentador');
    expect(toolLabel('mcp__quadro__wait_for_worker', { workerId: 'pane_unknown' }, names)).toBe('Aguardou painel');
  });
});

describe('toRows', () => {
  it('hides ToolSearch and groups consecutive tool calls', () => {
    const rows = toRows([text(1), tool(2, 'ToolSearch'), tool(3, 'mcp__quadro__send_to_worker'), tool(4, 'mcp__quadro__wait_for_worker'), text(5)]);
    expect(rows.map((r) => r.kind)).toEqual(['item', 'tools', 'item']);
    const g = rows[1];
    expect(g?.kind === 'tools' && g.tools.map((t) => t.key)).toEqual([3, 4]);
  });

  it('keeps a single tool call as its own row', () => {
    expect(toRows([text(1), tool(2, 'Bash'), text(3)]).map((r) => r.kind)).toEqual(['item', 'item', 'item']);
  });
});
