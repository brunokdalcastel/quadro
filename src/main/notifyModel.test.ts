import { describe, expect, it } from 'vitest';
import { PaneDirectory, describeEvent, parseFrame } from './notifyModel.js';

const dir = (): PaneDirectory => {
  const d = new PaneDirectory();
  d.apply('pane.created', { id: 'a', projectId: 'p', number: 3, kind: 'agent', config: { agent: 'codex' } });
  d.apply('pane.created', { id: 't', projectId: 'p', number: 4, kind: 'terminal', config: {} });
  return d;
};
const turn = (reason: string, lastText = 'done') => ({ paneId: 'a', event: { type: 'turn.end', reason, lastText } });

describe('parseFrame', () => {
  it('parses only relevant event frames', () => {
    const turnFrame = JSON.stringify({ t: 'evt', topic: 'agent.event', data: turn('completed') });
    expect(parseFrame(turnFrame)?.topic).toBe('agent.event');
    expect(parseFrame(JSON.stringify({ t: 'evt', topic: 'agent.event', data: { paneId: 'a', event: { type: 'text.delta' } } }))).toBeUndefined();
    expect(parseFrame(JSON.stringify({ t: 'evt', topic: 'term.output', data: { paneId: 'a', data: 'turn.end' } }))).toBeUndefined();
    expect(parseFrame(JSON.stringify({ t: 'res', id: 1, ok: true, result: 1 }))).toBeUndefined();
    expect(parseFrame('{"t":"evt","topic":"notify"')).toBeUndefined(); // malformed
  });
});

describe('describeEvent', () => {
  it('describes a finished turn', () => {
    expect(describeEvent('agent.event', turn('completed'), dir())).toMatchObject({ title: '#3 Codex terminou', body: 'done', paneId: 'a', projectId: 'p' });
  });
  it('mentions errors and skips interrupted turns', () => {
    expect(describeEvent('agent.event', turn('error'), dir())?.title).toBe('#3 Codex terminou com erro');
    expect(describeEvent('agent.event', turn('interrupted'), dir())).toBeUndefined();
  });
  it('describes approval requests', () => {
    const t = describeEvent('agent.event', { paneId: 'a', event: { type: 'approval.request', title: 'Allow Bash?' } }, dir());
    expect(t).toMatchObject({ title: '#3 pede aprovação', body: 'Allow Bash?' });
  });
  it('describes notify with and without a pane', () => {
    expect(describeEvent('notify', { projectId: 'p', paneId: 'a', message: 'hi' }, dir())).toMatchObject({ title: '#3 Codex', body: 'hi' });
    expect(describeEvent('notify', { projectId: 'p', message: 'hi' }, dir())).toMatchObject({ title: 'Quadro', projectId: 'p' });
  });
  it('ignores unknown panes and caps long bodies', () => {
    expect(describeEvent('agent.event', { paneId: 'zz', event: { type: 'turn.end', reason: 'completed', lastText: '' } }, dir())).toBeUndefined();
    expect(describeEvent('agent.event', turn('completed', 'x'.repeat(500)), dir())?.body.length).toBeLessThanOrEqual(140);
  });
  it('forgets deleted panes', () => {
    const d = dir();
    d.apply('pane.deleted', { id: 'a', projectId: 'p' });
    expect(describeEvent('agent.event', turn('completed'), d)).toBeUndefined();
  });
});
