import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";

import { TokenStore } from "@t3tools/client-runtime/authorization";
import {
  CredentialStore,
  ProfileStore,
  PullRequestRoutingPermissions,
  StoredPullRequestRoutingPermission,
  makePullRequestRoutingPermissions,
  type ConnectionCredential,
  type ConnectionProfile,
} from "@t3tools/client-runtime/connection";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  Persistence,
  ThreadTriageOutboxStore,
  forgetRemovedConnectionsInCatalog,
  lastConnectedRoutesFromCatalog,
  makeThreadTriageOutboxStore,
  registerConnectionInCatalog,
  removeCatalogValue,
  removeConnectionFromCatalog,
  replaceCatalogValue,
  setConnectionEnabledInCatalog,
  setConnectionPinnedInCatalog,
  setLastConnectedRouteInCatalog,
  setRoutesInCatalog,
  type ConnectionCatalogDocument as ConnectionCatalogDocumentType,
} from "@t3tools/client-runtime/platform";
import { EnvironmentQueryStore } from "@t3tools/client-runtime/state/query-persistence";
import {
  type EnvironmentId,
  type OrchestrationV2ThreadDetailSnapshot,
  type ServerConfig,
  type VcsListRefsResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ensureDir, getStorageDbPath } from "./paths.ts";

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeUnknownSync(CatalogJson);
const encodeCatalog = Schema.encodeSync(CatalogJson);

const StoredPrPermsJson = Schema.fromJsonString(Schema.Array(StoredPullRequestRoutingPermission));
const decodePrPerms = Schema.decodeUnknownSync(StoredPrPermsJson);
const encodePrPerms = Schema.encodeSync(StoredPrPermsJson);

/**
 * Persistent SQLite-backed implementation of `@t3tools/client-runtime/platform` persistence services.
 * Uses `bun:sqlite` (zero native rebuilds, WAL mode, secure 0600 database permissions).
 */
export function createTuiStorage(dbPath = getStorageDbPath()) {
  if (dbPath !== ":memory:") {
    ensureDir(path.dirname(dbPath), 0o700);
  }
  const db = new Database(dbPath);
  if (dbPath !== ":memory:") {
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch {}
  }

  db.run("PRAGMA journal_mode = WAL;");
  db.run("PRAGMA synchronous = NORMAL;");
  db.run(`
    CREATE TABLE IF NOT EXISTS kv (
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (namespace, key)
    );
  `);

  const stmtGet = db.query<{ value: string }, [string, string]>(
    "SELECT value FROM kv WHERE namespace = ?1 AND key = ?2",
  );
  const stmtSet = db.query<void, [string, string, string, number]>(
    "INSERT OR REPLACE INTO kv (namespace, key, value, updated_at) VALUES (?1, ?2, ?3, ?4)",
  );
  const stmtDelPrefix = db.query<void, [string, string]>(
    "DELETE FROM kv WHERE namespace = ?1 AND key LIKE ?2 ESCAPE '\\'",
  );

  const getKv = (ns: string, key: string): string | null => stmtGet.get(ns, key)?.value ?? null;
  const setKv = (ns: string, key: string, value: string): void => {
    stmtSet.run(ns, key, value, Date.now());
  };
  const escapeLikePrefix = (prefix: string): string =>
    prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  const delPrefix = (ns: string, prefix: string): void => {
    stmtDelPrefix.run(ns, `${escapeLikePrefix(prefix)}%`);
  };

  let catalogDoc: ConnectionCatalogDocumentType = (() => {
    const raw = getKv("catalog", "document");
    if (!raw) return EMPTY_CONNECTION_CATALOG_DOCUMENT;
    try {
      return decodeCatalog(raw);
    } catch {
      return EMPTY_CONNECTION_CATALOG_DOCUMENT;
    }
  })();

  // Hydrate profiles, credentials, and DPoP tokens from persisted ConnectionCatalogDocument
  const profiles = new Map<string, ConnectionProfile>();
  const credentials = new Map<string, ConnectionCredential>();
  const dpopTokens = new Map<string, TokenStore.RemoteDpopAccessToken>();

  const syncCatalogMaps = (doc: ConnectionCatalogDocumentType) => {
    profiles.clear();
    for (const p of doc.profiles) {
      profiles.set(p.connectionId, p);
    }
    credentials.clear();
    for (const c of doc.credentials) {
      credentials.set(c.connectionId, c.credential);
    }
    dpopTokens.clear();
    for (const t of doc.remoteDpopTokens ?? []) {
      dpopTokens.set(t.environmentId, t);
    }
  };
  syncCatalogMaps(catalogDoc);

  const saveCatalog = (next: ConnectionCatalogDocumentType) => {
    catalogDoc = next;
    syncCatalogMaps(next);
    try {
      setKv("catalog", "document", encodeCatalog(next));
    } catch {}
  };
  const shells = new Map<string, Persistence.CachedShellSnapshot>();
  const threads = new Map<string, OrchestrationV2ThreadDetailSnapshot>();
  const serverConfigs = new Map<string, ServerConfig>();
  const vcsRefs = new Map<string, VcsListRefsResult>();

  const targetStore = Persistence.ConnectionTargetStore.of({
    list: Effect.sync(() => catalogDoc.targets),
    listDisabled: Effect.sync(() => catalogDoc.disabledEnvironmentIds),
    listRemoved: Effect.sync(() => catalogDoc.removedEnvironmentIds ?? []),
    listPinned: Effect.sync(() => catalogDoc.pinnedEnvironmentIds),
    listLastConnectedRoutes: Effect.sync(() => lastConnectedRoutesFromCatalog(catalogDoc)),
  });

  const registrationStore = Persistence.ConnectionRegistrationStore.of({
    register: (registration, routes) =>
      Effect.sync(() => {
        saveCatalog(registerConnectionInCatalog(catalogDoc, registration, routes));
      }),
    setRoutes: (environmentId, routes) =>
      Effect.sync(() => {
        saveCatalog(setRoutesInCatalog(catalogDoc, environmentId, routes));
      }),
    remove: (environmentId, options) =>
      Effect.sync(() => {
        saveCatalog(removeConnectionFromCatalog(catalogDoc, environmentId, options));
      }),
    setEnabled: (environmentId, enabled) =>
      Effect.sync(() => {
        saveCatalog(setConnectionEnabledInCatalog(catalogDoc, environmentId, enabled));
      }),
    forgetRemoved: Effect.sync(() => {
      saveCatalog(forgetRemovedConnectionsInCatalog(catalogDoc));
    }),
    setPinned: (environmentId, pinned) =>
      Effect.sync(() => {
        saveCatalog(setConnectionPinnedInCatalog(catalogDoc, environmentId, pinned));
      }),
    setLastConnectedRoute: (environmentId, routeId) =>
      Effect.sync(() => {
        saveCatalog(setLastConnectedRouteInCatalog(catalogDoc, environmentId, routeId));
      }),
  });

  const profileStore = ProfileStore.make({
    get: (id) => Effect.sync(() => Option.fromNullishOr(profiles.get(id))),
    put: (profile) =>
      Effect.sync(() => {
        saveCatalog({
          ...catalogDoc,
          profiles: replaceCatalogValue(
            catalogDoc.profiles,
            (value) => value.connectionId,
            profile,
          ),
        });
      }),
    remove: (id) =>
      Effect.sync(() => {
        saveCatalog({
          ...catalogDoc,
          profiles: removeCatalogValue(catalogDoc.profiles, (value) => value.connectionId, id),
        });
      }),
  });

  const credentialStore = CredentialStore.make({
    get: (id) => Effect.sync(() => Option.fromNullishOr(credentials.get(id))),
    put: (id, cred) =>
      Effect.sync(() => {
        saveCatalog({
          ...catalogDoc,
          credentials: replaceCatalogValue(
            catalogDoc.credentials,
            (value) => value.connectionId,
            { connectionId: id, credential: cred },
          ),
        });
      }),
    remove: (id) =>
      Effect.sync(() => {
        saveCatalog({
          ...catalogDoc,
          credentials: removeCatalogValue(
            catalogDoc.credentials,
            (value) => value.connectionId,
            id,
          ),
        });
      }),
  });

  const remoteTokenStore = TokenStore.make({
    get: (id) => Effect.sync(() => Option.fromNullishOr(dpopTokens.get(id))),
    put: (token) =>
      Effect.sync(() => {
        saveCatalog({
          ...catalogDoc,
          remoteDpopTokens: replaceCatalogValue(
            catalogDoc.remoteDpopTokens,
            (value) => value.environmentId,
            token,
          ),
        });
      }),
    remove: (id) =>
      Effect.sync(() => {
        saveCatalog({
          ...catalogDoc,
          remoteDpopTokens: removeCatalogValue(
            catalogDoc.remoteDpopTokens,
            (value) => value.environmentId,
            id,
          ),
        });
      }),
  });

  const cacheStore = Persistence.EnvironmentCacheStore.of({
    loadShell: (envId) => Effect.sync(() => Option.fromNullishOr(shells.get(envId))),
    saveShell: (envId, snapshot, origin) =>
      Effect.sync(() => {
        shells.set(envId, { ...snapshot, origin });
      }),
    loadThread: (envId, threadId) =>
      Effect.sync(() => Option.fromNullishOr(threads.get(`${envId}:${threadId}`))),
    saveThread: (envId, snapshot) =>
      Effect.sync(() => {
        threads.set(`${envId}:${snapshot.projection.thread.id}`, snapshot);
      }),
    saveThreadIfNewer: (envId, snapshot, wanted) =>
      Effect.sync(() => {
        if (!wanted()) return false;
        const key = `${envId}:${snapshot.projection.thread.id}`;
        const existing = threads.get(key);
        if (existing && existing.snapshotSequence >= snapshot.snapshotSequence) {
          return false;
        }
        threads.set(key, snapshot);
        return true;
      }),
    removeThread: (envId, threadId) =>
      Effect.sync(() => {
        threads.delete(`${envId}:${threadId}`);
      }),
    loadServerConfig: (envId) => Effect.sync(() => Option.fromNullishOr(serverConfigs.get(envId))),
    saveServerConfig: (envId, config) =>
      Effect.sync(() => {
        serverConfigs.set(envId, config);
      }),
    loadVcsRefs: (envId, cwd) =>
      Effect.sync(() => Option.fromNullishOr(vcsRefs.get(`${envId}:${cwd}`))),
    saveVcsRefs: (envId, cwd, refs) =>
      Effect.sync(() => {
        vcsRefs.set(`${envId}:${cwd}`, refs);
      }),
    removeVcsRefs: (envId, cwd) =>
      Effect.sync(() => {
        vcsRefs.delete(`${envId}:${cwd}`);
      }),
    clearVcsRefs: (envId) =>
      Effect.sync(() => {
        for (const key of vcsRefs.keys()) {
          if (key.startsWith(`${envId}:`)) vcsRefs.delete(key);
        }
      }),
    clear: (envId) =>
      Effect.sync(() => {
        shells.delete(envId);
        serverConfigs.delete(envId);
        for (const key of threads.keys()) {
          if (key.startsWith(`${envId}:`)) threads.delete(key);
        }
        for (const key of vcsRefs.keys()) {
          if (key.startsWith(`${envId}:`)) vcsRefs.delete(key);
        }
        delPrefix("query", `${envId}:`);
      }),
  });

  const triageOutbox = ThreadTriageOutboxStore.of(
    makeThreadTriageOutboxStore((next) =>
      Effect.sync(() => {
        const current = getKv("triage", "outbox");
        const updated = next(current);
        if (updated !== null) {
          setKv("triage", "outbox", updated);
        }
      }),
    ),
  );

  const queryStore: NonNullable<typeof EnvironmentQueryStore.Service> = {
    load: (envId: EnvironmentId, key: string) =>
      Effect.sync(() => Option.fromNullishOr(getKv("query", `${envId}:${key}`))),
    save: (envId: EnvironmentId, key: string, payload: string) =>
      Effect.sync(() => {
        setKv("query", `${envId}:${key}`, payload);
      }),
  };

  const layerPrPerms = Layer.effect(
    PullRequestRoutingPermissions,
    makePullRequestRoutingPermissions({
      read: Effect.sync(() => {
        const raw = getKv("pr-routing", "permissions");
        if (!raw) return [];
        try {
          return decodePrPerms(raw);
        } catch {
          return [];
        }
      }),
      write: (perms) =>
        Effect.sync(() => {
          setKv("pr-routing", "permissions", encodePrPerms(perms));
        }),
    }),
  ).pipe(Layer.orDie);

  const layer = Layer.mergeAll(
    Layer.succeed(Persistence.ConnectionTargetStore, targetStore),
    Layer.succeed(Persistence.ConnectionRegistrationStore, registrationStore),
    Layer.succeed(ProfileStore.ConnectionProfileStore, profileStore),
    Layer.succeed(CredentialStore.ConnectionCredentialStore, credentialStore),
    Layer.succeed(TokenStore.RemoteDpopAccessTokenStore, remoteTokenStore),
    Layer.succeed(Persistence.EnvironmentCacheStore, cacheStore),
    Layer.succeed(ThreadTriageOutboxStore, triageOutbox),
    Layer.succeed(EnvironmentQueryStore, queryStore),
    layerPrPerms,
  );

  return {
    layer,
    close: () => {
      try {
        db.close();
      } catch {}
    },
  };
}
