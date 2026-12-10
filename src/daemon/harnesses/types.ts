import type { AgentEvent, AgentRole, AgentStatus } from '../../shared/types.js';
import type { ImageAttachment } from '../../shared/images.js';

export type { AgentEvent, AgentStatus };
/** Harness-level agent id. The pane config calls the third one `antigravity`; see `harnessKindOf`. */
export type AgentKind = 'claude' | 'codex' | 'agy';

export interface StartOptions {
  paneId: string;
  cwd: string;
  model?: string;
  resumeSessionId?: string;
  role: AgentRole;
  permissionMode: 'auto' | 'ask' | 'acceptEdits' | 'bypass';
  systemPrompt?: string;
  /** Reviewer/investigator workers: the agent must not be able to edit files. */
  readOnly?: boolean;
  /** Implementer workers: groups of project-relative globs the agent may not edit (already without the released ones). */
  protectedPaths?: { name: string; paths: string[] }[];
  /** Lean context: start without the user's skills and MCP servers (the `quadro` server stays). */
  lean?: boolean;
  /** MCP server to expose as `quadro`. `env` is merged into the agent process env (holds the pane token). */
  mcp: { command: string; args: string[]; env: Record<string, string> };
  /**
   * For harnesses whose agent asks for approvals over its own protocol (Codex): registers the request in
   * the AgentManager (event + transcript + UI) and resolves with the user's decision. Claude does not use it.
   */
  requestApproval?: (info: { title: string; detail: string }) => Promise<'allow' | 'deny'>;
}

export interface Harness {
  readonly kind: AgentKind;
  start(opts: StartOptions, emit: (e: AgentEvent) => void): Promise<void>;
  /** Starts a turn. */
  send(text: string, images?: ImageAttachment[]): Promise<void>;
  interrupt(): Promise<void>;
  resolveApproval(approvalId: string, decision: 'allow' | 'deny'): void;
  listModels(): Promise<string[]>;
  /** Kills the process tree. */
  stop(): Promise<void>;
}

export function harnessKindOf(agent: 'claude' | 'codex' | 'antigravity'): AgentKind {
  return agent === 'antigravity' ? 'agy' : agent;
}

export function normalizePermissionMode(mode: string): StartOptions['permissionMode'] {
  return mode === 'auto' || mode === 'acceptEdits' || mode === 'bypass' ? mode : 'ask';
}
