import { initializeGT } from "gt-i18n";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  ClientCapabilities,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  Persistence,
  PlatformConnectionSource,
  ThreadTriageOutboxStore,
  makeThreadTriageOutboxStore,
  lastConnectedRoutesFromCatalog,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  forgetRemovedConnectionsInCatalog,
  setConnectionEnabledInCatalog,
  setConnectionPinnedInCatalog,
  setLastConnectedRouteInCatalog,
  setRoutesInCatalog,
  type ConnectionCatalogDocument,
} from "@t3tools/client-runtime/platform";
import {
  Connection,
  ConnectionBlockedError,
  Connectivity,
  CredentialStore,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
  ProfileStore,
  PullRequestRoutingPermissions,
  Wakeups,
  type ConnectionCredential,
  type ConnectionProfile,
  type PlatformConnectionRegistration,
} from "@t3tools/client-runtime/connection";
import { TokenStore } from "@t3tools/client-runtime/authorization";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";
import { EnvironmentQueryStore } from "@t3tools/client-runtime/state/query-persistence";
import {
  createEnvironmentShellAtoms,
  ShellSnapshotLoader,
  type EnvironmentShellState,
} from "@t3tools/client-runtime/state/shell";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import {
  type EnvironmentId,
  type OrchestrationV2ThreadDetailSnapshot,
  type ServerConfig,
  type VcsListRefsResult,
} from "@t3tools/contracts";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import * as Cause from "effect/Cause";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";
import { Atom, AtomRegistry } from "effect/reactivity";

interface LocalServerRuntime {
  readonly version: number;
  readonly pid: number;
  readonly host?: string;
  readonly port: number;
  readonly origin: string;
  readonly serverVersion?: string;
}

function readLocalServerRuntime(): LocalServerRuntime {
  const runtimePath = path.join(os.homedir(), ".t3", "userdata", "server-runtime.json");
  const raw = fs.readFileSync(runtimePath, "utf8");
  return JSON.parse(raw) as LocalServerRuntime;
}

function issueEphemeralSession(): { sessionId: string; token: string } {
  const proc = Bun.spawnSync(
    ["t3", "auth", "session", "issue", "--json", "--ttl", "2m", "--label", "t3tui-phase0-spike"],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) {
    throw new Error(`t3 auth session issue failed: ${proc.stderr.toString("utf8")}`);
  }
  const parsed = JSON.parse(proc.stdout.toString("utf8")) as { sessionId: string; token: string };
  if (!parsed.sessionId || !parsed.token) {
    throw new Error("Missing sessionId or token from t3 auth session issue");
  }
  return parsed;
}

function revokeEphemeralSession(sessionId: string): void {
  Bun.spawnSync(["t3", "auth", "session", "revoke", sessionId], {
    stdout: "pipe",
    stderr: "pipe",
  });
}

function makeInMemoryStorageLayer() {
  let doc: ConnectionCatalogDocument = EMPTY_CONNECTION_CATALOG_DOCUMENT;
  const profiles = new Map<string, ConnectionProfile>();
  const credentials = new Map<string, ConnectionCredential>();
  const dpopTokens = new Map<string, TokenStore.RemoteDpopAccessToken>();
  const shells = new Map<string, Persistence.CachedShellSnapshot>();
  const threads = new Map<string, OrchestrationV2ThreadDetailSnapshot>();
  const configs = new Map<string, ServerConfig>();
  const vcsRefs = new Map<string, VcsListRefsResult>();
  const queries = new Map<string, string>();

  const targetStore = Persistence.ConnectionTargetStore.of({
    list: Effect.sync(() => doc.targets),
    listDisabled: Effect.sync(() => doc.disabledEnvironmentIds),
    listRemoved: Effect.sync(() => doc.removedEnvironmentIds ?? []),
    listPinned: Effect.sync(() => doc.pinnedEnvironmentIds),
    listLastConnectedRoutes: Effect.sync(() => lastConnectedRoutesFromCatalog(doc)),
  });

  const registrationStore = Persistence.ConnectionRegistrationStore.of({
    register: (registration, routes) =>
      Effect.sync(() => {
        doc = registerConnectionInCatalog(doc, registration, routes);
        if (registration._tag === "BearerConnectionRegistration") {
          profiles.set(registration.profile.connectionId, registration.profile);
          credentials.set(registration.profile.connectionId, registration.credential);
        } else if (registration._tag === "SshConnectionRegistration") {
          profiles.set(registration.profile.connectionId, registration.profile);
        }
      }),
    setRoutes: (environmentId, routes) =>
      Effect.sync(() => {
        doc = setRoutesInCatalog(doc, environmentId, routes);
      }),
    remove: (environmentId, options) =>
      Effect.sync(() => {
        doc = removeConnectionFromCatalog(doc, environmentId, options);
      }),
    setEnabled: (environmentId, enabled) =>
      Effect.sync(() => {
        doc = setConnectionEnabledInCatalog(doc, environmentId, enabled);
      }),
    forgetRemoved: Effect.sync(() => {
      doc = forgetRemovedConnectionsInCatalog(doc);
    }),
    setPinned: (environmentId, pinned) =>
      Effect.sync(() => {
        doc = setConnectionPinnedInCatalog(doc, environmentId, pinned);
      }),
    setLastConnectedRoute: (environmentId, routeId) =>
      Effect.sync(() => {
        doc = setLastConnectedRouteInCatalog(doc, environmentId, routeId);
      }),
  });

  const profileStore = ProfileStore.make({
    get: (id) => Effect.sync(() => Option.fromNullishOr(profiles.get(id))),
    put: (profile) =>
      Effect.sync(() => {
        profiles.set(profile.connectionId, profile);
      }),
    remove: (id) =>
      Effect.sync(() => {
        profiles.delete(id);
      }),
  });

  const credentialStore = CredentialStore.make({
    get: (id) => Effect.sync(() => Option.fromNullishOr(credentials.get(id))),
    put: (id, cred) =>
      Effect.sync(() => {
        credentials.set(id, cred);
      }),
    remove: (id) =>
      Effect.sync(() => {
        credentials.delete(id);
      }),
  });

  const remoteTokenStore = TokenStore.make({
    get: (id) => Effect.sync(() => Option.fromNullishOr(dpopTokens.get(id))),
    put: (tok) =>
      Effect.sync(() => {
        dpopTokens.set(tok.environmentId, tok);
      }),
    remove: (id) =>
      Effect.sync(() => {
        dpopTokens.delete(id);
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
        threads.set(`${envId}:${snapshot.projection.thread.id}`, snapshot);
        return true;
      }),
    removeThread: (envId, threadId) =>
      Effect.sync(() => {
        threads.delete(`${envId}:${threadId}`);
      }),
    loadServerConfig: (envId) => Effect.sync(() => Option.fromNullishOr(configs.get(envId))),
    saveServerConfig: (envId, config) =>
      Effect.sync(() => {
        configs.set(envId, config);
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
        for (const k of vcsRefs.keys()) {
          if (k.startsWith(`${envId}:`)) vcsRefs.delete(k);
        }
      }),
    clear: (envId) =>
      Effect.sync(() => {
        shells.delete(envId);
        configs.delete(envId);
      }),
  });

  let triageRaw: string | null = null;
  const triageOutbox = ThreadTriageOutboxStore.of(
    makeThreadTriageOutboxStore((next) =>
      Effect.sync(() => {
        const updated = next(triageRaw);
        if (updated !== null) triageRaw = updated;
      }),
    ),
  );

  const queryStore: NonNullable<typeof EnvironmentQueryStore.Service> = {
    load: (envId, key) => Effect.sync(() => Option.fromNullishOr(queries.get(`${envId}:${key}`))),
    save: (envId, key, payload) =>
      Effect.sync(() => {
        queries.set(`${envId}:${key}`, payload);
      }),
  };

  return Layer.mergeAll(
    Layer.succeed(Persistence.ConnectionTargetStore, targetStore),
    Layer.succeed(Persistence.ConnectionRegistrationStore, registrationStore),
    Layer.succeed(ProfileStore.ConnectionProfileStore, profileStore),
    Layer.succeed(CredentialStore.ConnectionCredentialStore, credentialStore),
    Layer.succeed(TokenStore.RemoteDpopAccessTokenStore, remoteTokenStore),
    Layer.succeed(Persistence.EnvironmentCacheStore, cacheStore),
    Layer.succeed(ThreadTriageOutboxStore, triageOutbox),
    Layer.succeed(EnvironmentQueryStore, queryStore),
    Layer.succeed(PullRequestRoutingPermissions, PullRequestRoutingPermissions.defaultValue()),
  );
}

async function main() {
  await initializeGT({
    defaultLocale: "en",
    locales: ["en"],
    loadTranslations: async () => ({}),
  });
  console.log("[spike] Reading local ~/.t3/userdata/server-runtime.json...");
  const runtimeInfo = readLocalServerRuntime();
  console.log(
    `[spike] Discovered local T3 server: origin=${runtimeInfo.origin} pid=${runtimeInfo.pid} version=${runtimeInfo.serverVersion ?? "unknown"}`,
  );

  const session = issueEphemeralSession();
  console.log(`[spike] Issued ephemeral local bearer session: ${session.sessionId}`);

  try {
    const httpBaseUrl = runtimeInfo.origin;
    const wsBaseUrl = httpBaseUrl.replace(/^http/, "ws");

    const layerHttpClient = layerRemoteHttpClient(globalThis.fetch);
    const layerCrypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
      Layer.provideMerge(SecureRandom.layerWebCrypto),
    );
    const layerDpopSigner = DpopProof.layerSigner({
      keyStore: "indexed-db",
      loadOrCreateKey: Effect.tryPromise({
        try: async () => {
          const pair = (await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
          )) as CryptoKeyPair;
          const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
          return {
            publicJwk: {
              kty: "EC" as const,
              crv: "P-256" as const,
              x: jwk.x!,
              y: jwk.y!,
            },
            sign: (signingInput: Uint8Array) =>
              Effect.tryPromise({
                try: async () => {
                  const sig = await crypto.subtle.sign(
                    { name: "ECDSA", hash: "SHA-256" },
                    pair.privateKey,
                    signingInput as BufferSource,
                  );
                  return new Uint8Array(sig);
                },
                catch: (cause) =>
                  new DpopProof.DpopProofError({ message: "DPoP signing failed", cause }),
              }),
          };
        },
        catch: (cause) => cause as never,
      }),
    });
    const layerBase = Layer.mergeAll(
      layerHttpClient,
      layerCrypto,
      Socket.layerWebSocketConstructorGlobal,
      ManagedRelay.layer({ relayUrl: "http://relay.invalid", clientId: RelayWebClientId }).pipe(
        Layer.provideMerge(layerDpopSigner),
        Layer.provide(Layer.mergeAll(layerHttpClient, layerCrypto)),
      ),
    );

    const layerCapabilities = Layer.mergeAll(
      Layer.succeed(ClientCapabilities.ClientPresentation, {
        metadata: {
          label: "t3tui-spike",
          deviceType: "desktop",
          os: process.platform,
        },
      }),
      Layer.succeed(ClientCapabilities.CloudSession, {
        identity: Effect.succeedNone,
        clerkToken: Effect.fail(
          new ConnectionBlockedError({
            reason: "authentication",
            detail: "Cloud session disabled in Phase 0 spike",
          }),
        ),
      }),
      Layer.succeed(ClientCapabilities.RelayDeviceIdentity, {
        deviceId: Effect.succeedNone,
      }),
      Layer.succeed(ClientCapabilities.PrimaryEnvironmentAuth, {
        bearerToken: Effect.succeed(Option.some(session.token)),
      }),
      Layer.succeed(ClientCapabilities.SshEnvironmentGateway, {
        provision: () =>
          Effect.fail(new ConnectionBlockedError({ reason: "unsupported", detail: "spike" })),
        prepare: () =>
          Effect.fail(new ConnectionBlockedError({ reason: "unsupported", detail: "spike" })),
        disconnect: () => Effect.void,
      }),
    );

    const layerPlatformSource = Layer.effect(
      PlatformConnectionSource.PlatformConnectionSource,
      Effect.gen(function* () {
        const descriptor = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl });
        const registration: PlatformConnectionRegistration = new PrimaryConnectionRegistration({
          target: new PrimaryConnectionTarget({
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            httpBaseUrl,
            wsBaseUrl,
          }),
        });
        console.log(
          `[spike] Descriptor fetched: environmentId=${descriptor.environmentId} label="${descriptor.label}"`,
        );
        return PlatformConnectionSource.PlatformConnectionSource.of({
          registrations: Stream.succeed([registration]),
        });
      }),
    );

    const layerPlatform = Layer.mergeAll(
      makeInMemoryStorageLayer(),
      Connectivity.layer({
        status: Effect.succeed("online"),
        changes: Stream.empty,
      }),
      Wakeups.layer({ changes: Stream.empty }),
      layerCapabilities,
      layerPlatformSource,
    ).pipe(Layer.provide(layerBase));

    const layerSnapshotLoader = Layer.mergeAll(
      BoundedThreadSnapshotLoader.layer,
      ShellSnapshotLoader.layer,
      ThreadHistoryController.layer,
      PullRequestDiffLoader.layer,
      Layer.succeed(ClientCapabilities.TimelineHistoryGaps, true),
    );

    const layerApp = ClientState.layer().pipe(
      Layer.provideMerge(layerSnapshotLoader),
      Layer.provideMerge(
        Connection.layerWithOptions({
          keybindingsOverridesOnly: true,
          sparseSettings: true,
          usageLimitSources: true,
          providerCatalogsOnDemand: true,
          providerCatalogDigests: true,
          providerStatusDeltas: true,
          modelCapabilityProfiles: true,
          pingInterval: "10 seconds",
        }),
      ),
      Layer.provideMerge(Layer.mergeAll(layerBase, layerPlatform)),
    );

    const atomRuntime = Atom.runtime(layerApp);
    const registry = AtomRegistry.make();

    const catalogAtoms = createEnvironmentCatalogAtoms(atomRuntime);
    const shellAtoms = createEnvironmentShellAtoms(atomRuntime);
    const sessionAtoms = createEnvironmentSessionAtoms(atomRuntime);
    const serverAtoms = createServerEnvironmentAtoms(atomRuntime, {
      initialConfigValueAtom: sessionAtoms.initialConfigValueAtom,
      omitRefreshedProviders: true,
    });

    let envId: EnvironmentId | null = null;
    let shellSub: (() => void) | null = null;
    let configSub: (() => void) | null = null;
    const state = {
      config: null as ServerConfig | null,
      shell: null as EnvironmentShellState | null,
    };

    const catalogSub = registry.subscribe(
      catalogAtoms.catalogAtom,
      (res) => {
        if (res._tag === "Failure") {
          console.error("[spike] catalogAtom FAILURE:", res.cause);
          return;
        }
        if (res._tag !== "Success") {
          console.log(`[spike] catalogAtom state: ${res._tag} waiting=${res.waiting}`);
          return;
        }
        const catalog = res.value;
        console.log(`[spike] catalogAtom Success: isReady=${catalog.isReady} entries=${catalog.entries.size}`);
        if (!catalog.isReady || catalog.entries.size === 0) return;
        const first = [...catalog.entries.keys()][0]!;
        if (envId !== first) {
          envId = first;
          console.log(`[spike] Catalog ready with ${catalog.entries.size} env(s): ${first}`);
          registry.subscribe(
            catalogAtoms.stateAtom(first),
            (st) => {
              if (st._tag === "Failure") {
                console.error(`[spike] connState FAILURE:\n${Cause.pretty(st.cause)}`);
              } else {
                console.log(`[spike] connState:`, JSON.stringify(st));
              }
            },
            { immediate: true },
          );
          shellSub = registry.subscribe(
            shellAtoms.stateValueAtom(first),
            (st) => {
              console.log(`[spike] shell status=${st.status} hasSnap=${Option.isSome(st.snapshot)} err=${Option.getOrNull(st.error)?.message ?? "none"}`);
              state.shell = st;
            },
            { immediate: true },
          );
          configSub = registry.subscribe(
            serverAtoms.configValueAtom(first),
            (cfg) => {
              if (cfg) {
                console.log(`[spike] serverConfig arrived! providers=${cfg.providers.length}`);
                state.config = cfg;
              }
            },
            { immediate: true },
          );
        }
      },
      { immediate: true },
    );

    const deadline = Date.now() + 6_000;
    while (Date.now() < deadline) {
      if (state.config && state.shell && Option.isSome(state.shell.snapshot)) {
        break;
      }
      await Bun.sleep(100);
    }

    if (!state.config) {
      throw new Error("Timed out waiting for ServerConfig from live T3 Code server");
    }
    if (!state.shell || Option.isNone(state.shell.snapshot)) {
      throw new Error(
        `Timed out waiting for ShellSnapshot (status=${state.shell?.status ?? "none"}, error=${
          state.shell ? Option.getOrNull(state.shell.error)?.message : "none"
        })`,
      );
    }

    const snap = state.shell.snapshot.value;
    console.log(
      `[spike] PASS: Received live ServerConfig (providers=${state.config.providers.length}, cwd=${state.config.cwd})`,
    );
    console.log(
      `[spike] PASS: Received live ShellSnapshot (projects=${snap.projects.length}, threads=${snap.threads.length}, seq=${snap.snapshotSequence})`,
    );
    const sampleProjects = snap.projects.slice(0, 5).map((p) => p.title);
    const sampleThreads = snap.threads.slice(0, 5).map((t) => `${t.title} [${t.status}]`);
    console.log(`[spike] Sample projects: ${JSON.stringify(sampleProjects)}`);
    console.log(`[spike] Sample threads: ${JSON.stringify(sampleThreads)}`);

    (shellSub as (() => void) | null)?.();
    (configSub as (() => void) | null)?.();
    catalogSub();
    await registry.dispose();
    console.log("[spike] Cleanly disposed AtomRegistry.");
  } finally {
    revokeEphemeralSession(session.sessionId);
    console.log(`[spike] Revoked ephemeral session ${session.sessionId}.`);
  }
}

main().catch((err) => {
  console.error("[spike] FAILED:", err);
  process.exit(1);
});
