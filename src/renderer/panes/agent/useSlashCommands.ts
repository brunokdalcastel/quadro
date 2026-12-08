import { useCallback, useEffect, useState } from 'react';
import type { AgentId, SlashCommand } from '../../../shared/types.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

/** Slash commands for a pane's composer; reloads when any pane of the same CLI reports a new list. */
export function useSlashCommands(paneId: string | undefined, agent: AgentId | undefined): SlashCommand[] {
  const connected = useStore((s) => s.connection === 'connected');
  const [commands, setCommands] = useState<SlashCommand[]>([]);
  const load = useCallback(() => {
    if (!paneId) return;
    daemon.call('agent.commands', { paneId }).then(
      (r) => setCommands(r.commands),
      () => undefined, // keep the last list; the menu is only a helper
    );
  }, [paneId]);
  useEffect(() => {
    setCommands([]);
    if (connected) load();
  }, [connected, load]);
  useEffect(
    () =>
      daemon.on('agent.commands', (e) => {
        if (e.paneId === paneId || e.agent === agent) load();
      }),
    [paneId, agent, load],
  );
  return commands;
}
