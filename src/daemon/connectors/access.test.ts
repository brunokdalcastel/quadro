import { describe, expect, it } from 'vitest';
import { allowedConnectors, unknownInSubset } from './access.js';

const project = ['github', 'postgres', 'sentry'];

describe('allowedConnectors', () => {
  it.each(['solo', 'master', 'coordinator'] as const)('%s sees every connector of the project', (role) => {
    expect(allowedConnectors({ role, projectEnabled: project, workerSubset: ['github'] })).toEqual(project);
  });

  it('a worker without a subset inherits the project', () => {
    expect(allowedConnectors({ role: 'worker', projectEnabled: project })).toEqual(project);
  });

  it('a worker with a subset gets the intersection', () => {
    expect(allowedConnectors({ role: 'worker', projectEnabled: project, workerSubset: ['sentry', 'github', 'jira'] })).toEqual(['github', 'sentry']);
  });

  it('an empty subset means no connector', () => {
    expect(allowedConnectors({ role: 'worker', projectEnabled: project, workerSubset: [] })).toEqual([]);
  });
});

describe('unknownInSubset', () => {
  it('lists the names not enabled in the project, once', () => {
    expect(unknownInSubset(['jira', 'github', 'jira'], project)).toEqual(['jira']);
  });
});
