import { useEffect, useState } from 'react';
import type { Pane } from '../../shared/types.js';
import { useStore } from '../state/store.js';
import { buildLinks, linkGeometry } from './links.js';

/** How long a link stays "lit" after a tool call on it. */
const ACTIVE_MS = 2500;

const ACTION_LABEL: Record<string, string> = {
  read_pane: 'lendo',
  send_to_worker: 'enviando',
  wait_for_worker: 'aguardando',
  wait_for_any: 'aguardando',
  read_worker_output: 'lendo resultado',
  interrupt_worker: 'interrompendo',
  close_worker: 'fechando',
  send_terminal_input: 'digitando',
  read_terminal_output: 'lendo saída',
  wait_for_terminal_pattern: 'aguardando saída',
  close_terminal: 'fechando',
};

/** Lines from each team lead (master) to the workers, terminals and notes it created. */
export function LinksLayer({ panes }: { panes: Pane[] }) {
  const activity = useStore((s) => s.linkActivity);
  const [now, setNow] = useState(() => Date.now());
  const anyActive = Object.values(activity).some((a) => now - a.at < ACTIVE_MS);

  useEffect(() => {
    const latest = Math.max(0, ...Object.values(activity).map((a) => a.at));
    setNow(Date.now());
    if (Date.now() - latest >= ACTIVE_MS) return;
    const t = setInterval(() => setNow(Date.now()), 400);
    return () => clearInterval(t);
  }, [activity, anyActive]);

  const links = buildLinks(panes);
  if (links.length === 0) return null;
  return (
    <svg className="links" width="1" height="1" overflow="visible">
      {links.map((l) => {
        const g = linkGeometry(l.from.rect, l.to.rect);
        const act = activity[l.key];
        const live = act !== undefined && now - act.at < ACTIVE_MS;
        return (
          <g key={l.key} className={`link link-${l.to.kind}${live ? ' live' : ''}`}>
            <path className="link-line" d={g.d} />
            <circle className="link-dot" cx={g.a.x} cy={g.a.y} r={5} />
            <circle className="link-dot" cx={g.b.x} cy={g.b.y} r={5} />
            {live && (
              <text className="link-label" x={g.mid.x} y={g.mid.y - 8} textAnchor="middle">
                {`#${l.from.number} → #${l.to.number} · ${ACTION_LABEL[act.action] ?? act.action}`}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
