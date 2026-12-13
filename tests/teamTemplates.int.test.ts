// Fase 8 (0.7): the real daemon (out/) saves a team as a template, opens it in another project and exports a pane to Markdown.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

const root = resolve(import.meta.dirname, '..');
const entry = join(root, 'out', 'daemon', 'index.mjs');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-tpl-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-tpl-a-'));
const otherDir = mkdtempSync(join(tmpdir(), 'quadro-tpl-b-'));

let daemon: ChildProcess;
let ws: WebSocket;
let nextId = 0;
const waiting = new Map<number, (f: { ok: boolean; result?: unknown; error?: { message: string } }) => void>();
const topics: { topic: string; data: unknown }[] = [];

function call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
  const id = ++nextId;
  return new Promise((res, rej) => {
    waiting.set(id, (f) => (f.ok ? res(f.result as T) : rej(new Error(`${method}: ${f.error?.message}`))));
    ws.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 20_000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  daemon = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry], {
    env: { ...process.env, QUADRO_DATA_DIR: dataDir, QUADRO_TEST_AGENT_SCRIPTS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const port = await new Promise<number>((res, rej) => {
    let out = '';
    const timer = setTimeout(() => rej(new Error(`daemon did not start: ${out}`)), 15_000);
    daemon.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /ready on 127\.0\.0\.1:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        res(Number(m[1]));
      }
    });
    daemon.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    daemon.once('exit', (c) => rej(new Error(`daemon exited early (${c}): ${out}`)));
  });
  const token = readFileSync(join(dataDir, 'token'), 'utf8').trim();
  ws = await new Promise<WebSocket>((res, rej) => {
    const w = new WebSocket(`ws://127.0.0.1:${port}/ui`, { headers: { authorization: `Bearer ${token}` } });
    w.once('open', () => res(w));
    w.once('error', rej);
  });
  ws.on('message', (d) => {
    const f = JSON.parse(d.toString()) as { t: string; id: number; topic: string; data: unknown };
    if (f.t === 'res') waiting.get(f.id)?.(f as never);
    else if (f.t === 'evt') topics.push({ topic: f.topic, data: f.data });
  });
}, 60_000);

afterAll(async () => {
  ws?.close();
  if (daemon.exitCode === null) {
    daemon.kill();
    await new Promise((r) => daemon.once('exit', r));
  }
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  rmSync(otherDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

type AgentPane = { id: string; number: number; title: string; projectId: string; ownerPaneId?: string; config: { agent: string; role: string; permissionMode: string; model?: string; briefing?: string; workerRole?: string } };
type Item = { kind: string; text: string };

const turnEnded = (paneId: string): boolean =>
  topics.some((t) => {
    const d = t.data as { paneId?: string; event?: { type?: string } };
    return t.topic === 'agent.event' && d.paneId === paneId && d.event?.type === 'turn.end';
  });

describe('team templates and Markdown export (daemon)', () => {
  it('a team saved in one project is recreated in another without its transcript', async () => {
    const fake = join(root, 'tests', 'fakes', 'fake-claude.mjs');
    await call('clis.setPath', { kind: 'claude', path: fake });
    const a = await call<{ id: string }>('projects.open', { path: projectDir });
    const rect = { x: 0, y: 0, w: 400, h: 300 };
    const lead = await call<AgentPane>('panes.create', {
      projectId: a.id,
      kind: 'agent',
      title: 'Líder OS',
      rect,
      config: { agent: 'claude', role: 'master', permissionMode: 'acceptEdits' },
    });
    await call('agent.start', { paneId: lead.id });
    await call('agent.send', { paneId: lead.id, text: 'Organize as OS' });
    await waitFor(() => turnEnded(lead.id), 20_000, 'lead turn.end');
    await call('panes.create', {
      projectId: a.id,
      kind: 'agent',
      title: 'Revisor',
      rect,
      ownerPaneId: lead.id,
      config: { agent: 'claude', role: 'worker', permissionMode: 'auto', briefing: 'Revise as OS abertas' },
    });

    const tpl = await call<{ id: string; name: string; lead: unknown; workers: unknown[] }>('team.saveTemplate', { leadPaneId: lead.id, name: 'Time de OS' });
    expect(tpl.lead).toEqual({ agent: 'claude', permissionMode: 'acceptEdits', title: 'Líder OS', briefing: 'Organize as OS' });
    expect(tpl.workers).toEqual([{ agent: 'claude', permissionMode: 'auto', title: 'Revisor', briefing: 'Revise as OS abertas' }]);
    await waitFor(() => topics.some((t) => t.topic === 'team.templates' && (t.data as unknown[]).length === 1), 5000, 'team.templates');
    expect(await call<unknown[]>('team.listTemplates')).toHaveLength(1);

    const b = await call<{ id: string }>('projects.open', { path: otherDir });
    const { pane, warnings } = await call<{ pane: AgentPane; warnings: string[] }>('team.createFromTemplate', { projectId: b.id, templateId: tpl.id });
    expect(warnings).toEqual([]);
    expect(pane).toMatchObject({ projectId: b.id, title: 'Líder OS', config: { agent: 'claude', role: 'master', permissionMode: 'acceptEdits' } });
    const inB = await call<AgentPane[]>('panes.list', { projectId: b.id });
    const worker = inB.find((p) => p.ownerPaneId === pane.id);
    expect(worker).toMatchObject({ title: 'Revisor', config: { agent: 'claude', role: 'worker', permissionMode: 'auto', briefing: 'Revise as OS abertas' } });

    await waitFor(() => turnEnded(pane.id), 20_000, 'new lead turn.end');
    const t = await call<{ items: Item[] }>('agent.transcript', { paneId: pane.id });
    const users = t.items.filter((i) => i.kind === 'user');
    // Only the replayed briefing (plus the note naming its workers); nothing from the original team.
    expect(users).toHaveLength(1);
    expect(users[0]?.text.startsWith('Organize as OS\n\n(Quadro) This team was created from a saved template')).toBe(true);
    expect(users[0]?.text).toContain(`pane ${worker?.number} — Revisor`);

    await call('team.renameTemplate', { id: tpl.id, name: 'OS' });
    await expect(call('team.saveTemplate', { leadPaneId: lead.id, name: 'os' })).rejects.toThrow(/já existe/);
    await call('team.deleteTemplate', { id: tpl.id });
    expect(await call<unknown[]>('team.listTemplates')).toEqual([]);
  });

  it('exports the whole transcript as Markdown and remembers the folder', async () => {
    const a = await call<{ id: string }>('projects.open', { path: projectDir });
    const lead = (await call<AgentPane[]>('panes.list', { projectId: a.id })).find((p) => p.title === 'Líder OS');
    const r = await call<{ markdown: string; defaultName: string }>('agent.exportMarkdown', { paneId: lead?.id });
    expect(r.defaultName).toMatch(/^quadro-tpl-a-.+-painel-\d+-\d{4}-\d{2}-\d{2}\.md$/);
    expect(r.markdown).toMatch(/^---\npane: "Líder OS"\n/);
    // the model the CLI reported for the session, even when the pane uses the CLI's default
    expect(r.markdown).toMatch(/\nmodel: "[^"]+"\n/);
    expect(r.markdown).toContain('## Usuário\n\nOrganize as OS');
    expect(r.markdown).toContain('## Claude Code\n\nOi, tudo bem?');
    expect(await call('export.lastDir')).toEqual({ dir: null });
    await call('export.setLastDir', { dir: otherDir });
    expect(await call('export.lastDir')).toEqual({ dir: otherDir });
  });

  it('a template keeps the worker role and recreates it', async () => {
    await call('clis.setPath', { kind: 'claude', path: join(root, 'tests', 'fakes', 'fake-claude.mjs') });
    const a = await call<{ id: string }>('projects.open', { path: projectDir });
    const rect = { x: 0, y: 600, w: 400, h: 300 };
    const lead = await call<AgentPane>('panes.create', { projectId: a.id, kind: 'agent', title: 'Líder papéis', rect, config: { agent: 'claude', role: 'master', permissionMode: 'auto' } });
    await call('panes.create', { projectId: a.id, kind: 'agent', title: 'Só revisa', rect, ownerPaneId: lead.id, config: { agent: 'claude', role: 'worker', permissionMode: 'auto', workerRole: 'reviewer' } });
    const tpl = await call<{ id: string; workers: { workerRole?: string }[] }>('team.saveTemplate', { leadPaneId: lead.id, name: 'Time com revisor' });
    expect(tpl.workers[0]?.workerRole).toBe('reviewer');
    const b = await call<{ id: string }>('projects.open', { path: otherDir });
    const { pane } = await call<{ pane: AgentPane }>('team.createFromTemplate', { projectId: b.id, templateId: tpl.id });
    const inB = await call<AgentPane[]>('panes.list', { projectId: b.id });
    expect(inB.find((p) => p.ownerPaneId === pane.id)?.config.workerRole).toBe('reviewer');
  }, 60_000);

  it('a guided team starts with its charter, shows the pillars and can be saved as a template (0.10)', async () => {
    await call('clis.setPath', { kind: 'claude', path: join(root, 'tests', 'fakes', 'fake-claude.mjs') });
    const a = await call<{ id: string }>('projects.open', { path: projectDir });
    const charter = {
      version: 1,
      goal: 'Corrigir o login',
      deliverable: 'PR em rascunho',
      done: [{ kind: 'command', command: 'npm test' }],
      topology: 'review',
      roles: [
        { id: 'implementador', title: 'Implementador', workerRole: 'implementer', output: 'Arquivos alterados' },
        { id: 'revisor', title: 'Revisor', workerRole: 'reviewer', agent: 'codex', output: 'Problemas ou aprovado' },
      ],
      limits: { tokenBudget: 200000 },
    };
    const { pane, template } = await call<{ pane: AgentPane; template?: { id: string; charter?: { goal: string } } }>('team.createGuided', {
      projectId: a.id,
      agent: 'claude',
      title: 'Líder guiado',
      charter,
      prompt: 'Comece pelo login',
      saveAs: 'Time guiado',
    });
    expect(pane.config.role).toBe('master');
    expect(template?.charter?.goal).toBe('Corrigir o login');
    await waitFor(() => turnEnded(pane.id), 20_000, 'guided lead turn.end');
    const t = await call<{ items: Item[] }>('agent.transcript', { paneId: pane.id });
    // The transcript keeps what the user wrote; the charter goes to the CLI only.
    expect(t.items.find((i) => i.kind === 'user')?.text).toBe('Comece pelo login');
    const info = await call<{ pillars?: { state: string }[] }>('team.get', { paneId: pane.id });
    expect(info.pillars).toHaveLength(8);
    expect(info.pillars?.filter((p) => p.state === 'ok')).toHaveLength(8);
    await expect(
      call('team.createGuided', { projectId: a.id, agent: 'claude', title: 'x', charter: { version: 1, goal: 'usar a chave AKIAABCDEFGHIJKLMNOP' } }),
    ).rejects.toThrow(/chave/i);
  }, 60_000);
});
