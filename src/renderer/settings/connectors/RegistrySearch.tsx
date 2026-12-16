import { useEffect, useRef, useState } from 'react';
import type { RegistryHit } from '../../../shared/connectors.js';
import { daemon } from '../../daemon/client.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const SEARCH_DEBOUNCE_MS = 400;
export const SEARCH_MIN_CHARS = 2;

interface Results {
  query: string;
  items: RegistryHit[];
  nextCursor?: string;
  error?: string;
}

/** Settings → Conectores → Buscar: the official MCP Registry (one GET per search, only from here). */
export function RegistrySearch({ onAdd }: { onAdd: (hit: RegistryHit) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results | undefined>();
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  const run = (q: string, cursor?: string): void => {
    const my = ++seq.current;
    setLoading(true);
    daemon
      .call('connectors.search', { query: q, ...(cursor !== undefined && { cursor }) })
      .then(
        (r) => {
          if (my !== seq.current) return;
          setResults((prev) => ({
            query: q,
            items: cursor !== undefined && prev?.query === q ? [...prev.items, ...r.items] : r.items,
            ...(r.nextCursor !== undefined && { nextCursor: r.nextCursor }),
            ...(r.error !== undefined && { error: r.error }),
          }));
        },
        (e: unknown) => {
          if (my === seq.current) setResults({ query: q, items: [], error: errMsg(e) });
        },
      )
      .finally(() => {
        if (my === seq.current) setLoading(false);
      });
  };

  useEffect(() => {
    const q = query.trim();
    if (q.length < SEARCH_MIN_CHARS) {
      seq.current++;
      setResults(undefined);
      setLoading(false);
      return;
    }
    const t = setTimeout(() => run(q), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  return (
    <div className="rs" data-testid="registry-search">
      <p className="rules-note">
        Busca no catálogo oficial de servidores MCP (registry.modelcontextprotocol.io). O Quadro só consulta o catálogo quando você busca aqui ou quando um agente usa
        <code> search_connectors</code>.
      </p>
      <input className="rs-query" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="github, postgres, playwright…" spellCheck={false} aria-label="Buscar no catálogo" data-testid="rs-query" autoFocus />
      {loading && !results && <p className="rules-note">Buscando…</p>}
      {results?.error && (
        <p className="rules-error" data-testid="rs-error">
          {results.error}
        </p>
      )}
      {results && !results.error && results.items.length === 0 && <p className="rules-note">Nada encontrado para “{results.query}”.</p>}
      <ul className="cn-list">
        {results?.items.map((h) => (
          <li key={`${h.registryName}@${h.version}`} className="cn-item" data-testid="rs-hit" data-name={h.registryName}>
            <div className="cn-row">
              <div className="cn-main">
                <div className="cn-title">
                  <strong>{h.title ?? h.registryName.split('/').pop()}</strong>
                  <span className="rules-chip">{h.version}</span>
                  {h.packageTypes.map((t) => (
                    <span key={t} className="rules-chip">
                      {t}
                    </span>
                  ))}
                  {h.status !== 'active' && <span className="rules-chip warn">{h.status}</span>}
                  {h.addedAs !== undefined && <span className="rules-chip">já adicionado como {h.addedAs}</span>}
                </div>
                <div className="cn-desc rs-name">{h.registryName}</div>
                {h.description && <div className="cn-desc">{h.description}</div>}
                {!h.supported && <div className="rules-note warn">{h.reason}</div>}
              </div>
              <div className="cn-actions rs-actions">
                {h.repoUrl && (
                  <a href={h.repoUrl} target="_blank" rel="noreferrer" title={h.repoUrl}>
                    repositório
                  </a>
                )}
                <button className="primary" disabled={!h.supported || !h.draft} onClick={() => onAdd(h)} data-testid="rs-add">
                  Adicionar
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {results?.nextCursor !== undefined && !results.error && (
        <div className="upd-actions">
          <button disabled={loading} onClick={() => run(results.query, results.nextCursor)} data-testid="rs-more">
            {loading ? 'Buscando…' : 'Mais resultados'}
          </button>
        </div>
      )}
    </div>
  );
}
