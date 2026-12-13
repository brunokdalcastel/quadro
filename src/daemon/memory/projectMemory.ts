import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  memoryMarkdown,
  READ_MEMORY_BYTES,
  renderMemory,
  WORKER_DECISIONS,
  WORKER_FACTS_BYTES,
  type MemoryDecision,
  type MemoryFact,
  type ProjectMemory,
} from '../../shared/projectMemory.js';
import type { MemoryPolicy } from '../../shared/teamCharter.js';
import type { Pane } from '../../shared/types.js';
import type { Logger } from '../log.js';
import { secretScan } from '../rules/secretScan.js';
import { MemoryLimitError } from '../store/repos/memoryRepo.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { teamOf } from '../orchestration/teamLimits.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

/** Where "Gravar em .quadro/memoria.md" writes, relative to the project folder. */
export const MEMORY_FILE_REL = '.quadro/memoria.md';

export class MemoryError extends Error {}

export interface ProjectMemoryDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  log?: Pick<Logger, 'warn' | 'info'>;
  /** Secret check of the MCP tools (refusal with a one-time release, SECRET_IN_PROMPT). */
  assertNoSecret?: (callerPaneId: string, texts: readonly string[]) => void;
  now?: () => number;
}

const who = (p: AgentPane): string => `#${p.number} ${p.title}`;

/**
 * Project memory (0.10, G5). Leads and the coordinator write facts and decisions through MCP tools; workers only read
 * what the daemon puts in front of their first instruction. The user edits facts and exports the file in Settings.
 */
export class ProjectMemoryService {
  private readonly now: () => number;

  constructor(private readonly d: ProjectMemoryDeps) {
    this.now = d.now ?? Date.now;
  }

  get(projectId: string): ProjectMemory {
    return { facts: this.d.store.memory.facts(projectId), decisions: this.d.store.memory.decisions(projectId).reverse() };
  }

  /** Tool `remember_fact`. */
  remember(caller: AgentPane, text: string): { fact: MemoryFact; facts: number } {
    this.d.assertNoSecret?.(caller.id, [text]);
    const fact = this.limit(() => this.d.store.memory.addFact(caller.projectId, text, who(caller), this.now()));
    this.changed(caller.projectId);
    return { fact, facts: this.d.store.memory.facts(caller.projectId).length };
  }

  /** Tool `record_decision`: appended to the log and to the timeline (event `decision`). */
  decide(caller: AgentPane, decision: string, why: string): { decision: MemoryDecision } {
    this.d.assertNoSecret?.(caller.id, [decision, why]);
    const team = teamOf(this.d.store, caller.id);
    const saved = this.d.store.memory.addDecision(caller.projectId, { ts: this.now(), decision: decision.trim(), why: why.trim(), by: who(caller), ...(team && { teamId: team.id }) });
    tryRecordEvent(this.d.store, this.d.log, caller, 'decision', { decision: saved.decision.slice(0, 200) }, saved.ts);
    this.changed(caller.projectId);
    return { decision: saved };
  }

  /** Tool `read_project_memory`: every fact and the newest decisions (default 20), within 16 KB. */
  read(projectId: string, decisions = 20) {
    const m = this.get(projectId);
    const text = renderMemory(m, { decisions, maxBytes: READ_MEMORY_BYTES });
    return { memory: text === '' ? '(empty)' : text, facts: m.facts.length, decisions: m.decisions.length };
  }

  /** What a worker gets in front of its first instruction, by the charter policy or the spawn override. */
  forWorker(projectId: string, policy: MemoryPolicy): string | undefined {
    if (policy === 'none') return undefined;
    const m = this.get(projectId);
    const text = renderMemory(m, { decisions: policy === 'facts+decisions' ? WORKER_DECISIONS : 0, factsBytes: WORKER_FACTS_BYTES, maxBytes: 4 * 1024 });
    return text === '' ? undefined : text;
  }

  /** Settings: the user changes a fact (no one-time release here: the user fixes the text). */
  updateFact(projectId: string, id: string, text: string): MemoryFact {
    this.noSecret(text);
    const f = this.limit(() => this.d.store.memory.updateFact(projectId, id, text));
    if (!f) throw new MemoryError('fato não encontrado');
    this.changed(projectId);
    return f;
  }

  deleteFact(projectId: string, id: string): void {
    if (!this.d.store.memory.deleteFact(projectId, id)) throw new MemoryError('fato não encontrado');
    this.changed(projectId);
  }

  /** The file "Gravar em .quadro/memoria.md" would write; nothing is written. */
  exportPreview(projectId: string): { path: string; content: string; exists: boolean } {
    const project = this.d.store.projects.get(projectId);
    if (!project) throw new MemoryError('projeto não encontrado');
    const path = join(project.path, MEMORY_FILE_REL);
    return { path, content: memoryMarkdown(this.get(projectId), project.name), exists: existsSync(path) };
  }

  /** Writes `.quadro/memoria.md`; called only after the user confirmed the preview. */
  exportSave(projectId: string): { path: string } {
    const { path, content } = this.exportPreview(projectId);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, path);
    this.d.log?.info('project memory exported', { projectId });
    return { path };
  }

  private noSecret(text: string): void {
    const hit = secretScan(text);
    if (hit) throw new MemoryError(`o texto parece ter ${hit.label} (começa com "${hit.preview}"); tire o segredo antes de salvar`);
  }

  private limit<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof MemoryLimitError) throw new MemoryError(e.message);
      throw e;
    }
  }

  private changed(projectId: string): void {
    this.d.router.broadcast('memory.changed', { projectId });
  }
}
