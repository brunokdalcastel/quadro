export interface ControlClient {
  get<T>(path: string, timeoutMs?: number): Promise<T>;
  post<T>(path: string, body: unknown, timeoutMs?: number): Promise<T>;
}

export const DEFAULT_TIMEOUT_MS = 30_000;

/** HTTP client for the daemon's /control/* API, authenticated with the pane capability token. */
export function createControlClient(url: string, paneToken: string): ControlClient {
  const base = url.replace(/\/+$/, '');

  async function call<T>(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${paneToken}`,
        ...(method === 'POST' && { 'content-type': 'application/json' }),
      },
      ...(method === 'POST' && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = JSON.parse(text) as { error?: unknown };
        if (typeof j.error === 'string') msg = j.error;
      } catch {
        /* keep status text */
      }
      throw new Error(msg);
    }
    return JSON.parse(text) as T;
  }

  return {
    get: (path, timeoutMs = DEFAULT_TIMEOUT_MS) => call('GET', path, undefined, timeoutMs),
    post: (path, body, timeoutMs = DEFAULT_TIMEOUT_MS) => call('POST', path, body, timeoutMs),
  };
}
