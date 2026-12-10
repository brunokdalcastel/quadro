import { posix } from 'node:path';
import { z } from 'zod';

/** Rules for the agent teams (0.8): retry cap, protected paths, test commands and alarms. Pure, no I/O. */

const GroupName = z.string().min(1).max(40).regex(/^[a-z0-9-_ ]+$/i);
const RetryCap = z.number().int().min(1).max(20);
const Minutes = z.number().int().min(1).max(240);

export const ProtectedGroupSchema = z.object({
  name: GroupName,
  paths: z.array(z.string().min(1).max(300)).min(1).max(50),
});
export type ProtectedGroup = z.infer<typeof ProtectedGroupSchema>;

/** `.quadro/regras.json`. Every field but `version` is optional; absent = default. */
export const RulesFileSchema = z
  .object({
    version: z.literal(1),
    retryCap: RetryCap.optional(),
    protected: z.array(ProtectedGroupSchema).max(20).optional(),
    testCommands: z.array(z.string().min(1).max(300)).max(20).optional(),
    alarms: z.object({ workerSilentMin: Minutes, approvalWaitMin: Minutes }).partial().strict().optional(),
  })
  .strict();
export type RulesFile = z.infer<typeof RulesFileSchema>;

/** Per-team adjustment. */
export const TeamRulesSchema = z.object({ retryCap: RetryCap.optional() }).strict();
export type TeamRules = z.infer<typeof TeamRulesSchema>;

export type RuleSource = 'padrão' | 'projeto' | 'time';

export interface EffectiveGroup {
  name: string;
  paths: string[];
  source: RuleSource;
}

export interface EffectiveRules {
  retryCap: number;
  protected: EffectiveGroup[];
  testCommands: string[];
  alarms: { workerSilentMin: number; approvalWaitMin: number };
  sources: { retryCap: RuleSource; alarms: RuleSource };
}

/** The group that is always protected: Quadro's own folder. */
export const QUADRO_GROUP = 'quadro';

const DEFAULT_GROUPS: ProtectedGroup[] = [
  { name: 'testes', paths: ['**/*.test.*', '**/*.spec.*', '**/tests/**', '**/__tests__/**'] },
  { name: 'ci', paths: ['.github/workflows/**', 'azure-pipelines.yml'] },
  { name: 'instrucoes', paths: ['**/CLAUDE.md', '**/AGENTS.md'] },
];

export const DEFAULT_RULES: EffectiveRules = {
  retryCap: 3,
  protected: [...DEFAULT_GROUPS.map((g) => ({ ...g, source: 'padrão' as const })), { name: QUADRO_GROUP, paths: ['.quadro/**'], source: 'padrão' }],
  testCommands: [],
  alarms: { workerSilentMin: 10, approvalWaitMin: 15 },
  sources: { retryCap: 'padrão', alarms: 'padrão' },
};

/** Team > project > default. The `quadro` group is always present and cannot be replaced. */
export function resolveRules(project?: RulesFile, team?: TeamRules): EffectiveRules {
  const groups = new Map<string, EffectiveGroup>(DEFAULT_RULES.protected.map((g) => [g.name, { ...g, paths: [...g.paths] }]));
  for (const g of project?.protected ?? []) {
    if (g.name === QUADRO_GROUP) continue;
    groups.set(g.name, { name: g.name, paths: [...g.paths], source: 'projeto' });
  }
  const quadro: EffectiveGroup = { name: QUADRO_GROUP, paths: ['.quadro/**'], source: 'padrão' };
  groups.set(QUADRO_GROUP, quadro);
  const alarmsFromProject = project?.alarms !== undefined && Object.keys(project.alarms).length > 0;
  return {
    retryCap: team?.retryCap ?? project?.retryCap ?? DEFAULT_RULES.retryCap,
    protected: [...groups.values()],
    testCommands: project?.testCommands ? [...project.testCommands] : [],
    alarms: {
      workerSilentMin: project?.alarms?.workerSilentMin ?? DEFAULT_RULES.alarms.workerSilentMin,
      approvalWaitMin: project?.alarms?.approvalWaitMin ?? DEFAULT_RULES.alarms.approvalWaitMin,
    },
    sources: {
      retryCap: team?.retryCap !== undefined ? 'time' : project?.retryCap !== undefined ? 'projeto' : 'padrão',
      alarms: alarmsFromProject ? 'projeto' : 'padrão',
    },
  };
}

const norm = (s: string): string => s.replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').toLowerCase();

/**
 * The first protected group a project-relative path falls in. Path and globs are normalized to `/` and lower case
 * (Node's glob matching is case-sensitive even on Windows, where file names are not).
 */
export function matchesProtected(relPath: string, groups: readonly Pick<ProtectedGroup, 'name' | 'paths'>[]): { name: string } | undefined {
  const p = norm(relPath);
  if (p === '' || p.split('/').includes('..')) return undefined;
  for (const g of groups) {
    for (const glob of g.paths) {
      try {
        if (posix.matchesGlob(p, norm(glob))) return { name: g.name };
      } catch {
        /* a malformed glob matches nothing */
      }
    }
  }
  return undefined;
}
