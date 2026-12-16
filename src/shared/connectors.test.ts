import { describe, expect, it } from 'vitest';
import {
  ConnectorInputSchema,
  ConnectorNameSchema,
  ConnectorSchema,
  defaultPolicy,
  summarizeTools,
  TOOL_SUMMARY_LINE_MAX,
} from './connectors.js';

describe('ConnectorNameSchema', () => {
  it.each(['github', 'a', 'my-server_2', '0abc', 'x'.repeat(40)])('accepts %s', (n) => {
    expect(ConnectorNameSchema.safeParse(n).success).toBe(true);
  });
  it.each(['', 'GitHub', '-x', '_x', 'a b', 'a.b', 'x'.repeat(41), 'ação'])('refuses %j', (n) => {
    expect(ConnectorNameSchema.safeParse(n).success).toBe(false);
  });
});

describe('ConnectorInputSchema', () => {
  it('fills the defaults', () => {
    const c = ConnectorInputSchema.parse({ name: 'fs', command: 'npx' });
    expect(c).toMatchObject({
      description: '',
      source: 'manual',
      args: [],
      env: {},
      secretNames: [],
      cwd: 'project',
      sharing: 'project',
      enabled: true,
      idleMinutes: 5,
      callTimeoutSec: 120,
    });
  });

  it('requires a fixed folder when cwd is fixed', () => {
    expect(ConnectorInputSchema.safeParse({ name: 'fs', command: 'npx', cwd: 'fixed' }).success).toBe(false);
    expect(ConnectorInputSchema.safeParse({ name: 'fs', command: 'npx', cwd: 'fixed', fixedCwd: 'C:/x' }).success).toBe(true);
  });

  it('refuses a secret that is also a plain variable, duplicate secrets and bad env names', () => {
    expect(ConnectorInputSchema.safeParse({ name: 'g', command: 'npx', env: { TOKEN: 'x' }, secretNames: ['TOKEN'] }).success).toBe(false);
    expect(ConnectorInputSchema.safeParse({ name: 'g', command: 'npx', secretNames: ['A', 'A'] }).success).toBe(false);
    expect(ConnectorInputSchema.safeParse({ name: 'g', command: 'npx', env: { 'BAD-NAME': 'x' } }).success).toBe(false);
  });

  it('limits idle minutes, timeout, description and requires a command', () => {
    const base = { name: 'g', command: 'npx' };
    expect(ConnectorInputSchema.safeParse({ ...base, idleMinutes: 0 }).success).toBe(false);
    expect(ConnectorInputSchema.safeParse({ ...base, idleMinutes: 61 }).success).toBe(false);
    expect(ConnectorInputSchema.safeParse({ ...base, callTimeoutSec: 5 }).success).toBe(false);
    expect(ConnectorInputSchema.safeParse({ ...base, description: 'x'.repeat(201) }).success).toBe(false);
    expect(ConnectorInputSchema.safeParse({ name: 'g', command: '  ' }).success).toBe(false);
  });

  it('takes secret changes: a value sets, null deletes', () => {
    const c = ConnectorInputSchema.parse({ name: 'g', command: 'npx', secretNames: ['A', 'B'], secrets: { A: 'v', B: null } });
    expect(c.secrets).toEqual({ A: 'v', B: null });
    expect(ConnectorInputSchema.safeParse({ name: 'g', command: 'npx', secrets: { A: '' } }).success).toBe(false);
  });

  it('the stored connector has no secrets field', () => {
    const c = ConnectorSchema.parse({ id: 'con_1', name: 'g', command: 'npx', createdAt: 1, updatedAt: 1, secrets: { A: 'leak' } });
    expect('secrets' in c).toBe(false);
    expect(c.toolPolicies).toEqual({});
  });
});

describe('defaultPolicy', () => {
  it('allows read-only tools and asks for everything else', () => {
    expect(defaultPolicy({ readOnlyHint: true })).toEqual({ policy: 'allow', explicit: false });
    expect(defaultPolicy({ readOnlyHint: false })).toEqual({ policy: 'ask', explicit: false });
    expect(defaultPolicy({ destructiveHint: false })).toEqual({ policy: 'ask', explicit: false });
    expect(defaultPolicy(undefined)).toEqual({ policy: 'ask', explicit: false });
  });
});

describe('summarizeTools', () => {
  it('uses the first non-empty line of the description', () => {
    expect(summarizeTools([{ name: 'a', description: '\n  Lists issues.\nMore text' }, { name: 'b' }, { name: 'c', description: '  ' }])).toEqual([
      'a — Lists issues.',
      'b',
      'c',
    ]);
  });

  it('cuts long lines', () => {
    const [line] = summarizeTools([{ name: 'tool', description: 'x'.repeat(500) }]);
    expect(line).toHaveLength(TOOL_SUMMARY_LINE_MAX);
    expect(line?.endsWith('…')).toBe(true);
  });
});
