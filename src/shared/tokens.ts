/** "180 mil" style token count for the footer and notices (0.10, G6). */
export function tokensLabel(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',').replace(',0', '')} mi`;
  if (n >= 1000) return `${Math.round(n / 1000)} mil`;
  return String(n);
}

/** Footer line of a team task: "Tarefa: 180 mil de 300 mil tokens", "Tarefa: 12 mil tokens", "Tarefa: sem dado". */
export function taskLine(t: { tokens: number | null; budget?: number | undefined; active: boolean }): string {
  const head = t.active ? 'Tarefa' : 'Última tarefa';
  if (t.tokens === null) return `${head}: sem dado`;
  return t.budget !== undefined ? `${head}: ${tokensLabel(t.tokens)} de ${tokensLabel(t.budget)} tokens` : `${head}: ${tokensLabel(t.tokens)} tokens`;
}
