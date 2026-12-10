import type { AgentManager } from '../agents/agentManager.js';
import { agentCwd } from '../agents/agentManager.js';
import { isDenialText } from '../harnesses/claude/claudeArgs.js';
import { harnessKindOf } from '../harnesses/types.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import type { AgentEvent, Pane } from '../../shared/types.js';
import { matchesProtected, relativeToCwd } from './matchProtected.js';

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash']);
const MAX_TRACKED = 200;
const PATH_CAP = 500;

type AgentPane = Extract<Pane, { kind: 'agent' }>;

/** The file a refused tool call wanted to change: `file_path`/`notebook_path`, or the redirection targets of a Bash command. */
export function targetPaths(name: string, input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const o = input as Record<string, unknown>;
  if (name === 'Bash') {
    const cmd = typeof o['command'] === 'string' ? o['command'] : '';
    const out: string[] = [];
    for (const m of cmd.matchAll(/>>?\s*("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g)) {
      const t = (m[1] ?? '').replace(/^["']|["']$/g, '');
      if (t && !t.startsWith('&') && t !== '/dev/null') out.push(t);
    }
    return out;
  }
  for (const k of ['file_path', 'notebook_path']) {
    const v = o[k];
    if (typeof v === 'string' && v !== '') return [v];
  }
  return [];
}

export interface GuardMonitorDeps {
  store: Store;
  router: RpcRouter;
  agents: AgentManager;
  log: Logger;
  /** Protected groups in effect for the pane (the released ones are still in the list). */
  groupsFor: (paneId: string) => { name: string; paths: string[] }[];
}

/**
 * Turns the refusals of Claude's deny rules into `guard.block` events and applies the user's release of a rule
 * (restarting the worker with `--resume` so the rule leaves its command line). Antigravity reports its own blocks
 * through `guard.block` events; Codex has no pre-edit guard.
 */
export class GuardMonitor {
  private readonly calls = new Map<string, Map<string, { name: string; input: unknown }>>();
  private readonly announced = new Map<string, Set<string>>();
  private readonly restartAtTurnEnd = new Set<string>();
  private readonly off: () => void;

  constructor(private readonly d: GuardMonitorDeps) {
    this.off = d.agents.onEvent((paneId, e) => this.onEvent(paneId, e));
  }

  dispose(): void {
    this.off();
  }

  forget(paneId: string): void {
    this.calls.delete(paneId);
    this.announced.delete(paneId);
    this.restartAtTurnEnd.delete(paneId);
  }

  private onEvent(paneId: string, e: AgentEvent): void {
    switch (e.type) {
      case 'tool.start': {
        if (!EDIT_TOOLS.has(e.name)) return;
        let m = this.calls.get(paneId);
        if (!m) this.calls.set(paneId, (m = new Map()));
        if (m.size >= MAX_TRACKED) m.delete(m.keys().next().value as string);
        m.set(e.itemId, { name: e.name, input: e.input });
        return;
      }
      case 'tool.end':
        this.onToolEnd(paneId, e);
        return;
      case 'guard.block':
        if (e.released) this.applyRelease(paneId, e.rule);
        else this.recordBlock(paneId, e.rule, e.path);
        return;
      case 'turn.end':
        this.announced.delete(paneId);
        this.calls.delete(paneId);
        if (this.restartAtTurnEnd.delete(paneId)) void this.restart(paneId);
        return;
      default:
    }
  }

  private onToolEnd(paneId: string, e: Extract<AgentEvent, { type: 'tool.end' }>): void {
    const call = this.calls.get(paneId)?.get(e.itemId);
    if (!call) return;
    this.calls.get(paneId)?.delete(e.itemId);
    if (e.ok || !isDenialText(e.output)) return;
    const pane = this.agentPane(paneId);
    if (!pane) return;
    const project = this.d.store.projects.get(pane.projectId);
    if (!project) return;
    const cwd = agentCwd(project.path, pane.config.worktree);
    const groups = this.d.groupsFor(paneId);
    for (const target of targetPaths(call.name, call.input)) {
      const rel = relativeToCwd(cwd, target);
      const hit = rel === undefined ? undefined : matchesProtected(rel, groups);
      if (!hit || rel === undefined) continue;
      let seen = this.announced.get(paneId);
      if (!seen) this.announced.set(paneId, (seen = new Set()));
      if (seen.has(hit.name)) return;
      seen.add(hit.name);
      this.d.agents.inject(paneId, { type: 'guard.block', rule: hit.name, path: rel.slice(0, PATH_CAP) });
      return;
    }
  }

  private recordBlock(paneId: string, rule: string, path: string): void {
    const pane = this.agentPane(paneId);
    if (pane) tryRecordEvent(this.d.store, this.d.log, pane, 'rule.blocked', { rule, path });
  }

  /** Adds the rule to the pane's released list. Returns false when it was already there. */
  private applyRelease(paneId: string, rule: string): boolean {
    const pane = this.agentPane(paneId);
    if (!pane) return false;
    const cur = pane.config.releasedRules ?? [];
    if (cur.includes(rule)) return false;
    const updated = this.d.store.panes.update(paneId, { config: { ...pane.config, releasedRules: [...cur, rule] } });
    if (!updated) return false;
    this.d.router.broadcast('pane.updated', updated);
    tryRecordEvent(this.d.store, this.d.log, updated, 'rule.released', { rule });
    this.d.log.info('protected rule released', { paneId, rule });
    this.d.router.broadcast('worker.guard', { projectId: pane.projectId, paneId });
    return true;
  }

  /** The user lets this worker edit the paths of `rule` until the pane closes. */
  release(paneId: string, rule: string): void {
    const pane = this.agentPane(paneId);
    if (!pane) throw new Error('worker not found');
    if (pane.config.role !== 'worker') throw new Error('only workers have protected paths');
    if (!this.d.groupsFor(paneId).some((g) => g.name === rule)) throw new Error(`unknown rule ${rule}`);
    this.applyRelease(paneId, rule);
    if (harnessKindOf(pane.config.agent) !== 'claude') return; // agy asks again on its own; Codex has no guard
    if (!this.d.agents.isRunning(paneId)) return; // it starts with the new list
    const status = this.d.agents.state(paneId).status;
    if (status === 'idle') void this.restart(paneId);
    else this.restartAtTurnEnd.add(paneId);
  }

  private async restart(paneId: string): Promise<void> {
    try {
      if (this.d.agents.isRunning(paneId)) await this.d.agents.stop(paneId);
      await this.d.agents.start(paneId); // resumes the stored session, now without the released rule
    } catch (err) {
      this.d.log.warn('guard restart failed', { paneId, err: err instanceof Error ? err.message : String(err) });
    }
  }

  private agentPane(paneId: string): AgentPane | undefined {
    const p = this.d.store.panes.get(paneId);
    return p && p.kind === 'agent' ? p : undefined;
  }
}
