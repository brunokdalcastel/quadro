import { safeEqual } from '../security/token.js';
import { newSecret } from '../../shared/ids.js';

import type { AgentRole } from '../../shared/types.js';

export type PaneRole = AgentRole;

/** In-memory capability tokens, one per running agent pane. Re-issued whenever the agent restarts. */
export class PaneTokens {
  private readonly byPane = new Map<string, { token: string; role: PaneRole }>();

  issue(paneId: string, role: PaneRole): string {
    const token = newSecret();
    this.byPane.set(paneId, { token, role });
    return token;
  }

  resolve(token: string): { paneId: string; role: PaneRole } | null {
    let found: { paneId: string; role: PaneRole } | null = null;
    // Compare against every entry (constant-time each) so timing does not reveal a match position.
    for (const [paneId, e] of this.byPane) {
      if (safeEqual(token, e.token)) found = { paneId, role: e.role };
    }
    return found;
  }

  revoke(paneId: string): void {
    this.byPane.delete(paneId);
  }
}
