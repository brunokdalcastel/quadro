import { describe, expect, it } from 'vitest';
import type { ProjectEvent } from '../../shared/types.js';
import { appendPage, eventLabel, eventTone, groupByDay, kindsOf, matchesFilter, prependEvent } from './timelineModel.js';

let nextId = 1;
function ev(over: Partial<ProjectEvent> = {}): ProjectEvent {
  return { id: nextId++, projectId: 'p', ts: 0, kind: 'turn.started', paneId: 'a', paneNumber: 1, paneTitle: 'A', data: {}, ...over };
}

describe('eventLabel', () => {
  it('describes panes by kind, role and CLI', () => {
    expect(eventLabel(ev({ kind: 'pane.created', data: { paneKind: 'agent', agent: 'codex', role: 'worker' } }))).toBe('worker Codex aberto');
    expect(eventLabel(ev({ kind: 'pane.created', data: { paneKind: 'agent', agent: 'claude', role: 'master' } }))).toBe('líder de time Claude Code aberto');
    expect(eventLabel(ev({ kind: 'pane.closed', data: { paneKind: 'terminal' } }))).toBe('terminal fechado');
    expect(eventLabel(ev({ kind: 'pane.created', data: { paneKind: 'agent', agent: 'claude', role: 'coordinator' } }))).toBe('Coordenador aberto');
  });

  it('turns, approvals, errors and holds', () => {
    expect(eventLabel(ev({ kind: 'turn.started' }))).toBe('começou a trabalhar');
    expect(eventLabel(ev({ kind: 'turn.completed', data: { text: 'feito\n\nok' } }))).toBe('concluiu: feito ok');
    expect(eventLabel(ev({ kind: 'turn.completed' }))).toBe('concluiu o turno');
    expect(eventLabel(ev({ kind: 'turn.completed', data: { reason: 'error' } }))).toBe('turno terminou com erro');
    expect(eventLabel(ev({ kind: 'turn.interrupted' }))).toBe('turno interrompido');
    expect(eventLabel(ev({ kind: 'approval.requested', data: { title: 'Rodar npm test' } }))).toBe('pediu aprovação: Rodar npm test');
    expect(eventLabel(ev({ kind: 'approval.resolved', data: { decision: 'allow' } }))).toBe('aprovação permitida');
    expect(eventLabel(ev({ kind: 'approval.resolved', data: { decision: 'deny' } }))).toBe('aprovação negada');
    expect(eventLabel(ev({ kind: 'error', data: { text: 'boom' } }))).toBe('erro: boom');
    expect(eventLabel(ev({ kind: 'quota' }))).toBe('limite de uso atingido');
    expect(eventLabel(ev({ kind: 'team.held', data: { label: '80% da cota' } }))).toBe('time retido (80% da cota)');
    expect(eventLabel(ev({ kind: 'retry.capped', data: { cap: 3 } }))).toBe('chegou ao teto de 3 correções');
    expect(eventLabel(ev({ kind: 'retry.capped', data: {} }))).toBe('chegou ao teto de correções');
    expect(eventLabel(ev({ kind: 'retry.released', data: {} }))).toBe('correções liberadas');
    expect(eventLabel(ev({ kind: 'team.released' }))).toBe('time liberado');
  });

  it('cuts long texts', () => {
    const label = eventLabel(ev({ kind: 'turn.completed', data: { text: 'x'.repeat(500) } }));
    expect(label.length).toBeLessThan(160);
    expect(label.endsWith('…')).toBe(true);
  });

  it('ignores data of the wrong type', () => {
    expect(eventLabel(ev({ kind: 'error', data: { text: 42 } }))).toBe('erro');
  });
});

describe('eventTone', () => {
  it('colors by outcome', () => {
    expect(eventTone('turn.completed')).toBe('ok');
    expect(eventTone('approval.requested')).toBe('warn');
    expect(eventTone('quota')).toBe('bad');
    expect(eventTone('pane.created')).toBe('muted');
  });
});

describe('groupByDay', () => {
  const now = new Date(2026, 10, 26, 15, 0).getTime();
  it('Hoje, Ontem, then the date (year only when different)', () => {
    const events = [
      ev({ ts: new Date(2026, 10, 26, 9, 0).getTime() }),
      ev({ ts: new Date(2026, 10, 26, 0, 5).getTime() }),
      ev({ ts: new Date(2026, 10, 25, 23, 59).getTime() }),
      ev({ ts: new Date(2026, 10, 3, 12, 0).getTime() }),
      ev({ ts: new Date(2025, 11, 31, 12, 0).getTime() }),
    ];
    const g = groupByDay(events, now);
    expect(g.map((x) => x.label)).toEqual(['Hoje', 'Ontem', '3 de nov.', '31 de dez. 2025']);
    expect(g[0]?.events).toHaveLength(2);
  });

  it('empty list → no groups', () => {
    expect(groupByDay([], now)).toEqual([]);
  });
});

describe('filters and paging', () => {
  it('kindsOf merges the chips; none = all', () => {
    expect(kindsOf([])).toBeUndefined();
    expect(kindsOf(['approvals', 'problems'])).toEqual(['approval.requested', 'approval.resolved', 'error', 'quota']);
  });

  it('matchesFilter applies pane, team and kind', () => {
    const e = ev({ kind: 'quota', paneId: 'w', teamId: 'lead' });
    expect(matchesFilter(e, { groups: [] })).toBe(true);
    expect(matchesFilter(e, { groups: ['problems'] })).toBe(true);
    expect(matchesFilter(e, { groups: ['turns'] })).toBe(false);
    expect(matchesFilter(e, { groups: [], teamId: 'lead' })).toBe(true);
    expect(matchesFilter(e, { groups: [], teamId: 'other' })).toBe(false);
    expect(matchesFilter(e, { groups: [], paneId: 'x' })).toBe(false);
    expect(matchesFilter(ev(), { groups: [], teamId: 'lead' })).toBe(false);
  });

  it('prependEvent and appendPage skip ids already listed', () => {
    const a = ev();
    const b = ev();
    expect(prependEvent([a], a)).toEqual([a]);
    expect(prependEvent([a], b)).toEqual([b, a]);
    const c = ev();
    expect(appendPage([b, a], [a, c])).toEqual([b, a, c]);
  });
});

describe('connector events (0.11)', () => {
  it('labels start, stop, failure and calls', () => {
    expect(eventLabel({ kind: 'connector.started', data: { name: 'github', ms: 1500 } })).toBe('conector github ligado em 1,5 s');
    expect(eventLabel({ kind: 'connector.stopped', data: { name: 'github', reason: 'idle' } })).toBe('conector github desligado (ocioso)');
    expect(eventLabel({ kind: 'connector.stopped', data: { name: 'github', reason: '???' } })).toBe('conector github desligado');
    expect(eventLabel({ kind: 'connector.failed', data: { name: 'x', reason: 'spawn ENOENT' } })).toBe('conector x falhou: spawn ENOENT');
    expect(eventLabel({ kind: 'connector.call', data: { name: 'github', tool: 'list_issues', ms: 42, result: 'ok' } })).toBe('usou github · list_issues — 42 ms');
    expect(eventLabel({ kind: 'connector.call', data: { name: 'github', tool: 'create_issue', result: 'denied' } })).toBe('usou github · create_issue (recusada)');
    expect(eventTone('connector.failed')).toBe('bad');
    expect(kindsOf(['connectors'])).toEqual(['connector.started', 'connector.stopped', 'connector.failed', 'connector.call']);
  });
});
