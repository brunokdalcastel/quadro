import { describe, expect, it } from 'vitest';
import { ConnectorInputSchema, type ConnectorListItem } from '../../../shared/connectors.js';
import { commandPreview, emptyForm, formFromConnector, formFromInput, inputFromForm, runtimeHint, type ConnectorForm } from './connectorForm.js';

const stored = (over: Partial<ConnectorListItem> = {}): ConnectorListItem => ({
  id: 'con_1',
  name: 'github',
  description: 'GitHub',
  source: 'manual',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-github'],
  env: { LOG_LEVEL: 'info' },
  secretNames: ['GITHUB_TOKEN'],
  cwd: 'project',
  sharing: 'project',
  enabled: true,
  idleMinutes: 5,
  callTimeoutSec: 120,
  toolPolicies: {},
  createdAt: 1,
  updatedAt: 1,
  secretsSet: ['GITHUB_TOKEN'],
  state: 'stopped',
  panes: 0,
  ...over,
});

const form = (over: Partial<ConnectorForm>): ConnectorForm => ({ ...emptyForm(), name: 'x', command: 'npx', ...over });

describe('connectorForm', () => {
  it('round-trips a stored connector, keeping a set secret without sending its value', () => {
    const f = formFromConnector(stored());
    expect(f.args).toBe('-y\n@modelcontextprotocol/server-github');
    expect(f.env).toEqual([
      { name: 'LOG_LEVEL', value: 'info', secret: false, isSet: false },
      { name: 'GITHUB_TOKEN', value: '', secret: true, isSet: true },
    ]);
    const r = inputFromForm(f);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.env).toEqual({ LOG_LEVEL: 'info' });
    expect(r.input.secretNames).toEqual(['GITHUB_TOKEN']);
    expect(r.input.secrets).toBeUndefined();
  });

  it('sends a new secret value, and null for a removed or unmarked secret', () => {
    const f = formFromConnector(stored());
    const changed = inputFromForm({ ...f, env: f.env.map((e) => (e.secret ? { ...e, value: 'ghp_new' } : e)) });
    expect(changed.ok && changed.input.secrets).toEqual({ GITHUB_TOKEN: 'ghp_new' });
    const removed = inputFromForm({ ...f, env: f.env.filter((e) => !e.secret) });
    expect(removed.ok && removed.input.secrets).toEqual({ GITHUB_TOKEN: null });
    const unmarked = inputFromForm({ ...f, env: f.env.map((e) => (e.secret ? { ...e, secret: false, value: 'plain' } : e)) });
    expect(unmarked.ok && unmarked.input).toMatchObject({ env: { LOG_LEVEL: 'info', GITHUB_TOKEN: 'plain' }, secretNames: [], secrets: { GITHUB_TOKEN: null } });
  });

  it('asks for a new secret without a value, duplicate and invalid variables', () => {
    expect(inputFromForm(form({ env: [{ name: 'API_KEY', value: '', secret: true, isSet: false }] }))).toEqual({ ok: false, error: 'Defina o valor do segredo "API_KEY"' });
    expect(inputFromForm(form({ env: [{ name: 'A', value: '1', secret: false, isSet: false }, { name: 'A', value: '2', secret: false, isSet: false }] })).ok).toBe(false);
    expect(inputFromForm(form({ env: [{ name: '1A', value: '1', secret: false, isSet: false }] })).ok).toBe(false);
    // an empty row is ignored
    expect(inputFromForm(form({ env: [{ name: '', value: '', secret: false, isSet: false }] })).ok).toBe(true);
  });

  it('explains invalid fields in Portuguese', () => {
    expect(inputFromForm(form({ name: 'Bad Name' }))).toMatchObject({ ok: false, error: expect.stringContaining('Nome') });
    expect(inputFromForm(form({ command: ' ' }))).toMatchObject({ ok: false, error: 'Informe o comando' });
    expect(inputFromForm(form({ idleMinutes: '0' }))).toMatchObject({ ok: false, error: expect.stringContaining('Desligar após') });
    expect(inputFromForm(form({ callTimeoutSec: 'abc' }))).toMatchObject({ ok: false, error: expect.stringContaining('chamada') });
    expect(inputFromForm(form({ cwd: 'fixed', fixedCwd: '' }))).toMatchObject({ ok: false, error: 'Informe a pasta fixa' });
  });

  it('builds a form from a pasted server with its secret filled in', () => {
    const i = ConnectorInputSchema.parse({ name: 'gh', command: 'npx', args: ['-y', 'pkg'], secretNames: ['TOKEN'], secrets: { TOKEN: 'abc' } });
    const f = formFromInput(i);
    expect(f.env).toEqual([{ name: 'TOKEN', value: 'abc', secret: true, isSet: false }]);
    const r = inputFromForm(f);
    expect(r.ok && r.input.secrets).toEqual({ TOKEN: 'abc' });
  });

  it('previews the exact command with quotes', () => {
    expect(commandPreview({ command: 'npx', args: '-y\n@scope/pkg@1.0.0\n\n' })).toBe('npx -y @scope/pkg@1.0.0');
    expect(commandPreview({ command: 'C:\\Program Files\\x.exe', args: 'a b\n--flag="v"' })).toBe('"C:\\Program Files\\x.exe" "a b" "--flag=\\"v\\""');
  });

  it('names the program behind common runtimes', () => {
    expect(runtimeHint('npx')).toMatch(/Node/);
    expect(runtimeHint('uvx.exe')).toMatch(/uv/);
    expect(runtimeHint('docker')).toMatch(/Docker/);
    expect(runtimeHint('C:\\x\\server.exe')).toBeUndefined();
  });
});
