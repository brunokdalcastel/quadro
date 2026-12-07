import type { MessageFrom, Pane } from '../../shared/types.js';

/** Sender stamp for a message one agent sends to another, so the receiving pane does not show it as the user's. */
export function messageFrom(sender: Extract<Pane, { kind: 'agent' }>, role: MessageFrom['role']): MessageFrom {
  return { role, paneId: sender.id, number: sender.number, title: sender.title, agent: sender.config.agent };
}
