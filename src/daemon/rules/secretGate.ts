import { createHash } from 'node:crypto';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { secretScan, type SecretHit } from './secretScan.js';

/** Refuses instructions that carry a secret (0.10, G7). The user can release one refused text once. */

const RELEASE_TTL_MS = 10 * 60_000;

export class SecretError extends Error {
  override readonly name = 'SecretError';
  constructor(
    readonly hit: SecretHit,
    message: string,
  ) {
    super(message);
  }
}

/** The refusal text: kind and 4 characters, never the value (RNF4). */
export function secretMessage(hit: SecretHit): string {
  return `the text looks like it carries a secret (${hit.label}, starts with "${hit.preview}"). Pass credentials through an environment variable or a git-ignored file, never in a prompt. The user can release this exact text once in Quadro.`;
}

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface SecretGateDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  log: Logger;
  now?: () => number;
}

export class SecretGate {
  /** Last refused text per calling pane (hash only, in memory). */
  private readonly refused = new Map<string, { hash: string; at: number }>();
  /** Texts the user released once, per calling pane. */
  private readonly released = new Map<string, { hash: string; at: number }>();

  constructor(private readonly d: SecretGateDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /**
   * Throws `SecretError` when one of `texts` carries a secret, unless the user released that exact text for this
   * pane (once). `releasable: false` (texts typed in the UI) refuses without the release button.
   */
  check(callerPaneId: string, texts: readonly string[], opts: { releasable?: boolean } = {}): void {
    const joined = texts.join('\n\u0000\n');
    let hit: SecretHit | undefined;
    for (const t of texts) {
      hit = secretScan(t);
      if (hit) break;
    }
    if (!hit) return;
    const hash = hashOf(joined);
    const rel = this.released.get(callerPaneId);
    if (rel && rel.hash === hash && this.now() - rel.at < RELEASE_TTL_MS) {
      this.released.delete(callerPaneId);
      return;
    }
    const pane = this.d.store.panes.get(callerPaneId);
    if (pane) {
      tryRecordEvent(this.d.store, this.d.log, pane, 'secret.blocked', { secret: hit.label });
      if (opts.releasable !== false) {
        this.refused.set(callerPaneId, { hash, at: this.now() });
        this.d.router.broadcast('notify', {
          projectId: pane.projectId,
          paneId: pane.id,
          message: `${pane.title} tentou mandar um texto que parece ter ${hit.label} (começa com "${hit.preview}"). O Quadro barrou.`,
          action: { label: 'Liberar só esta vez', method: 'secrets.release', paneId: pane.id },
        });
      }
    }
    this.d.log.warn('secret refused', { paneId: callerPaneId, kind: hit.kind });
    throw new SecretError(hit, secretMessage(hit));
  }

  /** "Liberar só esta vez": the last refused text of this pane passes once, if repeated within 10 minutes. */
  release(paneId: string): boolean {
    const r = this.refused.get(paneId);
    if (!r || this.now() - r.at >= RELEASE_TTL_MS) return false;
    this.refused.delete(paneId);
    this.released.set(paneId, { hash: r.hash, at: this.now() });
    const pane = this.d.store.panes.get(paneId);
    if (pane) tryRecordEvent(this.d.store, this.d.log, pane, 'secret.released', {});
    return true;
  }

  forget(paneId: string): void {
    this.refused.delete(paneId);
    this.released.delete(paneId);
  }
}
