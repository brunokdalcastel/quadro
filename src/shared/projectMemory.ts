import { z } from 'zod';

/** Project memory (0.10, G5): facts the team keeps and the append-only decision log. */
export const MAX_FACTS = 50;
export const MAX_FACTS_BYTES = 8 * 1024;
export const MAX_DECISIONS = 500;
/** `read_project_memory` answer cap. */
export const READ_MEMORY_BYTES = 16 * 1024;
/** Facts put in front of a worker. */
export const WORKER_FACTS_BYTES = 2 * 1024;
export const WORKER_DECISIONS = 10;

export const MemoryFactSchema = z.object({ id: z.string(), text: z.string().min(1).max(MAX_FACTS_BYTES), ts: z.number(), by: z.string() });
export type MemoryFact = z.infer<typeof MemoryFactSchema>;

export const MemoryDecisionSchema = z.object({
  id: z.string(),
  ts: z.number(),
  decision: z.string().min(1).max(2000),
  why: z.string().max(4000),
  by: z.string(),
  teamId: z.string().optional(),
});
export type MemoryDecision = z.infer<typeof MemoryDecisionSchema>;

export const ProjectMemorySchema = z.object({ facts: z.array(MemoryFactSchema), decisions: z.array(MemoryDecisionSchema) });
export type ProjectMemory = z.infer<typeof ProjectMemorySchema>;

const enc = new TextEncoder();
export const byteLength = (s: string): number => enc.encode(s).length;
const day = (ts: number): string => new Date(ts).toISOString().slice(0, 10);

/** Cuts `text` to `max` bytes at a line break when possible. */
function fit(text: string, max: number): string {
  if (byteLength(text) <= max) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let used = 0;
  for (const l of lines) {
    const n = byteLength(l) + 1;
    if (used + n > max) break;
    out.push(l);
    used += n;
  }
  return out.join('\n');
}

/**
 * Pure. Facts (oldest first) and the `decisions` newest decisions, in English labels for the prompt.
 * `factsBytes` cuts the facts; the whole text is cut to `maxBytes`.
 */
export function renderMemory(m: ProjectMemory, opts: { decisions: number; factsBytes?: number; maxBytes: number }): string {
  const parts: string[] = [];
  if (m.facts.length > 0) {
    const facts = m.facts.map((f) => `- ${f.text.replace(/\s*\n\s*/g, ' ')}`).join('\n');
    parts.push(`Facts:\n${opts.factsBytes !== undefined ? fit(facts, opts.factsBytes) : facts}`);
  }
  const decisions = [...m.decisions].sort((a, b) => b.ts - a.ts).slice(0, opts.decisions);
  if (decisions.length > 0) {
    parts.push(`Decisions (newest first):\n${decisions.map((d) => `- ${day(d.ts)}: ${d.decision}${d.why ? ` (why: ${d.why})` : ''}`).join('\n')}`);
  }
  return fit(parts.join('\n\n'), opts.maxBytes);
}

/** Pure. What `.quadro/memoria.md` holds, in Portuguese (it is for the user and the repository). */
export function memoryMarkdown(m: ProjectMemory, projectName: string): string {
  const facts = m.facts.length > 0 ? m.facts.map((f) => `- ${f.text.replace(/\s*\n\s*/g, ' ')}`).join('\n') : '_Nenhum fato._';
  const decisions =
    m.decisions.length > 0
      ? [...m.decisions]
          .sort((a, b) => a.ts - b.ts)
          .map((d) => `- **${day(d.ts)}**: ${d.decision}${d.why ? `\n  - Por quê: ${d.why}` : ''}`)
          .join('\n')
      : '_Nenhuma decisão._';
  return `# Memória do projeto ${projectName}\n\nGerado pelo Quadro. Edite pelo Quadro (Configurações → Memória do projeto); este arquivo é só uma cópia.\n\n## Fatos\n\n${facts}\n\n## Decisões\n\n${decisions}\n`;
}
