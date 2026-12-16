import type { DatabaseSync } from 'node:sqlite';
import { newId } from '../../../shared/ids.js';
import {
  ConnectorSchema,
  defaultPolicy,
  type Connector,
  type ToolInfo,
  type ToolPolicy,
} from '../../../shared/connectors.js';
import { nullLogger, type Logger } from '../../log.js';

export class ConnectorNameTakenError extends Error {
  constructor(name: string) {
    super(`a connector named "${name}" already exists`);
  }
}

/** Fields a caller provides when creating or replacing a connector. */
export type ConnectorFields = Omit<Connector, 'id' | 'createdAt' | 'updatedAt' | 'toolPolicies'> & { toolPolicies?: Connector['toolPolicies'] };

type Row = { id: string; name: string; data: string; created_at: number; updated_at: number };

/** New tools get the default policy from their annotations; existing policies never change here. */
export function mergeDefaultPolicies(current: Record<string, ToolPolicy>, tools: readonly ToolInfo[]): Record<string, ToolPolicy> {
  const next = { ...current };
  for (const t of tools) if (!(t.name in next)) next[t.name] = defaultPolicy(t.annotations);
  return next;
}

/**
 * Connector catalog (0.11, K1). `data` holds the connector JSON without id/name/dates;
 * a row whose JSON no longer validates is skipped with a warning instead of breaking the list.
 * Secret values are stored only as DPAPI ciphers (see `connectors/vault.ts`).
 */
export function createConnectorsRepo(db: DatabaseSync, log: Logger = nullLogger) {
  const all = db.prepare('SELECT * FROM connectors ORDER BY name');
  const byId = db.prepare('SELECT * FROM connectors WHERE id = ?');
  const byName = db.prepare('SELECT * FROM connectors WHERE name = ?');
  const insertStmt = db.prepare('INSERT INTO connectors (id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
  const updateStmt = db.prepare('UPDATE connectors SET name = ?, data = ?, updated_at = ? WHERE id = ?');
  const deleteStmt = db.prepare('DELETE FROM connectors WHERE id = ?');

  const setCipherStmt = db.prepare(
    'INSERT INTO connector_secrets (connector_id, name, cipher) VALUES (?, ?, ?) ON CONFLICT (connector_id, name) DO UPDATE SET cipher = excluded.cipher',
  );
  const deleteSecretStmt = db.prepare('DELETE FROM connector_secrets WHERE connector_id = ? AND name = ?');
  const secretNamesStmt = db.prepare('SELECT name FROM connector_secrets WHERE connector_id = ? ORDER BY name');
  const ciphersStmt = db.prepare('SELECT name, cipher FROM connector_secrets WHERE connector_id = ? ORDER BY name');

  const enabledStmt = db.prepare(
    'SELECT pc.connector_id AS id FROM project_connectors pc JOIN connectors c ON c.id = pc.connector_id WHERE pc.project_id = ? ORDER BY c.name',
  );
  const enableStmt = db.prepare('INSERT OR IGNORE INTO project_connectors (project_id, connector_id) VALUES (?, ?)');
  const disableStmt = db.prepare('DELETE FROM project_connectors WHERE project_id = ? AND connector_id = ?');

  function toConnector(r: Row): Connector | undefined {
    let data: unknown;
    try {
      data = JSON.parse(r.data);
    } catch {
      data = undefined;
    }
    const parsed = ConnectorSchema.safeParse({
      ...(data && typeof data === 'object' ? data : {}),
      id: r.id,
      name: r.name,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    });
    if (!parsed.success) {
      log.warn('connector row skipped: invalid data', { id: r.id });
      return undefined;
    }
    return parsed.data;
  }

  const one = (row: unknown): Connector | undefined => (row ? toConnector(row as Row) : undefined);

  function serialize(c: Connector): string {
    const { id: _id, name: _name, createdAt: _c, updatedAt: _u, ...data } = c;
    return JSON.stringify(data);
  }

  function write(c: Connector, mode: 'insert' | 'update'): Connector {
    const valid = ConnectorSchema.parse(c);
    const other = one(byName.get(valid.name));
    if (other && other.id !== valid.id) throw new ConnectorNameTakenError(valid.name);
    if (mode === 'insert') insertStmt.run(valid.id, valid.name, serialize(valid), valid.createdAt, valid.updatedAt);
    else updateStmt.run(valid.name, serialize(valid), valid.updatedAt, valid.id);
    return valid;
  }

  function get(id: string): Connector | undefined {
    return one(byId.get(id));
  }

  function patch(id: string, fn: (c: Connector) => Connector, now: number): Connector | undefined {
    const cur = get(id);
    if (!cur) return undefined;
    return write({ ...fn(cur), id: cur.id, createdAt: cur.createdAt, updatedAt: now }, 'update');
  }

  return {
    list(): Connector[] {
      return (all.all() as Row[]).map(toConnector).filter((c): c is Connector => c !== undefined);
    },
    get,
    getByName(name: string): Connector | undefined {
      return one(byName.get(name));
    },
    insert(fields: ConnectorFields, now: number): Connector {
      return write({ toolPolicies: {}, ...fields, id: newId('con'), createdAt: now, updatedAt: now }, 'insert');
    },
    /** Replaces the editable fields; keeps id, creation date, tool cache and policies unless `fields` sets them. */
    update(id: string, fields: Partial<ConnectorFields>, now: number): Connector | undefined {
      return patch(id, (c) => ({ ...c, ...fields, toolPolicies: fields.toolPolicies ?? c.toolPolicies }), now);
    },
    delete(id: string): boolean {
      return Number(deleteStmt.run(id).changes) > 0;
    },
    setToolsCache(id: string, tools: ToolInfo[], now: number): Connector | undefined {
      return patch(id, (c) => ({ ...c, toolsCache: tools, toolPolicies: mergeDefaultPolicies(c.toolPolicies, tools) }), now);
    },
    /** Forgets the tools list (the command changed: the next start lists them again). Policies stay. */
    clearToolsCache(id: string, now: number): Connector | undefined {
      return patch(id, ({ toolsCache: _t, ...c }) => c, now);
    },
    setToolPolicy(id: string, tool: string, policy: ToolPolicy, now: number): Connector | undefined {
      return patch(id, (c) => ({ ...c, toolPolicies: { ...c.toolPolicies, [tool]: policy } }), now);
    },

    secrets: {
      setCipher(id: string, name: string, cipher: Buffer): void {
        setCipherStmt.run(id, name, cipher);
      },
      deleteSecret(id: string, name: string): boolean {
        return Number(deleteSecretStmt.run(id, name).changes) > 0;
      },
      listSecretNames(id: string): string[] {
        return (secretNamesStmt.all(id) as { name: string }[]).map((r) => r.name);
      },
      ciphers(id: string): { name: string; cipher: Buffer }[] {
        return (ciphersStmt.all(id) as { name: string; cipher: Uint8Array }[]).map((r) => ({ name: r.name, cipher: Buffer.from(r.cipher) }));
      },
    },

    projects: {
      /** Ids of the connectors enabled in the project, by connector name. */
      enabledFor(projectId: string): string[] {
        return (enabledStmt.all(projectId) as { id: string }[]).map((r) => r.id);
      },
      setEnabled(projectId: string, connectorId: string, on: boolean): void {
        if (on) enableStmt.run(projectId, connectorId);
        else disableStmt.run(projectId, connectorId);
      },
    },
  };
}
export type ConnectorsRepo = ReturnType<typeof createConnectorsRepo>;
