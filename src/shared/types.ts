import { z } from 'zod';
import { ConnectorNameSchema } from './connectors.js';
import { UsageKindSchema, UsageWindowSchema } from './usage.js';

export const RectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().positive(),
  h: z.number().finite().positive(),
});
export type Rect = z.infer<typeof RectSchema>;

export const ViewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().finite().min(0.05).max(8),
});
export type Viewport = z.infer<typeof ViewportSchema>;

export const ProjectSchema = z.object({
  id: z.string(),
  path: z.string(),
  name: z.string(),
  openedAt: z.number(),
  isOpen: z.boolean(),
  viewport: ViewportSchema,
});
export type Project = z.infer<typeof ProjectSchema>;

export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

export const PaneKindSchema = z.enum(['terminal', 'agent', 'note', 'label']);
export type PaneKind = z.infer<typeof PaneKindSchema>;

export const AgentIdSchema = z.enum(['claude', 'codex', 'antigravity']);
export type AgentId = z.infer<typeof AgentIdSchema>;

/** Git worktree of an isolated worker (B1): its own folder and branch, next to the repository. */
export const WorktreeSchema = z.object({
  path: z.string().min(1),
  branch: z.string().min(1),
  /** Commit the branch started from. */
  base: z.string().min(1),
  repoRoot: z.string().min(1),
  /** The project's folder relative to the repository root; '' when the project is the root. */
  subdir: z.string(),
});
export type Worktree = z.infer<typeof WorktreeSchema>;

export const WorkerRoleSchema = z.enum(['implementer', 'reviewer', 'investigator']);
export type WorkerRole = z.infer<typeof WorkerRoleSchema>;
/** Reviewers and investigators never edit files. A missing role means `implementer`. */
export function isReadOnlyRole(role?: WorkerRole): boolean {
  return role === 'reviewer' || role === 'investigator';
}

/** `lean`: the agent starts without the user's skills and MCP servers (only the `quadro` server). */
export const ContextProfileSchema = z.enum(['full', 'lean']);
export type ContextProfile = z.infer<typeof ContextProfileSchema>;

export const AgentConfigSchema = z.object({
  agent: AgentIdSchema,
  model: z.string().min(1).optional(),
  /** `coordinator`: the project's own agent (one per project, hidden from the canvas). `master`: a team lead. */
  role: z.enum(['coordinator', 'master', 'worker', 'solo']),
  permissionMode: z.string().min(1),
  sessionId: z.string().min(1).optional(),
  /** First instructions a team lead gave this worker; replayed when the team is duplicated. */
  briefing: z.string().min(1).max(64 * 1024).optional(),
  worktree: WorktreeSchema.optional(),
  /** Worker function; absent = `implementer`. */
  workerRole: WorkerRoleSchema.optional(),
  /** Protected-path rules the user released for this pane (until it closes). */
  releasedRules: z.array(z.string().max(40)).max(20).optional(),
  /** Context profile; absent = the role's default (see `effectiveContext`). */
  context: ContextProfileSchema.optional(),
  /** Role of the team charter this worker plays (0.10, G3). */
  roleId: z.string().min(1).max(40).optional(),
  /** Connectors this worker may use (0.11, K5); absent = all of the project, [] = none. */
  connectors: z.array(ConnectorNameSchema).max(20).optional(),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;
export type AgentRole = AgentConfig['role'];

/** Workers start lean by default; the coordinator, team leads and solo agents start with the full context. */
export function effectiveContext(config: Pick<AgentConfig, 'role' | 'context'>): ContextProfile {
  return config.context ?? (config.role === 'worker' ? 'lean' : 'full');
}

export const TerminalConfigSchema = z.object({
  shell: z.string().min(1),
  cwd: z.string().min(1),
  command: z.string().min(1).optional(),
});
export type TerminalConfig = z.infer<typeof TerminalConfigSchema>;

export const EmptyConfigSchema = z.object({});

/** Config schema per pane kind. */
export const PaneConfigSchemas = {
  terminal: TerminalConfigSchema,
  agent: AgentConfigSchema,
  note: EmptyConfigSchema,
  label: EmptyConfigSchema,
} as const satisfies Record<PaneKind, z.ZodType>;

const paneBase = {
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  /** Smallest free integer >= 1 within the project (0 for the hidden project coordinator). */
  number: z.number().int().min(0),
  rect: RectSchema,
  groupId: z.string().optional(),
  ownerPaneId: z.string().optional(),
  createdAt: z.number(),
  /** Not shown on the canvas, minimap, links or search (the project coordinator). */
  hidden: z.boolean().optional(),
};

export const PaneSchema = z.discriminatedUnion('kind', [
  z.object({ ...paneBase, kind: z.literal('terminal'), config: TerminalConfigSchema }),
  z.object({ ...paneBase, kind: z.literal('agent'), config: AgentConfigSchema }),
  z.object({ ...paneBase, kind: z.literal('note'), config: EmptyConfigSchema }),
  z.object({ ...paneBase, kind: z.literal('label'), config: EmptyConfigSchema }),
]);
export type Pane = z.infer<typeof PaneSchema>;

const createBase = {
  projectId: z.string(),
  title: z.string().min(1).max(200).optional(),
  rect: RectSchema,
  groupId: z.string().optional(),
  ownerPaneId: z.string().optional(),
};

export const CreatePaneSchema = z.discriminatedUnion('kind', [
  z.object({ ...createBase, kind: z.literal('terminal'), config: TerminalConfigSchema }),
  z.object({
    ...createBase,
    kind: z.literal('agent'),
    /** `worktree` is set by the daemon only (see `isolate`). */
    config: AgentConfigSchema.omit({ worktree: true }),
    /** Run the agent in its own git worktree and branch (B1). */
    isolate: z.boolean().optional(),
  }),
  z.object({ ...createBase, kind: z.literal('note'), config: EmptyConfigSchema.default({}) }),
  z.object({ ...createBase, kind: z.literal('label'), config: EmptyConfigSchema.default({}) }),
]);
export type CreatePane = z.infer<typeof CreatePaneSchema>;

export const PanePatchSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  rect: RectSchema.optional(),
  /** `null` removes the pane from its group. */
  groupId: z.string().nullable().optional(),
  /** Shallow-merged into the current config, then validated against the pane kind. */
  config: z.record(z.string(), z.unknown()).optional(),
});
export type PanePatch = z.infer<typeof PanePatchSchema>;

export const GroupSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  rect: RectSchema,
});
export type Group = z.infer<typeof GroupSchema>;

export const NoteSchema = z.object({ body: z.string(), updatedAt: z.number() });
export type Note = z.infer<typeof NoteSchema>;

// ---- Agents (Phase 5) ---------------------------------------------------------

export const AgentStatusSchema = z.enum(['starting', 'idle', 'working', 'awaiting_approval', 'error', 'exited']);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const DecisionSchema = z.enum(['allow', 'deny', 'allow_always']);
export type Decision = z.infer<typeof DecisionSchema>;
/** Extra answers an approval may offer besides allow/deny (connector approvals offer `allow_always`). */
export const ApprovalActionSchema = z.enum(['allow_always']);
export type ApprovalAction = z.infer<typeof ApprovalActionSchema>;

/** A status change of a team lead the project coordinator follows (§C3). */
/** `quota`: the CLI's usage limit ended a turn (B4). `held`: the team was paused by its quota limit (B3). */
export const LeadEventKindSchema = z.enum(['turn', 'interrupted', 'approval', 'error', 'exited', 'quota', 'held']);
export type LeadEventKind = z.infer<typeof LeadEventKindSchema>;
export const LeadEventSchema = z.object({
  paneId: z.string(),
  number: z.number().int(),
  title: z.string(),
  agent: AgentIdSchema,
  kind: LeadEventKindSchema,
  /** Start of the last reply (turn) or the error detail. */
  text: z.string().optional(),
  /** Unix seconds when the quota window resets (`quota`, `held`). */
  resetsAt: z.number().optional(),
  ts: z.number(),
});
export type LeadEvent = z.infer<typeof LeadEventSchema>;

/** Quota limit of a team lead or the coordinator (B3): hold new turns when `windowId` of `agent` reaches `threshold`. */
export const TeamLimitSchema = z.object({
  agent: AgentIdSchema,
  windowId: z.string().min(1).max(64),
  threshold: z.number().min(0.05).max(1),
});
export type TeamLimit = z.infer<typeof TeamLimitSchema>;

/** Hold state of a team, persisted in settings `team.hold.<paneId>`. Times in unix seconds except `since` (ms). */
export const TeamHoldSchema = z.object({
  held: z.boolean(),
  since: z.number().optional(),
  windowId: z.string(),
  /** Window label and usage when it was held, for the UI ("Claude 5 h ≥ 80%"). */
  label: z.string().optional(),
  used: z.number().optional(),
  resetsAt: z.number().optional(),
  /** The user released it: do not hold again until this window resets (or, without `until`, until usage drops). */
  released: z.object({ until: z.number().optional() }).optional(),
  /** What holds the team: the quota limit (0.8, default) or the task's token budget (0.10, G6). */
  reason: z.enum(['quota', 'budget']).optional(),
});
export type TeamHold = z.infer<typeof TeamHoldSchema>;

/** Who sent a message that an agent received from another agent (coordinator → lead, lead → worker). */
export const MessageFromSchema = z.object({
  role: z.enum(['coordinator', 'lead']),
  paneId: z.string(),
  /** Pane number when sent (the coordinator is 0). */
  number: z.number().int(),
  title: z.string(),
  agent: AgentIdSchema,
});
export type MessageFrom = z.infer<typeof MessageFromSchema>;

/** A slash command or skill the agent's CLI accepts at the start of a message (`/name args`). */
export const SlashCommandSchema = z.object({ name: z.string(), description: z.string().optional(), argumentHint: z.string().optional() });
export type SlashCommand = z.infer<typeof SlashCommandSchema>;

/** One shell command a team member ran, as the command receipt lists it (0.8). */
export const ReceiptCommandSchema = z.object({
  paneId: z.string(),
  paneNumber: z.number().int(),
  itemId: z.string(),
  /** Transcript row of the command's tool call in its own pane (to jump to it). */
  seq: z.number().int().optional(),
  command: z.string().max(2048),
  ok: z.boolean(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().int().min(0),
  tail: z.string().max(2048),
  /** Matches one of the project's test commands. */
  test: z.boolean(),
});
export type ReceiptCommand = z.infer<typeof ReceiptCommandSchema>;

export const ReceiptSuspiciousSchema = z.object({ rule: z.string(), paths: z.array(z.string()), paneNumber: z.number().int() });
export type ReceiptSuspicious = z.infer<typeof ReceiptSuspiciousSchema>;

/** State of one done criterion of the team charter in a lead's turn (0.10, G4): the rule decides, not the model. */
export const CriterionStateSchema = z.enum(['provado', 'provado, mas suspeito', 'falhou', 'não rodou', 'conferir', 'conferido']);
export type CriterionState = z.infer<typeof CriterionStateSchema>;
export const ReceiptCriterionSchema = z.object({
  kind: z.enum(['command', 'check']),
  text: z.string().max(500),
  state: CriterionStateSchema,
  /** Command criteria: the pane and exit code of the command that decided it. */
  paneNumber: z.number().int().optional(),
  exitCode: z.number().int().optional(),
});
export type ReceiptCriterion = z.infer<typeof ReceiptCriterionSchema>;

export const AgentEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session'), sessionId: z.string(), model: z.string().optional() }),
  z.object({ type: z.literal('status'), status: AgentStatusSchema, detail: z.string().optional() }),
  z.object({
    type: z.literal('user'),
    text: z.string(),
    /** Preview data URLs of attached images. */
    thumbs: z.array(z.string()).optional(),
    /** Set when another agent sent it; absent for the user's own messages. */
    from: MessageFromSchema.optional(),
  }),
  z.object({ type: z.literal('text.delta'), itemId: z.string(), delta: z.string() }),
  z.object({ type: z.literal('text.done'), itemId: z.string(), text: z.string() }),
  z.object({ type: z.literal('tool.start'), itemId: z.string(), name: z.string(), input: z.unknown() }),
  z.object({ type: z.literal('tool.end'), itemId: z.string(), ok: z.boolean(), output: z.string().optional(), exitCode: z.number().int().optional() }),
  z.object({ type: z.literal('approval.request'), approvalId: z.string(), title: z.string(), detail: z.string(), actions: z.array(ApprovalActionSchema).optional() }),
  z.object({ type: z.literal('approval.resolved'), approvalId: z.string(), decision: DecisionSchema }),
  z.object({
    type: z.literal('turn.end'),
    reason: z.enum(['completed', 'interrupted', 'error']),
    lastText: z.string(),
    usage: z.unknown().optional(),
  }),
  z.object({
    type: z.literal('error'),
    message: z.string(),
    /** `quota`: the CLI's usage limit ended the turn (B4). */
    reason: z.enum(['quota']).optional(),
    /** Unix seconds when the limit resets, when known. */
    resetsAt: z.number().optional(),
  }),
  /** Automatic message to the coordinator with lead events; shown as a collapsed status item, not a user message. */
  z.object({ type: z.literal('lead.status'), text: z.string(), events: z.array(LeadEventSchema), more: z.number().int().min(0) }),
  /** Account quota or context fill reported by the CLI. Not part of the transcript. */
  z.object({ type: z.literal('usage'), kind: UsageKindSchema, windows: z.array(UsageWindowSchema), plan: z.string().optional() }),
  /** Tokens the conversation occupies in the model's context window (`size` when the CLI reports it). Not part of the transcript. */
  z.object({ type: z.literal('context'), used: z.number().int().min(0), size: z.number().int().positive().optional() }),
  /** Slash commands and skills the CLI reported for this session. Not part of the transcript. */
  z.object({ type: z.literal('commands'), commands: z.array(SlashCommandSchema) }),
  /** A protected-path rule stopped an edit before it happened (Claude deny rule, agy approval). */
  z.object({ type: z.literal('guard.block'), rule: z.string(), path: z.string(), released: z.boolean().optional() }),
  /** An edit to protected paths was found in the turn's diff (Fase 5). */
  z.object({ type: z.literal('guard.flag'), rule: z.string(), paths: z.array(z.string()) }),
  /** The commands the team ran during the lead's turn, written right after its `turn.end` (0.8). */
  z.object({
    type: z.literal('receipt'),
    commands: z.array(ReceiptCommandSchema),
    failed: z.number().int().min(0),
    more: z.number().int().min(0),
    suspicious: z.array(ReceiptSuspiciousSchema).optional(),
    /** The charter's done criteria in this turn (0.10, G4). */
    criteria: z.array(ReceiptCriterionSchema).optional(),
  }),
]);
export type AgentEvent = z.infer<typeof AgentEventSchema>;

// ---- Search and project events (0.7 Fase 6) -------------------------------------

export const SearchSourceSchema = z.enum(['transcript', 'archive', 'note']);
export type SearchSource = z.infer<typeof SearchSourceSchema>;

/** A full-text match: `ranges` are [start, end) offsets of the matched terms inside `snippet`. */
export const SearchHitSchema = z.object({
  source: SearchSourceSchema,
  paneId: z.string(),
  paneNumber: z.number().int(),
  paneTitle: z.string(),
  /** Transcript item (`transcript`, `archive`). */
  seq: z.number().int().optional(),
  /** Archived coordinator conversation (`archive`). */
  sessionId: z.string().optional(),
  ts: z.number(),
  snippet: z.string(),
  ranges: z.array(z.tuple([z.number().int(), z.number().int()])),
});
export type SearchHit = z.infer<typeof SearchHitSchema>;

export const ProjectEventKindSchema = z.enum([
  'pane.created',
  'pane.closed',
  'turn.started',
  'turn.completed',
  'turn.interrupted',
  'approval.requested',
  'approval.resolved',
  'error',
  'quota',
  'team.held',
  'team.released',
  'retry.capped',
  'retry.released',
  'rule.blocked',
  'rule.flagged',
  'rule.released',
  'alarm',
  'charter.updated',
  'handoff',
  'criterion.checked',
  'decision',
  'task.tokens',
  'secret.blocked',
  'secret.released',
  'team.reviewed',
  'connector.started',
  'connector.stopped',
  'connector.failed',
  'connector.call',
]);
export type ProjectEventKind = z.infer<typeof ProjectEventKindSchema>;

/** One entry of the project's append-only event log (timeline). Pane fields are a copy made when it happened. */
export const ProjectEventSchema = z.object({
  id: z.number().int(),
  projectId: z.string(),
  ts: z.number(),
  kind: ProjectEventKindSchema,
  paneId: z.string().optional(),
  paneNumber: z.number().int().optional(),
  paneTitle: z.string().optional(),
  /** The team lead (or coordinator) the pane belonged to, or the lead itself. */
  teamId: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
});
export type ProjectEvent = z.infer<typeof ProjectEventSchema>;
