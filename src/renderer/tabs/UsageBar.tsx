import { useEffect, useState } from 'react';
import { AgentIcon } from '../components/AgentIcon.js';
import type { UsageEntry } from '../../shared/usage.js';
import { useStore } from '../state/store.js';
import { ageText, level, liveWindows, pct, windowText, worstUsed } from './usageFormat.js';

const AGENTS: { id: UsageEntry['agent']; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'codex', name: 'Codex' },
  { id: 'antigravity', name: 'Agy' },
];

function tooltip(name: string, e: UsageEntry | undefined, now: number): string {
  if (!e) return `${name}: ainda sem dado. O uso aparece depois que um agente ${name} responder (Codex é lido ao abrir o app).`;
  const lines = e.windows.map((w) => windowText(w, now, ': '));
  if (liveWindows(e.windows, now).length === 0)
    lines.push(`O % volta depois que um agente ${name} responder no Quadro.`);
  const what = e.kind === 'quota' ? 'cota da conta' : 'contexto da conversa (não é a cota da conta)';
  return [`${name}: ${what}${e.plan ? ` · plano ${e.plan}` : ''}`, ...lines, `atualizado ${ageText(e.updatedAt, now)}`].join('\n');
}

/** Top-right pills: worst usage window of each CLI. Click opens the CLI panel. */
export function UsageBar() {
  const usage = useStore((s) => s.usage);
  const setClisOpen = useStore((s) => s.setClisOpen);
  const refreshUsage = useStore((s) => s.refreshUsage);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void refreshUsage();
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [refreshUsage]);

  return (
    <div className="usagebar">
      {AGENTS.map(({ id, name }) => {
        const e = usage[id];
        const live = e ? liveWindows(e.windows, now) : [];
        const worst = worstUsed(live);
        return (
          <button key={id} className={`usage-pill ${live.length > 0 ? level(worst) : 'none'}`} title={`${tooltip(name, e, now)}

Clique para ver os CLIs.`} onClick={() => setClisOpen(true)}>
            <AgentIcon agent={id} size={12} />
            <span className="usage-pct">{live.length > 0 ? `${pct(worst)}%` : '—'}</span>
          </button>
        );
      })}
    </div>
  );
}
