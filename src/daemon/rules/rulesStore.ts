import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { z } from 'zod';
import { DEFAULT_RULES, resolveRules, RulesFileSchema, TeamRulesSchema, type EffectiveRules, type RulesFile, type TeamRules } from '../../shared/rules.js';
import type { Logger } from '../log.js';
import { teamOf } from '../orchestration/teamLimits.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { detectRules } from './detectRules.js';

/** Where the project rules live and how the three layers (default, project, team) become the rules in force. */

export const RULES_REL = '.quadro/regras.json';
export const RULES_MAX_BYTES = 64 * 1024;

export const DraftSchema = z.object({ file: RulesFileSchema, found: z.array(z.string()) });
export type RulesDraft = z.infer<typeof DraftSchema>;

export const projectRulesKey = (projectId: string): string => `project.rules.${projectId}`;
export const draftKey = (projectId: string): string => `project.rulesDraft.${projectId}`;
export const seenKey = (projectId: string): string => `project.rulesSeen.${projectId}`;
export const teamRulesKey = (leadId: string): string => `team.rules.${leadId}`;

export interface ReadRules {
  file?: RulesFile;
  /** Portuguese message when the file exists but cannot be used (then the defaults apply). */
  error?: string;
  exists: boolean;
}

function describeIssue(e: z.ZodError): string {
  const i = e.issues[0];
  if (!i) return 'formato inválido';
  const where = i.path.length > 0 ? `${i.path.join('.')}: ` : '';
  return `${where}${i.message}`;
}

/** Reads and validates `<project>/.quadro/regras.json` (up to 64 KB). Never throws. */
export function readProjectRules(projectPath: string): ReadRules {
  const path = join(projectPath, RULES_REL);
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return { exists: false };
  }
  if (size > RULES_MAX_BYTES) return { exists: true, error: `Arquivo maior que ${RULES_MAX_BYTES / 1024} KB` };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return { exists: true, error: `JSON inválido (${e instanceof Error ? e.message : String(e)})` };
  }
  const r = RulesFileSchema.safeParse(json);
  return r.success ? { exists: true, file: r.data } : { exists: true, error: `Regras inválidas (${describeIssue(r.error)})` };
}

/** True when `dir` or one of its parents has a `.git` entry (no process is spawned). */
export function inGitRepo(dir: string): boolean {
  let cur = dir;
  for (let i = 0; i < 40; i++) {
    if (existsSync(join(cur, '.git'))) return true;
    const up = dirname(cur);
    if (up === cur || cur === parse(cur).root) return false;
    cur = up;
  }
  return false;
}

export interface ProjectRulesState {
  rules: EffectiveRules;
  /** The stored file as the user wrote it (undefined = none, or unusable). */
  file?: RulesFile;
  error?: string;
  storage: 'file' | 'db';
  git: boolean;
}

export interface RulesServiceDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  log: Pick<Logger, 'warn' | 'info'>;
}

export class RulesService {
  private readonly cache = new Map<string, { mtimeMs: number; size: number; read: ReadRules }>();

  constructor(private readonly d: RulesServiceDeps) {}

  private projectPath(projectId: string): string | undefined {
    return this.d.store.projects.get(projectId)?.path;
  }

  private readFileCached(projectPath: string): ReadRules {
    const path = join(projectPath, RULES_REL);
    try {
      const st = statSync(path);
      const hit = this.cache.get(path);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.read;
      const read = readProjectRules(projectPath);
      this.cache.set(path, { mtimeMs: st.mtimeMs, size: st.size, read });
      return read;
    } catch {
      this.cache.delete(path);
      return { exists: false };
    }
  }

  private readDb(projectId: string): ReadRules {
    const raw = this.d.store.settings.get<unknown>(projectRulesKey(projectId));
    if (raw === undefined || raw === null) return { exists: false };
    const r = RulesFileSchema.safeParse(raw);
    return r.success ? { exists: true, file: r.data } : { exists: true, error: `Regras inválidas (${describeIssue(r.error)})` };
  }

  private read(projectId: string): { read: ReadRules; storage: 'file' | 'db'; git: boolean } {
    const path = this.projectPath(projectId);
    if (path === undefined) return { read: { exists: false }, storage: 'db', git: false };
    const git = inGitRepo(path);
    return git ? { read: this.readFileCached(path), storage: 'file', git } : { read: this.readDb(projectId), storage: 'db', git };
  }

  forProject(projectId: string): ProjectRulesState {
    const { read, storage, git } = this.read(projectId);
    return { rules: resolveRules(read.file), ...(read.file && { file: read.file }), ...(read.error !== undefined && { error: read.error }), storage, git };
  }

  teamRules(leadId: string): TeamRules | undefined {
    const r = TeamRulesSchema.safeParse(this.d.store.settings.get<unknown>(teamRulesKey(leadId)));
    return r.success ? r.data : undefined;
  }

  /** The rules in force for a pane: its team's adjustment over the project's over the default. */
  forPane(paneId: string): EffectiveRules {
    const pane = this.d.store.panes.get(paneId);
    if (!pane) return DEFAULT_RULES;
    const { read } = this.read(pane.projectId);
    const lead = teamOf(this.d.store, paneId);
    return resolveRules(read.file, lead ? this.teamRules(lead.id) : undefined);
  }

  draft(projectId: string): RulesDraft | undefined {
    const r = DraftSchema.safeParse(this.d.store.settings.get<unknown>(draftKey(projectId)));
    return r.success ? r.data : undefined;
  }

  /** Validates and stores the project rules (file with git, database without), drops the draft and tells the UI. */
  save(projectId: string, input: RulesFile): ProjectRulesState {
    const file = RulesFileSchema.parse(input);
    const path = this.projectPath(projectId);
    if (path === undefined) throw new Error('projeto não encontrado');
    if (inGitRepo(path)) {
      const target = join(path, RULES_REL);
      mkdirSync(dirname(target), { recursive: true });
      const tmp = `${target}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
      renameSync(tmp, target);
      this.cache.delete(target);
    } else {
      this.d.store.settings.set(projectRulesKey(projectId), file);
    }
    this.d.store.settings.delete(draftKey(projectId));
    this.changed(projectId);
    return this.forProject(projectId);
  }

  discardDraft(projectId: string): void {
    this.d.store.settings.delete(draftKey(projectId));
    this.changed(projectId);
  }

  /** `null` removes the team's adjustment (back to the project's rules). */
  setTeamRules(leadId: string, rules: TeamRules | null): void {
    const lead = this.d.store.panes.get(leadId);
    if (!lead) return;
    if (rules === null || Object.keys(rules).length === 0) this.d.store.settings.delete(teamRulesKey(leadId));
    else this.d.store.settings.set(teamRulesKey(leadId), TeamRulesSchema.parse(rules));
    this.changed(lead.projectId);
  }

  /** A pane was closed: its team adjustment goes with it. */
  forgetPane(paneId: string): void {
    this.d.store.settings.delete(teamRulesKey(paneId));
  }

  /**
   * First team lead of a project with no rules anywhere: detects and keeps a draft (nothing is applied until the
   * user confirms), tells the user once.
   */
  ensureDraft(projectId: string): void {
    const s = this.d.store.settings;
    const path = this.projectPath(projectId);
    if (path === undefined || s.get(seenKey(projectId)) !== undefined) return;
    if (s.get(draftKey(projectId)) !== undefined || s.get(projectRulesKey(projectId)) !== undefined) return;
    if (this.readFileCached(path).exists) return;
    try {
      const found = detectRules(path);
      s.set(draftKey(projectId), found);
      s.set(seenKey(projectId), true);
      this.d.router.broadcast('notify', { projectId, message: 'Sugeri regras para este projeto. Confira em Configurações › Regras do projeto.' });
      this.changed(projectId);
    } catch (e) {
      this.d.log.warn('rules detection failed', { projectId, err: e instanceof Error ? e.message : String(e) });
    }
  }

  private changed(projectId: string): void {
    this.d.router.broadcast('rules.changed', { projectId });
    for (const p of this.d.store.panes.listByProject(projectId)) {
      if (p.kind === 'agent') this.d.router.broadcast('worker.guard', { projectId, paneId: p.id });
    }
  }
}
