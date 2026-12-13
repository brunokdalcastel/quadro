import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { isCoordinatorToolName, isToolName, LONG_TOOLS } from '../../shared/mcpSchemas.js';
import type { AgentManager } from '../agents/agentManager.js';
import type { Logger } from '../log.js';
import type { CoordinatorTools } from '../orchestration/coordinatorTools.js';
import { OrchestratorError, type Orchestrator } from '../orchestration/orchestrator.js';
import { sendJson, type ControlCaller } from '../server/http.js';

const MAX_BODY = 256 * 1024;
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;
const KEEPALIVE_MS = 20_000;

const STATUS_BY_CODE = { BAD_REQUEST: 400, NOT_FOUND: 404, FORBIDDEN: 403, BUSY: 409, QUOTA_HOLD: 409, RETRY_CAP: 409, SECRET_IN_PROMPT: 422, PARALLEL_CAP: 409 } as const;

/** Sliding window: at most `limit` calls per `windowMs` for each key. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit = RATE_LIMIT,
    private readonly windowMs = RATE_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  allow(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((h) => t - h < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    return true;
  }
}

/**
 * Sends the 200 headers right away and a space every few seconds, so a long wait never trips the
 * client's header/body inactivity timeouts. JSON allows leading whitespace, so the body still parses.
 */
function startKeepAlive(res: ServerResponse): () => void {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.flushHeaders();
  const timer = setInterval(() => {
    if (!res.destroyed) res.write(' ');
  }, KEEPALIVE_MS);
  timer.unref();
  return () => clearInterval(timer);
}

const PermissionBodySchema = z.object({
  tool_name: z.string().min(1).max(200),
  input: z.unknown(),
  tool_use_id: z.string().max(200).optional(),
});

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = c as Buffer;
    size += b.length;
    if (size > MAX_BODY) throw new BodyError(413, 'body too large');
    chunks.push(b);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BodyError(400, 'invalid JSON');
  }
}

class BodyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** /control/* handlers. The caller is already authenticated by its pane token. */
export function createControlHandler(deps: { agents: AgentManager; log: Logger; orchestrator?: Orchestrator; coordinatorTools?: CoordinatorTools; limiter?: RateLimiter }) {
  const limiter = deps.limiter ?? new RateLimiter();
  return async (req: IncomingMessage, res: ServerResponse, url: URL, caller: ControlCaller): Promise<void> => {
    if (req.method === 'GET' && url.pathname === '/control/whoami') {
      sendJson(res, 200, { role: caller.role, paneId: caller.paneId });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/control/permission') {
      let body: z.infer<typeof PermissionBodySchema>;
      try {
        const parsed = PermissionBodySchema.safeParse(await readJson(req));
        if (!parsed.success) return sendJson(res, 400, { error: 'invalid body' });
        body = parsed.data;
      } catch (e) {
        if (e instanceof BodyError) return sendJson(res, e.status, { error: e.message });
        throw e;
      }
      let approvalId: string | undefined;
      let finished = false;
      const stopKeepAlive = startKeepAlive(res);
      // Long-poll: if the MCP process dies while waiting, deny so nothing stays pending forever.
      res.once('close', () => {
        if (!finished && approvalId) deps.agents.cancelApproval(approvalId);
      });
      const result = await deps.agents.requestPermission(
        caller.paneId,
        { tool_name: body.tool_name, input: body.input },
        (id) => (approvalId = id),
      );
      finished = true;
      stopKeepAlive();
      if (!res.destroyed) res.end(JSON.stringify(result));
      return;
    }

    const tool = /^\/control\/tool\/([a-z_]+)$/.exec(url.pathname);
    if (req.method === 'POST' && tool) {
      const name = tool[1] as string;
      // Each role has its own tool set; a name of the other set is simply unknown to it.
      const handler =
        caller.role === 'coordinator'
          ? deps.coordinatorTools && isCoordinatorToolName(name) ? deps.coordinatorTools : undefined
          : deps.orchestrator && isToolName(name) ? deps.orchestrator : undefined;
      if (!handler) {
        const known = isToolName(name) || isCoordinatorToolName(name);
        if (!known) return sendJson(res, 404, { error: 'unknown tool' });
        return sendJson(res, 403, { error: caller.role === 'coordinator' ? 'team lead tools are not available to the coordinator' : 'orchestration tools are only available to master agents' });
      }
      if (caller.role !== 'master' && caller.role !== 'coordinator') return sendJson(res, 403, { error: 'orchestration tools are only available to master agents' });
      if (!limiter.allow(caller.paneId)) return sendJson(res, 429, { error: 'rate limit exceeded (60 tool calls per minute)' });
      let args: unknown;
      try {
        args = await readJson(req);
      } catch (e) {
        if (e instanceof BodyError) return sendJson(res, e.status, { error: e.message });
        throw e;
      }
      // Validation and ownership errors answer with a plain HTTP status; a long wait only starts streaming after that.
      const long = caller.role === 'master' && LONG_TOOLS.has(name);
      const stopKeepAlive = long ? startKeepAlive(res) : undefined;
      try {
        const result = await handler.call(name, caller, args);
        stopKeepAlive?.();
        if (res.destroyed) return;
        if (long) res.end(JSON.stringify({ ok: true, result }));
        else sendJson(res, 200, { ok: true, result });
      } catch (e) {
        stopKeepAlive?.();
        if (res.destroyed) return;
        const known = e instanceof OrchestratorError;
        if (!known) deps.log.error('tool failed', { name, err: e instanceof Error ? e.message : String(e) });
        const message = known ? e.message : 'internal error';
        if (long) res.end(JSON.stringify({ ok: false, error: message, ...(known && { code: e.code }) }));
        else sendJson(res, known ? STATUS_BY_CODE[e.code] : 500, { ok: false, error: message, ...(known && { code: e.code }) });
      }
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  };
}
