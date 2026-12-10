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

export const RuleSourceSchema = z.enum(['padrão', 'projeto', 'time']);
export type RuleSource = z.infer<typeof RuleSourceSchema>;

export const EffectiveGroupSchema = z.object({ name: z.string(), paths: z.array(z.string()), source: RuleSourceSchema });
export type EffectiveGroup = z.infer<typeof EffectiveGroupSchema>;

export const EffectiveRulesSchema = z.object({
  retryCap: z.number().int(),
  protected: z.array(EffectiveGroupSchema),
  testCommands: z.array(z.string()),
  alarms: z.object({ workerSilentMin: z.number().int(), approvalWaitMin: z.number().int() }),
  sources: z.object({ retryCap: RuleSourceSchema, alarms: RuleSourceSchema }),
});
export type EffectiveRules = z.infer<typeof EffectiveRulesSchema>;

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

/** The file form of effective rules (what the settings form edits and saves). The `quadro` group is implicit. */
export function rulesToFile(rules: EffectiveRules): RulesFile {
  return {
    version: 1,
    retryCap: rules.retryCap,
    protected: rules.protected.filter((g) => g.name !== QUADRO_GROUP).map((g) => ({ name: g.name, paths: [...g.paths] })),
    ...(rules.testCommands.length > 0 && { testCommands: [...rules.testCommands] }),
    alarms: { ...rules.alarms },
  };
}

/** The groups of the default rules without the implicit `quadro` one (the base of a detected draft). */
export function defaultGroups(): ProtectedGroup[] {
  return DEFAULT_RULES.protected.filter((g) => g.name !== QUADRO_GROUP).map((g) => ({ name: g.name, paths: [...g.paths] }));
}
