import type { PaneRole } from '../control/paneTokens.js';

export interface Caller {
  paneId: string;
  role: PaneRole;
}

/** A master controls only the panes it created (`ownerPaneId`). Reading is project-wide and not covered here. */
export function canControl(caller: Caller, target: { ownerPaneId?: string | undefined } | undefined): boolean {
  return caller.role === 'master' && target !== undefined && target.ownerPaneId === caller.paneId;
}
