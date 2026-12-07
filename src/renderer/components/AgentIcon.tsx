import type { AgentId } from '../../shared/types.js';

const RAYS = Array.from({ length: 8 }, (_, i) => {
  const a = (i * Math.PI) / 4;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return { x1: 12 + 3.6 * c, y1: 12 + 3.6 * s, x2: 12 + 9.6 * c, y2: 12 + 9.6 * s };
});

export const AGENT_NAME: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/** Small original marks, one per CLI: a coral burst, a mint prompt, a violet peak with a floating dot. */
export function AgentIcon({ agent, size = 20 }: { agent: AgentId; size?: number }) {
  return (
    <svg className={`agent-icon agent-icon-${agent}`} width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={AGENT_NAME[agent]}>
      <title>{AGENT_NAME[agent]}</title>
      {agent === 'claude' && (
        <g stroke="#e8825a" strokeWidth="2.6" strokeLinecap="round">
          {RAYS.map((r, i) => (
            <line key={i} {...r} />
          ))}
        </g>
      )}
      {agent === 'codex' && (
        <g>
          <rect x="1.5" y="3" width="21" height="18" rx="5" fill="#16332e" stroke="#5eead4" strokeWidth="1.6" />
          <path d="M7.5 9l3.5 3-3.5 3" fill="none" stroke="#5eead4" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M13 15.5h4" stroke="#5eead4" strokeWidth="2.2" strokeLinecap="round" />
        </g>
      )}
      {agent === 'antigravity' && (
        <g>
          <path d="M12 8.5L20 21H4z" fill="none" stroke="#9b8cff" strokeWidth="2.4" strokeLinejoin="round" />
          <circle cx="12" cy="3.6" r="2" fill="#9b8cff" />
        </g>
      )}
    </svg>
  );
}
