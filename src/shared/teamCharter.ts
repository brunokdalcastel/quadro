import { z } from 'zod';
import { AgentIdSchema, WorkerRoleSchema } from './types.js';

/** Team charter (0.10, G1): goal, done criteria, what not to do, deliverable, topology, roles, memory and limits. */

export const CHARTER_GOAL_MAX = 2000;
export const CHARTER_DONE_MAX = 10;
export const CHARTER_DONT_MAX = 15;
export const CHARTER_ROLES_MAX = 8;
export const DEFAULT_MAX_PARALLEL = 3;
export const DEFAULT_REVIEW = { everyTasks: 10, everyDays: 14 } as const;
/** Ceiling of what the daemon puts in front of a worker's first instruction (RNF3). */
export const WORKER_PREAMBLE_MAX_BYTES = 6 * 1024;

const Line = z.string().trim().min(1).max(500);

export const CriterionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('command'), command: z.string().trim().min(1).max(300), expect: z.literal('exit0').default('exit0') }),
  z.object({ kind: z.literal('check'), text: Line }),
]);
export type Criterion = z.infer<typeof CriterionSchema>;

export const TopologySchema = z.enum(['single', 'sequence', 'parallel', 'review']);
export type Topology = z.infer<typeof TopologySchema>;

export const MemoryPolicySchema = z.enum(['none', 'facts', 'facts+decisions']);
export type MemoryPolicy = z.infer<typeof MemoryPolicySchema>;

export const IsolatePolicySchema = z.enum(['auto', 'always', 'never']);
export type IsolatePolicy = z.infer<typeof IsolatePolicySchema>;

export const RoleSpecSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[a-z0-9][a-z0-9-_]*$/i, 'use letras, números, - ou _'),
  title: z.string().trim().min(1).max(100),
  workerRole: WorkerRoleSchema,
  agent: AgentIdSchema.optional(),
  model: z.string().min(1).max(100).optional(),
  /** What the role receives (contract input). */
  input: z.string().trim().max(1000).default(''),
  /** What the role must deliver (contract output). */
  output: z.string().trim().max(1000).default(''),
});
export type RoleSpec = z.infer<typeof RoleSpecSchema>;

export const CharterLimitsSchema = z.object({
  maxParallel: z.number().int().min(1).max(10).default(DEFAULT_MAX_PARALLEL),
  tokenBudget: z.number().int().min(1000).max(100_000_000).optional(),
  isolate: IsolatePolicySchema.default('auto'),
});
export type CharterLimits = z.infer<typeof CharterLimitsSchema>;

export const CharterReviewSchema = z.object({
  everyTasks: z.number().int().min(1).max(200).default(DEFAULT_REVIEW.everyTasks),
  everyDays: z.number().int().min(1).max(365).default(DEFAULT_REVIEW.everyDays),
});

export const TeamCharterSchema = z
  .object({
    version: z.literal(1),
    goal: z.string().trim().max(CHARTER_GOAL_MAX).default(''),
    done: z.array(CriterionSchema).max(CHARTER_DONE_MAX).default([]),
    dont: z.array(Line).max(CHARTER_DONT_MAX).default([]),
    deliverable: z.string().trim().max(500).default(''),
    topology: TopologySchema.default('single'),
    roles: z.array(RoleSpecSchema).max(CHARTER_ROLES_MAX).default([]),
    memory: MemoryPolicySchema.default('facts+decisions'),
    limits: CharterLimitsSchema.default({ maxParallel: DEFAULT_MAX_PARALLEL, isolate: 'auto' }),
    review: CharterReviewSchema.default({ ...DEFAULT_REVIEW }),
  })
  .superRefine((c, ctx) => {
    const ids = new Set<string>();
    c.roles.forEach((r, i) => {
      if (ids.has(r.id)) ctx.addIssue({ code: 'custom', path: ['roles', i, 'id'], message: `papel repetido: ${r.id}` });
      ids.add(r.id);
    });
  });
export type TeamCharter = z.infer<typeof TeamCharterSchema>;
export type TeamCharterInput = z.input<typeof TeamCharterSchema>;

/** An empty charter with every default (what the wizard starts from). */
export function emptyCharter(): TeamCharter {
  return TeamCharterSchema.parse({ version: 1 });
}

/** Every user-written text of a charter, for the secret scan. */
export function charterTexts(c: TeamCharter): string[] {
  return [
    c.goal,
    c.deliverable,
    ...c.dont,
    ...c.done.map((d) => (d.kind === 'command' ? d.command : d.text)),
    ...c.roles.flatMap((r) => [r.title, r.input, r.output]),
  ].filter((t) => t !== '');
}

/** Stable hash of a charter: tells whether the lead already received this version. */
export function charterHash(c: TeamCharter): string {
  // FNV-1a 64-bit over the JSON: pure and usable in the renderer too (not a security hash).
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const byte of utf8.encode(JSON.stringify(c))) {
    h ^= BigInt(byte);
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

const utf8 = new TextEncoder();
const byteLength = (text: string): number => utf8.encode(text).length;

const TOPOLOGY_TEXT: Record<Topology, string> = {
  single: 'one worker at a time; split only if needed',
  sequence: 'workers one after another, each building on the previous handoff',
  parallel: 'independent workers in parallel, each on its own part',
  review: 'an implementer, then a reviewer (preferably from another CLI)',
};

export function criterionText(c: Criterion): string {
  return c.kind === 'command' ? `\`${c.command}\` exits with 0` : c.text;
}

/** The "Team charter" block the lead receives (English, like the other Quadro prompts). Pure. */
export function renderCharter(c: TeamCharter): string {
  const out: string[] = ['## Team charter (set by the user in Quadro)'];
  if (c.goal) out.push(`Goal: ${c.goal}`);
  if (c.done.length > 0) {
    out.push('Done when (Quadro checks command criteria against the receipt; the user checks the rest):');
    for (const d of c.done) out.push(`- [${d.kind === 'command' ? 'command' : 'user check'}] ${criterionText(d)}`);
  }
  if (c.dont.length > 0) {
    out.push('Do not:');
    for (const d of c.dont) out.push(`- ${d}`);
  }
  if (c.deliverable) out.push(`Deliverable: ${c.deliverable}`);
  out.push(`Topology: ${c.topology} (${TOPOLOGY_TEXT[c.topology]}).`);
  if (c.roles.length > 0) {
    out.push('Roles (pass roleId to spawn_worker so the worker gets its contract):');
    for (const r of c.roles) {
      const who = [r.agent, r.model].filter(Boolean).join(' ');
      out.push(`- ${r.id}: ${r.title} (${r.workerRole}${who ? `, ${who}` : ''}). Input: ${r.input || '-'}. Output: ${r.output || '-'}.`);
    }
  }
  const lim = [`at most ${c.limits.maxParallel} busy workers at a time`];
  if (c.limits.tokenBudget !== undefined) lim.push(`token budget per task ${c.limits.tokenBudget}`);
  if (c.limits.isolate !== 'never') lim.push(c.limits.isolate === 'always' ? 'every implementer is isolated' : 'a second implementer at the same time is isolated');
  out.push(`Limits (enforced by Quadro): ${lim.join('; ')}.`);
  out.push('Before ending a task, call check_done to see which criteria are proved. Call get_team_charter to read this again.');
  return out.join('\n');
}

/** Automatic message to a lead whose charter changed. */
export function charterUpdateMessage(c: TeamCharter): string {
  return `[Quadro] The user updated the team charter. Follow it from now on; reply with a one-line acknowledgement and wait for the next task.\n\n${renderCharter(c)}`;
}

/** Fits `text` in `max` bytes, cut at a line end when possible. */
export function fitBytes(text: string, max: number): string {
  if (byteLength(text) <= max) return text;
  let cut = new TextDecoder().decode(utf8.encode(text).subarray(0, Math.max(0, max - 4))).replace(/\uFFFD+$/, '');
  const nl = cut.lastIndexOf('\n');
  if (nl > cut.length / 2) cut = cut.slice(0, nl);
  return `${cut}\n…`;
}

export interface WorkerPreambleInput {
  role?: RoleSpec | undefined;
  dont?: readonly string[];
  /** Project memory already rendered (facts and decisions). */
  memory?: string | undefined;
  handoff: string;
}

/**
 * What the daemon puts in front of a worker's first instruction: role contract, what not to do, project memory and
 * the handoff instruction, within 6 KB (memory is cut first, then the "do not" list). Pure.
 */
export function renderWorkerPreamble(p: WorkerPreambleInput, max = WORKER_PREAMBLE_MAX_BYTES): string {
  const parts: string[] = [];
  if (p.role) {
    parts.push(
      [
        `## Your role: ${p.role.title} (${p.role.id})`,
        ...(p.role.input ? [`You receive: ${p.role.input}`] : []),
        ...(p.role.output ? [`You must deliver: ${p.role.output}`] : []),
      ].join('\n'),
    );
  }
  const fixed = [...parts];
  const handoffBytes = byteLength(p.handoff);
  let dontText = p.dont && p.dont.length > 0 ? ['## Do not', ...p.dont.map((d) => `- ${d}`)].join('\n') : '';
  const base = (): number => byteLength([...fixed, dontText, p.handoff].filter(Boolean).join('\n\n')) + 8;
  if (base() > max) dontText = fitBytes(dontText, Math.max(0, max - handoffBytes - byteLength(fixed.join('\n\n')) - 16));
  let memory = p.memory ? `## Project memory\n${p.memory}` : '';
  if (memory) {
    const room = max - base() - 4;
    memory = room > 64 ? fitBytes(memory, room) : '';
  }
  return [...fixed, dontText, memory, p.handoff].filter(Boolean).join('\n\n');
}
