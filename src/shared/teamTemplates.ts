import { z } from 'zod';
import { TeamRulesSchema } from './rules.js';
import { TeamCharterSchema } from './teamCharter.js';
import { ConnectorNameSchema } from './connectors.js';
import { AgentIdSchema, ContextProfileSchema, WorkerRoleSchema } from './types.js';

/** Most templates the user can keep (C4). */
export const TEAM_TEMPLATES_MAX = 50;
export const TEMPLATE_WORKERS_MAX = 30;

const Briefing = z.string().min(1).max(64 * 1024);

/** A saved team: the lead and its workers with CLI, model, title and first instructions. Never a transcript. */
export const TeamTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(100),
  createdAt: z.number(),
  lead: z.object({
    agent: AgentIdSchema,
    model: z.string().min(1).max(200).optional(),
    permissionMode: z.string().min(1),
    title: z.string().min(1).max(200),
    briefing: Briefing.optional(),
    context: ContextProfileSchema.optional(),
  }),
  /** The team's own rules (correction cap). */
  rules: TeamRulesSchema.optional(),
  /** The team's charter (0.10, G1). */
  charter: TeamCharterSchema.optional(),
  workers: z
    .array(
      z.object({
        agent: AgentIdSchema,
        model: z.string().min(1).max(200).optional(),
        permissionMode: z.string().min(1).optional(),
        title: z.string().min(1).max(200),
        briefing: Briefing.optional(),
        workerRole: WorkerRoleSchema.optional(),
        context: ContextProfileSchema.optional(),
        roleId: z.string().min(1).max(40).optional(),
        /** Connector subset of the worker (0.11, K5). */
        connectors: z.array(ConnectorNameSchema).max(20).optional(),
      }),
    )
    .max(TEMPLATE_WORKERS_MAX),
});
export type TeamTemplate = z.infer<typeof TeamTemplateSchema>;

export const TemplateNameSchema = z.string().trim().min(1).max(100);
