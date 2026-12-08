import { describe, expect, it } from 'vitest';
import { MAX_COMMANDS, mergeCommands, SlashCommandService } from './slashCommands.js';

describe('mergeCommands', () => {
  it('keeps the new list and fills missing descriptions and hints from the previous one', () => {
    const prev = [{ name: 'a', description: 'old a', argumentHint: '<x>' }, { name: 'gone', description: 'g' }];
    const next = [{ name: 'a' }, { name: 'b', description: 'new b' }];
    expect(mergeCommands(prev, next)).toEqual([{ name: 'a', description: 'old a', argumentHint: '<x>' }, { name: 'b', description: 'new b' }]);
  });

  it('prefers the new description', () => {
    expect(mergeCommands([{ name: 'a', description: 'old' }], [{ name: 'a', description: 'new' }])).toEqual([{ name: 'a', description: 'new' }]);
  });

  it('caps the list', () => {
    const many = Array.from({ length: MAX_COMMANDS + 5 }, (_, i) => ({ name: `c${i}` }));
    expect(mergeCommands(undefined, many)).toHaveLength(MAX_COMMANDS);
  });
});

describe('SlashCommandService', () => {
  const make = () => {
    const settings = new Map<string, unknown>();
    const panes: Record<string, unknown> = {
      p1: { id: 'p1', kind: 'agent', config: { agent: 'claude' } },
      p2: { id: 'p2', kind: 'agent', config: { agent: 'claude' } },
      p3: { id: 'p3', kind: 'agent', config: { agent: 'codex' } },
      t1: { id: 't1', kind: 'terminal' },
    };
    const sent: unknown[] = [];
    const store = { panes: { get: (id: string) => panes[id] }, settings: { get: (k: string) => settings.get(k), set: (k: string, v: unknown) => settings.set(k, v) } };
    const router = { broadcast: (topic: string, data: unknown) => sent.push([topic, data]) };
    const log = { warn: () => undefined };
    const svc = new SlashCommandService({ store, router, log } as never);
    return { svc, sent, settings };
  };

  it('remembers the list per pane and offers it to other panes of the same CLI', () => {
    const { svc, sent, settings } = make();
    expect(svc.forPane('p2')).toEqual([]);
    svc.ingest('p1', { type: 'commands', commands: [{ name: 'grilling' }] });
    svc.ingest('p1', { type: 'commands', commands: [{ name: 'grilling', description: 'd' }] });
    svc.ingest('p1', { type: 'commands', commands: [{ name: 'grilling' }] });
    expect(svc.forPane('p1')).toEqual([{ name: 'grilling', description: 'd' }]);
    expect(svc.forPane('p2')).toEqual([{ name: 'grilling', description: 'd' }]);
    expect(svc.forPane('p3')).toEqual([]);
    expect(svc.forPane('t1')).toEqual([]);
    expect(settings.get('agent.commands.claude')).toEqual([{ name: 'grilling', description: 'd' }]);
    expect(sent.at(-1)).toEqual(['agent.commands', { paneId: 'p1', agent: 'claude' }]);
  });

  it('ignores other events and non-agent panes', () => {
    const { svc, sent } = make();
    svc.ingest('p1', { type: 'status', status: 'idle' });
    svc.ingest('t1', { type: 'commands', commands: [{ name: 'x' }] });
    expect(sent).toEqual([]);
  });

  it('falls back to the cached list after forget', () => {
    const { svc } = make();
    svc.ingest('p1', { type: 'commands', commands: [{ name: 'a' }] });
    svc.forget('p1');
    expect(svc.forPane('p1')).toEqual([{ name: 'a' }]);
  });

  it('ignores a corrupt cache', () => {
    const { svc, settings } = make();
    settings.set('agent.commands.claude', 'nope');
    expect(svc.forPane('p1')).toEqual([]);
  });
});
