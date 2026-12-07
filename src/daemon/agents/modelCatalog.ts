import type { AgentId } from '../../shared/types.js';

export type CliKind = 'claude' | 'codex' | 'agy';
export type ModelLister = (kind: CliKind) => Promise<string[]>;

export const cliKindOf = (agent: AgentId): CliKind => (agent === 'antigravity' ? 'agy' : agent);

/**
 * Why `model` cannot be used with `agent`, or undefined when it can. An unreadable (empty) catalog
 * cannot refuse anything.
 */
export async function modelProblem(models: ModelLister, agent: AgentId, model: string | undefined): Promise<string | undefined> {
  if (model === undefined) return undefined;
  let list: string[] = [];
  try {
    list = await models(cliKindOf(agent));
  } catch {
    /* treated as unknown */
  }
  if (list.length > 0 && !list.includes(model)) return `model "${model}" is not in the ${agent} catalog: ${list.slice(0, 30).join(', ')}`;
  return undefined;
}
