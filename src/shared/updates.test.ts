import { describe, expect, it } from 'vitest';
import { describeUpdateStatus, showUpdateBanner, type UpdateState } from './updates.js';

const base: UpdateState = { current: '0.5.0', status: 'ready', latest: '0.5.1', auto: false };

describe('updates UI helpers', () => {
  it('describes each status', () => {
    expect(describeUpdateStatus(base)).toMatch(/0\.5\.1 pronta/);
    expect(describeUpdateStatus({ ...base, unverified: true })).toMatch(/manualmente/);
    expect(describeUpdateStatus({ ...base, status: 'error', error: 'falhou' })).toBe('falhou');
    expect(describeUpdateStatus({ ...base, status: 'up-to-date' })).toMatch(/mais recente/);
  });
  it('shows the banner only for a verified, not dismissed, ready version', () => {
    expect(showUpdateBanner(base, null)).toBe(true);
    expect(showUpdateBanner(base, '0.5.1')).toBe(false);
    expect(showUpdateBanner(base, '0.5.0')).toBe(true);
    expect(showUpdateBanner({ ...base, unverified: true }, null)).toBe(false);
    expect(showUpdateBanner({ ...base, status: 'scheduled' }, null)).toBe(false);
    expect(showUpdateBanner(null, null)).toBe(false);
  });
});
