import { ProjectMemorySchema } from './projectMemory.js';
import {
  ConnectorInputSchema,
  ConnectorUpdateSchema,
  ConnectorRuntimeSchema,
  ConnectorTestResultSchema,
  ConnectorViewSchema,
  ImportApplyResultSchema,
  ImportScanResultSchema,
  ParsedServersSchema,
  RegistrySearchResultSchema,
  RuntimeCheckSchema,
  ToolPolicyValueSchema,
  VERSION_RE,
} from './connectors.js';
import { z } from 'zod';
import { ImageAttachmentSchema, imagesBase64Size, MAX_IMAGES, MAX_TOTAL_IMAGES_BASE64 } from './images.js';
import { UsageEntrySchema } from './usage.js';
import { SavedPromptSchema, SavePromptSchema } from './prompts.js';
import { TeamTemplateSchema } from './teamTemplates.js';
import { TeamCharterSchema } from './teamCharter.js';
import { EffectiveRulesSchema, RuleSourceSchema, RulesFileSchema, TeamRulesSchema } from './rules.js';
import {
  AgentConfigSchema,
  AgentEventSchema,
  AgentIdSchema,
  SlashCommandSchema,
  AgentStatusSchema,
  ContextProfileSchema,
  CreatePaneSchema,
  ApprovalActionSchema,
  DecisionSchema,
  GroupSchema,
  NoteSchema,
  PanePatchSchema,
  PaneSchema,
  ProjectEventKindSchema,
  ProjectEventSchema,
  ProjectSchema,
  ReceiptCriterionSchema,
  SearchHitSchema,
  MessageFromSchema,
  RectSchema,
  TeamHoldSchema,
  TeamLimitSchema,
  ViewportSchema,
} from './types.js';

// ---- Envelope ---------------------------------------------------------------

export const ErrorCodeSchema = z.enum(['BAD_REQUEST', 'NOT_FOUND', 'FORBIDDEN', 'BUSY', 'INTERNAL']);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ReqSchema = z.object({
  t: z.literal('req'),
  id: z.number().int().nonnegative(),
  method: z.string(),
  params: z.unknown().optional(),
});
export type Req = z.infer<typeof ReqSchema>;

export const ResSchema = z.discriminatedUnion('ok', [
  z.object({ t: z.literal('res'), id: z.number().int().nonnegative(), ok: z.literal(true), result: z.unknown() }),
  z.object({
    t: z.literal('res'),
    id: z.number().int().nonnegative(),
    ok: z.literal(false),
    error: z.object({ code: ErrorCodeSchema, message: z.string() }),
  }),
]);
export type Res = z.infer<typeof ResSchema>;

export const EvtSchema = z.object({ t: z.literal('evt'), topic: z.string(), data: z.unknown() });
export type Evt = z.infer<typeof EvtSchema>;

// ---- Methods ----------------------------------------------------------------

const Empty = z.object({});
const CliStatusSchema = z.object({
  kind: z.enum(['claude', 'codex', 'agy']),
  found: z.boolean(),
  path: z.string().optional(),
  version: z.string().optional(),
  custom: z.string().optional(),
  error: z.string().optional(),
});

export const PendingApprovalSchema = z.object({
  approvalId: z.string(),
  paneId: z.string(),
  title: z.string(),
  detail: z.string(),
  actions: z.array(ApprovalActionSchema).optional(),
});
export const AgentStateSchema = z.object({
  status: AgentStatusSchema,
  lastText: z.string(),
  pendingApprovals: z.array(PendingApprovalSchema),
  /** Last context fill of the pane's current session (0.9). */
  context: z.object({ used: z.number(), size: z.number().optional() }).optional(),
});
export const TranscriptItemSchema = z.object({
  seq: z.number().int(),
  kind: z.string(),
  text: z.string(),
  meta: z.unknown().optional(),
  ts: z.number(),
});
export const ClosedSessionSchema = z.object({
  sessionId: z.string(),
  agent: AgentIdSchema,
  model: z.string().optional(),
  title: z.string(),
  closedAt: z.number(),
  /** Coordinator conversations: the leads it followed (restored on resume). */
  follow: z.object({ all: z.boolean(), paneIds: z.array(z.string()) }).optional(),
});
export const SuggestionSchema = z.object({ label: z.string(), prompt: z.string() });

/** A file of the "Mudanças" tab (see `shared/diff.ts`). */
export const DiffFileSchema = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  status: z.enum(['A', 'M', 'D', 'R']),
  binary: z.boolean(),
  hunks: z.array(z.object({ header: z.string(), lines: z.array(z.object({ kind: z.enum(['+', '-', ' ']), text: z.string() })) })),
  truncated: z.boolean(),
  added: z.number().int(),
  removed: z.number().int(),
});
export const ChangesResultSchema = z.object({
  mode: z.enum(['worktree', 'turn', 'none']),
  files: z.array(DiffFileSchema),
  truncated: z.boolean(),
  note: z.string().optional(),
});
export type ChangesResult = z.infer<typeof ChangesResultSchema>;

export const HandoffStatusSchema = z.enum(['done', 'partial', 'blocked']);

/** One of the 8 pillars of a team (0.10, G2), as `pillarStatus` returns it. */
export const PillarItemSchema = z.object({
  id: z.number().int().min(1).max(8),
  name: z.string(),
  state: z.enum(['ok', 'atenção', 'falta']),
  reason: z.string(),
  step: z.number().int().min(1).max(5),
});

/** Quota limit state of a pane's team (B3). */
/** Tokens of a team task (0.10, G6). */
export const TaskTokensSchema = z.object({
  tokens: z.number().int().nonnegative().nullable(),
  budget: z.number().int().positive().optional(),
  active: z.boolean(),
  from: z.number(),
});
export type TaskTokens = z.infer<typeof TaskTokensSchema>;

export const TeamInfoSchema = z.object({
  /** The team lead or coordinator the limit belongs to; null for panes outside a team (solo, terminals). */
  teamId: z.string().nullable(),
  limit: TeamLimitSchema.nullable(),
  hold: TeamHoldSchema.nullable(),
  /** False for Antigravity teams (the CLI reports no account quota). */
  available: z.boolean(),
  reason: z.string().optional(),
  /** Messages held for this pane. */
  queued: z.array(z.object({ text: z.string(), from: MessageFromSchema.optional(), ts: z.number() })),
  /** Correction cap in force for the team's workers and where it comes from. */
  retryCap: z.object({ value: z.number().int(), source: RuleSourceSchema }),
  /** The 8 pillars of a team lead (0.10, G2); absent for the coordinator and panes outside a team. */
  pillars: z.array(PillarItemSchema).optional(),
  /** Done criteria of the charter (0.10, G4): last receipt plus the checks marked; `ready` only when all pass. */
  done: z.object({ items: z.array(ReceiptCriterionSchema), line: z.string(), ready: z.boolean() }).optional(),
  /** Tokens of the lead's current (or last) task and its budget (0.10, G6); `tokens` null when the CLI reports none. */
  task: TaskTokensSchema.optional(),
  /** Periodic review of a team with a charter (0.10, G8). */
  review: z.object({ due: z.boolean(), tasks: z.number().int(), since: z.number(), summary: z.string().optional(), suggestions: z.array(z.string()).optional() }).optional(),
});
export type TeamInfo = z.infer<typeof TeamInfoSchema>;

/** RPCs a notice button may call; each takes `{ paneId }`. */
export const NoticeMethodSchema = z.enum(['worker.releaseRetry', 'secrets.release', 'team.releaseBudget']);
export type NoticeMethod = z.infer<typeof NoticeMethodSchema>;

/** The team charter of a pane's team (0.10, G1); null when the team has none or the pane has no team lead. */
export const TeamCharterResultSchema = z.object({ teamId: z.string().nullable(), charter: TeamCharterSchema.nullable() });
export type TeamCharterResult = z.infer<typeof TeamCharterResultSchema>;

/** The rules of a project: in force, as stored, where they live, and the detected draft (not applied). */
export const ProjectRulesResultSchema = z.object({
  effective: EffectiveRulesSchema,
  /** The stored file, when there is a usable one. */
  file: RulesFileSchema.optional(),
  storage: z.enum(['file', 'db']),
  git: z.boolean(),
  /** Why the stored file cannot be used (the defaults apply meanwhile). */
  error: z.string().optional(),
  draft: z.object({ file: RulesFileSchema, found: z.array(z.string()) }).optional(),
});
export type ProjectRulesResult = z.infer<typeof ProjectRulesResultSchema>;

/** Guard state of a worker: its correction rounds against the team's cap (more fields come with later phases). */
export const WorkerGuardSchema = z.object({
  retry: z.object({ count: z.number().int(), cap: z.number().int(), capped: z.boolean() }),
  releasedRules: z.array(z.string()),
  workerRole: z.string().optional(),
});
export type WorkerGuard = z.infer<typeof WorkerGuardSchema>;
export type ClosedSession = z.infer<typeof ClosedSessionSchema>;
export type Suggestion = z.infer<typeof SuggestionSchema>;
const Id = z.object({ id: z.string() });
const ProjectId = z.object({ projectId: z.string() });
/** `manual`: rows follow `order` (pane ids of leads and loose panes); otherwise they are grouped by status. */
export const ExplorerPrefsSchema = z.object({ manual: z.boolean(), order: z.array(z.string()).max(1000) });
export type ExplorerPrefs = z.infer<typeof ExplorerPrefsSchema>;

/** Method name → params/result schemas. Each phase adds its own methods here. */
export const Methods = {
  'daemon.hello': {
    params: z.object({ clientVersion: z.string().optional() }),
    result: z.object({
      version: z.string(),
      protocol: z.number().int(),
      pid: z.number().int(),
      startedAt: z.number(),
    }),
  },
  'daemon.shutdown': { params: Empty, result: Empty },

  'projects.list': { params: Empty, result: z.array(ProjectSchema) },
  'projects.open': { params: z.object({ path: z.string().min(1) }), result: ProjectSchema },
  'projects.close': { params: Id, result: Empty },
  'projects.recent': { params: z.object({ limit: z.number().int().min(1).max(100).optional() }), result: z.array(ProjectSchema) },
  'projects.setViewport': { params: z.object({ id: z.string(), viewport: ViewportSchema }), result: Empty },

  'panes.list': { params: ProjectId, result: z.array(PaneSchema) },
  'panes.create': { params: CreatePaneSchema, result: PaneSchema },
  'panes.update': { params: z.object({ id: z.string(), patch: PanePatchSchema }), result: PaneSchema },
  /** `worktree` (isolated agents): `force` removes uncommitted changes, `keep` leaves folder and branch; default keeps only a dirty one. */
  'panes.delete': {
    params: z.object({ id: z.string(), worktree: z.enum(['force', 'keep']).optional() }),
    result: z.object({ kept: z.object({ path: z.string(), branch: z.string() }).optional(), error: z.string().optional() }),
  },
  /** Files the agent's session (resumable, still searchable) and empties the pane; on a team lead also closes its workers. */
  'agent.clear': {
    params: z.object({ paneId: z.string() }),
    result: z.object({ pane: PaneSchema, closedWorkers: z.number().int(), keptWorktrees: z.array(z.object({ path: z.string(), branch: z.string() })) }),
  },
  /** Whether git can isolate agents of this project (git found and the project is in a repository with commits). */
  'git.available': { params: ProjectId, result: z.object({ available: z.boolean(), reason: z.string().optional() }) },
  /** State of an isolated agent's worktree, asked before closing it; null when the pane is not isolated. */
  'git.worktreeStatus': {
    params: z.object({ paneId: z.string() }),
    result: z.object({ dirty: z.boolean(), path: z.string(), branch: z.string() }).nullable(),
  },
  /**
   * What an agent changed: its worktree since the base, or the shared folder since its turn started (B2).
   * `summary` drops the hunks (tab counter).
   */
  'git.changes': { params: z.object({ paneId: z.string(), summary: z.boolean().optional() }), result: ChangesResultSchema },
  /** Undoes one listed file: restored from the base, or deleted when it is new. */
  'git.revertFile': { params: z.object({ paneId: z.string(), path: z.string().min(1).max(4096) }), result: z.object({ ok: z.literal(true) }) },
  'team.get': { params: z.object({ paneId: z.string() }), result: TeamInfoSchema },
  /** Sets (or with null removes) the quota limit of a team lead or the coordinator. */
  'team.setLimit': { params: z.object({ paneId: z.string(), limit: TeamLimitSchema.nullable() }), result: TeamInfoSchema },
  /** "Liberar": the team runs again until its quota window resets; held messages go out. */
  'team.release': { params: z.object({ paneId: z.string() }), result: TeamInfoSchema },
  /** Sets (or with null removes) the team's own rules (the correction cap) over the project's. */
  'team.setRules': { params: z.object({ paneId: z.string(), rules: TeamRulesSchema.nullable() }), result: TeamInfoSchema },
  /** Team charter (0.10, G1). */
  /** "Liberar só esta vez": the pane's last text refused for carrying a secret passes once (0.10, G7). */
  'secrets.release': { params: z.object({ paneId: z.string() }), result: z.object({ released: z.boolean() }) },
  /** Marks or unmarks a check criterion of the team's charter (0.10, G4). */
  'memory.get': { params: z.object({ projectId: z.string() }), result: ProjectMemorySchema },
  'memory.updateFact': { params: z.object({ projectId: z.string(), id: z.string(), text: z.string().min(1).max(2000) }), result: ProjectMemorySchema },
  'memory.deleteFact': { params: z.object({ projectId: z.string(), id: z.string() }), result: ProjectMemorySchema },
  'memory.exportPreview': { params: z.object({ projectId: z.string() }), result: z.object({ path: z.string(), content: z.string(), exists: z.boolean() }) },
  'memory.exportSave': { params: z.object({ projectId: z.string() }), result: z.object({ path: z.string() }) },
  'team.markReviewed': { params: z.object({ paneId: z.string(), note: z.string().max(2000).optional() }), result: TeamInfoSchema },
  'team.releaseBudget': { params: z.object({ paneId: z.string() }), result: TeamInfoSchema },
  'team.checkCriterion': { params: z.object({ paneId: z.string(), text: z.string().min(1).max(500), checked: z.boolean() }), result: TeamInfoSchema },
  /** Last handoff of a worker (0.10, G3); `status` null and `missing` false before its first turn ends. */
  'worker.getHandoff': { params: z.object({ paneId: z.string() }), result: z.object({ status: HandoffStatusSchema.nullable(), missing: z.boolean() }) },
  'team.getCharter': { params: z.object({ paneId: z.string() }), result: TeamCharterResultSchema },
  'team.setCharter': { params: z.object({ paneId: z.string(), charter: TeamCharterSchema.nullable() }), result: TeamCharterResultSchema },
  'rules.get': { params: z.object({ projectId: z.string() }), result: ProjectRulesResultSchema },
  /** Stores the project rules (`.quadro/regras.json` with git, the database without) and drops the draft. */
  'rules.save': { params: z.object({ projectId: z.string(), file: RulesFileSchema }), result: ProjectRulesResultSchema },
  'rules.discardDraft': { params: z.object({ projectId: z.string() }), result: ProjectRulesResultSchema },
  /** Correction rounds of a worker against the cap. */
  'worker.guard': { params: z.object({ paneId: z.string() }), result: WorkerGuardSchema },
  /** "Liberar mais N": zeroes the worker's correction count and lifts the cap block. */
  'worker.releaseRule': { params: z.object({ paneId: z.string(), rule: z.string().min(1).max(40) }), result: WorkerGuardSchema },
  'worker.releaseRetry': { params: z.object({ paneId: z.string() }), result: WorkerGuardSchema },
  /** Full-text search over the project's transcripts, archived coordinator conversations and notes, newest first. */
  'search.query': {
    params: z.object({ projectId: z.string(), q: z.string().max(500), limit: z.number().int().min(1).max(200).optional() }),
    result: z.object({
      hits: z.array(SearchHitSchema),
      /** History from before 0.7 is still being indexed (older matches may be missing). */
      indexing: z.boolean(),
      progress: z.object({ done: z.number().int(), total: z.number().int() }).optional(),
    }),
  },
  /** The project's event log, newest first; `before` is the id of the last event of the previous page. */
  'events.list': {
    params: z.object({
      projectId: z.string(),
      before: z.number().int().optional(),
      limit: z.number().int().min(1).max(500).optional(),
      paneId: z.string().optional(),
      teamId: z.string().optional(),
      kinds: z.array(ProjectEventKindSchema).max(20).optional(),
    }),
    result: z.array(ProjectEventSchema),
  },
  /** Reorganizes the canvas: one block per team, then loose panes (labels and grouped panes stay). */
  'panes.arrange': { params: ProjectId, result: z.object({ moved: z.number().int() }) },

  'groups.list': { params: ProjectId, result: z.array(GroupSchema) },
  'groups.create': {
    params: z.object({ projectId: z.string(), title: z.string().min(1).max(200), rect: RectSchema }),
    result: GroupSchema,
  },
  'groups.update': {
    params: z.object({ id: z.string(), title: z.string().min(1).max(200).optional(), rect: RectSchema.optional() }),
    result: GroupSchema,
  },
  'groups.delete': { params: Id, result: Empty },

  'term.open': {
    params: z.object({ paneId: z.string(), cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(500) }),
    result: z.object({ pid: z.number().int(), cols: z.number().int(), rows: z.number().int() }),
  },
  'term.attach': {
    params: z.object({ paneId: z.string() }),
    result: z.object({ snapshot: z.string(), cols: z.number().int(), rows: z.number().int(), alive: z.boolean() }),
  },
  'term.input': { params: z.object({ paneId: z.string(), data: z.string().max(64 * 1024) }), result: Empty },
  'term.resize': {
    params: z.object({ paneId: z.string(), cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(500) }),
    result: Empty,
  },
  'term.close': { params: z.object({ paneId: z.string() }), result: Empty },
  'term.restart': {
    params: z.object({ paneId: z.string(), cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(500) }),
    result: z.object({ pid: z.number().int(), cols: z.number().int(), rows: z.number().int() }),
  },
  'shells.list': {
    params: Empty,
    result: z.array(z.object({ id: z.string(), name: z.string(), path: z.string() })),
  },

  'notes.get': { params: z.object({ paneId: z.string() }), result: NoteSchema },
  'notes.save': {
    params: z.object({ paneId: z.string(), body: z.string().max(1024 * 1024) }),
    result: NoteSchema,
  },

  'agent.start': { params: z.object({ paneId: z.string() }), result: AgentStateSchema },
  'agent.send': {
    params: z
      .object({ paneId: z.string(), text: z.string().max(64 * 1024), images: z.array(ImageAttachmentSchema).max(MAX_IMAGES).optional() })
      .refine((p) => p.text.trim().length > 0 || (p.images?.length ?? 0) > 0, { message: 'text or an image is required' })
      .refine((p) => imagesBase64Size(p.images ?? []) <= MAX_TOTAL_IMAGES_BASE64, { message: 'images are too large for one message' }),
    /** `held`: the pane's team is paused by its quota limit and the message waits in its queue (B3). */
    result: z.object({ held: z.literal(true).optional(), position: z.number().int().optional() }),
  },
  'agent.interrupt': { params: z.object({ paneId: z.string() }), result: Empty },
  'agent.stop': { params: z.object({ paneId: z.string() }), result: Empty },
  'agent.approve': {
    params: z.object({ paneId: z.string(), approvalId: z.string(), decision: DecisionSchema }),
    result: Empty,
  },
  /** Swaps the CLI/model of an agent pane (e.g. the team lead) and restarts it. Links to its workers are kept. */
  'agent.switch': {
    params: z.object({
      paneId: z.string(),
      agent: AgentConfigSchema.shape.agent,
      model: z.string().max(200).optional(),
      permissionMode: AgentConfigSchema.shape.permissionMode.optional(),
    }),
    result: PaneSchema,
  },
  /** Lean or full context for an agent pane; restarts a running agent (resuming its session). BUSY while it works. */
  'agent.setContext': { params: z.object({ paneId: z.string(), context: ContextProfileSchema }), result: PaneSchema },
  /** Creates another team lead like `paneId`, with a fresh copy of its team. */
  'team.duplicate': { params: z.object({ paneId: z.string() }), result: PaneSchema },
  /** New team lead whose first message is a saved prompt. */
  'team.create': {
    params: z.object({ projectId: z.string(), promptId: z.string(), agent: AgentConfigSchema.shape.agent, model: z.string().max(200).optional() }),
    result: PaneSchema,
  },
  /** Saves the team of a lead (CLI, model, mode, title and briefing of the lead and its workers; no transcript) (C4). */
  'team.saveTemplate': { params: z.object({ leadPaneId: z.string(), name: z.string().max(200) }), result: TeamTemplateSchema },
  'team.listTemplates': { params: Empty, result: z.array(TeamTemplateSchema) },
  /** Opens a saved team in the project; `warnings` lists models that no longer exist (the CLI default is used). */
  'team.createFromTemplate': {
    params: z.object({ projectId: z.string(), templateId: z.string() }),
    result: z.object({ pane: PaneSchema, warnings: z.array(z.string()) }),
  },
  'team.renameTemplate': { params: z.object({ id: z.string(), name: z.string().max(200) }), result: TeamTemplateSchema },
  'team.deleteTemplate': { params: Id, result: Empty },
  'team.setTemplateCharter': { params: z.object({ id: z.string(), charter: TeamCharterSchema.nullable() }), result: TeamTemplateSchema },
  /** New team lead with a charter from the guided wizard (0.10, G2); `prompt` is its first message, `saveAs` also saves it as a template. */
  'team.createGuided': {
    params: z.object({
      projectId: z.string(),
      agent: AgentConfigSchema.shape.agent,
      model: z.string().max(200).optional(),
      title: z.string().min(1).max(200),
      charter: TeamCharterSchema,
      prompt: z.string().max(20_000).optional(),
      saveAs: z.string().min(1).max(200).optional(),
    }),
    result: z.object({ pane: PaneSchema, template: TeamTemplateSchema.optional() }),
  },
  /** The whole current transcript of an agent pane as Markdown, with the suggested file name (C3). */
  'agent.exportMarkdown': { params: z.object({ paneId: z.string() }), result: z.object({ markdown: z.string(), defaultName: z.string() }) },
  /** Slash commands for the composer menu: the pane's own session, else the last list seen for its CLI. */
  'agent.commands': { params: z.object({ paneId: z.string() }), result: z.object({ commands: z.array(SlashCommandSchema) }) },
  /** Folder of the last export (null before the first one). */
  'export.lastDir': { params: Empty, result: z.object({ dir: z.string().nullable() }) },
  'export.setLastDir': { params: z.object({ dir: z.string().min(1).max(4096) }), result: Empty },
  'prompts.list': { params: Empty, result: z.array(SavedPromptSchema) },
  'prompts.save': { params: SavePromptSchema, result: SavedPromptSchema },
  'prompts.delete': { params: Id, result: Empty },
  'agent.models': {
    params: z.object({ kind: z.enum(['claude', 'codex', 'agy']).default('claude') }),
    result: z.array(z.string()),
  },
  /** Sessions of agent panes closed in the project (newest first), for "resume session". */
  'agent.sessions': { params: ProjectId, result: z.array(ClosedSessionSchema) },
  /** The project's coordinator if it already exists (never creates one). */
  'coordinator.find': { params: ProjectId, result: z.object({ paneId: z.string().nullable() }) },
  /** Team explorer preferences of a project: manual ordering of its top-level rows. */
  'explorer.get': { params: ProjectId, result: ExplorerPrefsSchema },
  'explorer.set': { params: z.object({ projectId: z.string(), prefs: ExplorerPrefsSchema }), result: Empty },
  /** The project's coordinator (hidden agent pane), created on first use. Does not start a turn. */
  'coordinator.ensure': { params: ProjectId, result: z.object({ paneId: z.string() }) },
  /** Files the current coordinator conversation in its history and starts an empty one (agent stopped). */
  'coordinator.newConversation': { params: ProjectId, result: PaneSchema },
  /** Earlier coordinator conversations, newest first (`title` = first message). */
  'coordinator.history': { params: ProjectId, result: z.array(ClosedSessionSchema) },
  /** Reopens an earlier coordinator conversation; the current one goes to the history. */
  'coordinator.resume': { params: z.object({ projectId: z.string(), sessionId: z.string().min(1) }), result: PaneSchema },
  /** Current next-step suggestions of the coordinator (`suggest_next_actions`). */
  'coordinator.suggestions': { params: ProjectId, result: z.array(SuggestionSchema) },
  /** Clears the suggestions (user dismissed them or sent a message). */
  'coordinator.clearSuggestions': { params: ProjectId, result: z.object({}) },
  /** Newest `limit` items before `beforeSeq` (ascending), plus the live agent state. */
  'agent.transcript': {
    params: z.object({
      paneId: z.string(),
      beforeSeq: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(200).default(200),
    }),
    result: AgentStateSchema.extend({ items: z.array(TranscriptItemSchema) }),
  },
  /** Latest usage per CLI (quota for Claude/Codex, context for Antigravity). */
  'usage.get': { params: Empty, result: z.array(UsageEntrySchema) },
  /** Re-reads what can be read without a running agent, then returns the list. */
  'usage.refresh': { params: Empty, result: z.array(UsageEntrySchema) },
  /** Where each CLI was found, its version, and the custom path if any. */
  'clis.status': { params: Empty, result: z.array(CliStatusSchema) },
  /** Saves a custom executable path for a CLI ('' = automatic). */
  'clis.setPath': { params: z.object({ kind: z.enum(['claude', 'codex', 'agy']), path: z.string().max(1024) }), result: z.array(CliStatusSchema) },

  // ---- connectors (0.11, K8): only the UI edits the catalog --------------------
  /** Every connector (never a secret value); `inProject` when `projectId` is given. */
  'connectors.list': { params: z.object({ projectId: z.string().optional() }), result: z.array(ConnectorViewSchema) },
  'connectors.get': { params: z.object({ id: z.string() }), result: ConnectorViewSchema },
  /** Creates (no `id`) or replaces a connector; encrypts new secrets; stops its servers if how it runs changed. */
  'connectors.save': { params: z.object({ id: z.string().optional(), input: ConnectorInputSchema }), result: ConnectorViewSchema },
  'connectors.delete': { params: z.object({ id: z.string() }), result: z.object({ ok: z.literal(true) }) },
  /** The user's choice for one tool (always explicit). */
  'connectors.setPolicy': { params: z.object({ id: z.string(), tool: z.string().min(1), policy: ToolPolicyValueSchema }), result: ConnectorViewSchema },
  /** Enables or disables a connector in a project. */
  'connectors.setProject': { params: z.object({ projectId: z.string(), id: z.string(), on: z.boolean() }), result: z.object({ ok: z.literal(true) }) },
  /** Starts the server apart from any project, lists its tools and stops it. */
  'connectors.test': { params: z.object({ id: z.string(), projectId: z.string().optional() }), result: ConnectorTestResultSchema },
  /** Stops every running server of the connector now. */
  'connectors.stop': { params: z.object({ id: z.string() }), result: z.object({ ok: z.literal(true) }) },
  /** A pasted `mcpServers` JSON as connector inputs (nothing is saved). */
  'connectors.parseJson': { params: z.object({ text: z.string().max(256 * 1024) }), result: ParsedServersSchema },
  /** Whether the command (`npx`, `uvx`, `docker`, a path...) exists on this machine. */
  'connectors.checkRuntime': { params: z.object({ command: z.string().min(1).max(1024) }), result: RuntimeCheckSchema },
  /** Search the official MCP Registry (network GET, only when the user searches). Failure comes back in `error`. */
  'connectors.search': { params: z.object({ query: z.string().trim().min(2).max(80), cursor: z.string().max(512).optional() }), result: RegistrySearchResultSchema },
  /** Registry connectors whose pinned version is behind the registry's latest (asked when the screen opens). */
  'connectors.checkUpdates': { params: z.object({}), result: z.array(ConnectorUpdateSchema) },
  /** Pins a new version in the command (secrets and tool rules kept; running servers stop). */
  'connectors.applyUpdate': { params: z.object({ id: z.string(), version: z.string().regex(VERSION_RE) }), result: ConnectorViewSchema },
  /** Servers configured in Claude Code (`~/.claude.json`) and Codex (`config.toml`), read without changing them (K9). */
  'connectors.importScan': { params: z.object({ projectId: z.string().optional() }), result: ImportScanResultSchema },
  /** Imports the scanned servers named by `keys` (re-read on the daemon; secrets go straight to the vault). */
  'connectors.importApply': { params: z.object({ projectId: z.string().optional(), keys: z.array(z.string().min(1).max(200)).min(1).max(100) }), result: ImportApplyResultSchema },
} as const satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

export type MethodName = keyof typeof Methods;
export type MethodParams<M extends MethodName> = z.infer<(typeof Methods)[M]['params']>;
export type MethodResult<M extends MethodName> = z.infer<(typeof Methods)[M]['result']>;

// ---- Topics -----------------------------------------------------------------

/** Topic name → payload schema. */
export const Topics = {
  'pane.created': PaneSchema,
  'pane.updated': PaneSchema,
  'pane.deleted': z.object({ id: z.string(), projectId: z.string() }),
  'group.created': GroupSchema,
  'group.updated': GroupSchema,
  'group.deleted': z.object({ id: z.string(), projectId: z.string() }),
  'project.updated': ProjectSchema,
  'term.output': z.object({ paneId: z.string(), data: z.string() }),
  'term.exit': z.object({ paneId: z.string(), code: z.number().int() }),
  /** `seq` = the transcript row the event was stored as (absent for events that are not stored). */
  'agent.event': z.object({ paneId: z.string(), event: AgentEventSchema, seq: z.number().int().optional() }),
  'usage.update': UsageEntrySchema,
  /** A master used one of its tools on a pane it owns (drives the animated link on the canvas). */
  'link.activity': z.object({ projectId: z.string(), from: z.string(), to: z.string(), action: z.string() }),
  /** A message for the user (master `notify_user`, or the daemon itself). The UI shows a toast. */
  notify: z.object({
    projectId: z.string(),
    paneId: z.string().optional(),
    message: z.string(),
    /** A button the in-app notice shows (the Windows toast ignores it). */
    action: z.object({ label: z.string(), method: NoticeMethodSchema, paneId: z.string() }).optional(),
  }),
  /** The coordinator asked to show panes: activate the project, select and frame them. */
  'pane.focus': z.object({ projectId: z.string(), paneIds: z.array(z.string()) }),
  /** The coordinator's next-step suggestions changed (empty list = none). */
  'coordinator.suggestions': z.object({ projectId: z.string(), suggestions: z.array(SuggestionSchema) }),
  /** A team's quota hold, limit or held messages changed (B3): its panes reload `team.get`. */
  'team.hold': z.object({ projectId: z.string(), teamId: z.string(), held: z.boolean() }),
  /** A team's charter changed: its panes reload `team.getCharter` and `team.get`. */
  'team.charter': z.object({ projectId: z.string(), teamId: z.string() }),
  /** The done criteria of a team changed (receipt or a check marked) (0.10, G4). */
  'team.done': z.object({ projectId: z.string(), teamId: z.string() }),
  'team.tokens': z.object({ projectId: z.string(), teamId: z.string() }),
  'memory.changed': z.object({ projectId: z.string() }),
  'team.review': z.object({ projectId: z.string(), teamId: z.string() }),
  /** A worker's turn ended: its handoff status, or `missing` (0.10, G3). */
  'worker.handoff': z.object({ projectId: z.string(), paneId: z.string(), status: HandoffStatusSchema.nullable(), missing: z.boolean() }),
  /** A worker's guard state (correction cap, later released rules) changed: its pane reloads `worker.guard`. */
  'worker.guard': z.object({ projectId: z.string(), paneId: z.string() }),
  /** The rules of a project (file, database, draft or a team adjustment) changed. */
  'rules.changed': z.object({ projectId: z.string() }),
  /** The saved team templates changed (explorer and palette reload them). */
  'team.templates': z.array(TeamTemplateSchema),
  /** An agent's turn ended: its "Mudanças" tab reloads if open. */
  'git.changed': z.object({ paneId: z.string() }),
  /** An agent CLI reported its slash commands: composers of that CLI reload `agent.commands`. */
  'agent.commands': z.object({ paneId: z.string(), agent: AgentIdSchema }),
  /** A new entry of the project's event log (the timeline inserts it live). */
  'events.appended': z.object({ projectId: z.string(), event: ProjectEventSchema }),
  /** Live state of the connector servers (0.11): the settings screen redraws its badges. */
  'connectors.state': z.array(ConnectorRuntimeSchema),
  /** The catalog changed (saved, deleted, a policy, a project switch or a new tools list): the screen reloads. */
  'connectors.changed': z.object({ id: z.string().optional() }),
} as const satisfies Record<string, z.ZodType>;

export type TopicName = keyof typeof Topics;
export type TopicData<T extends TopicName> = z.infer<(typeof Topics)[T]>;

export function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(Methods, name);
}
