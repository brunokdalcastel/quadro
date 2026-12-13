import { describe, expect, it } from 'vitest';
import { memoryMarkdown, renderMemory, type ProjectMemory } from './projectMemory.js';

const mem: ProjectMemory = {
  facts: [
    { id: 'f1', text: 'Testes rodam com npm test', ts: 1, by: '#1 Líder' },
    { id: 'f2', text: 'O app usa\nnode:sqlite', ts: 2, by: '#1 Líder' },
  ],
  decisions: [
    { id: 'd1', ts: Date.UTC(2026, 11, 1), decision: 'Usar zod 4', why: 'já está no projeto', by: '#1 Líder' },
    { id: 'd2', ts: Date.UTC(2026, 11, 2), decision: 'Sem lib nova', why: '', by: '#0 Coordenador' },
  ],
};

describe('renderMemory', () => {
  it('lists facts and the newest decisions first', () => {
    const t = renderMemory(mem, { decisions: 1, maxBytes: 16_000 });
    expect(t).toBe('Facts:\n- Testes rodam com npm test\n- O app usa node:sqlite\n\nDecisions (newest first):\n- 2026-12-02: Sem lib nova');
  });
  it('cuts the facts at whole lines and can leave decisions out', () => {
    expect(renderMemory(mem, { decisions: 0, factsBytes: 40, maxBytes: 16_000 })).toBe('Facts:\n- Testes rodam com npm test');
    expect(renderMemory({ facts: [], decisions: [] }, { decisions: 10, maxBytes: 100 })).toBe('');
  });
});

describe('memoryMarkdown', () => {
  it('writes facts and decisions in Portuguese, oldest decision first', () => {
    const md = memoryMarkdown(mem, 'quadro');
    expect(md).toContain('# Memória do projeto quadro');
    expect(md).toContain('- **2026-12-01**: Usar zod 4\n  - Por quê: já está no projeto\n- **2026-12-02**: Sem lib nova');
    expect(memoryMarkdown({ facts: [], decisions: [] }, 'x')).toContain('_Nenhum fato._');
  });
});
