import fs from "node:fs";
import { initializeGT } from "gt-i18n";

import {
  ClientCapabilities,
  PlatformConnectionSource,
} from "@t3tools/client-runtime/platform";
import {
  AVAILABLE_CONNECTION_STATE,
  Connection,
  ConnectionBlockedError,
  ConnectionOnboarding,
  Connectivity,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
  Wakeups,
  type PlatformConnectionRegistration,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { createProviderWorkspaceSnapshotRefreshAtomFamily } from "@t3tools/client-runtime/providerSkills";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { createAuthEnvironmentAtoms } from "@t3tools/client-runtime/state/auth";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";
import { createFilesystemEnvironmentAtoms } from "@t3tools/client-runtime/state/filesystem";
import { createGitEnvironmentAtoms } from "@t3tools/client-runtime/state/git";
import { createIssueEnvironmentAtoms } from "@t3tools/client-runtime/state/issues";
import { createIssueTrackerEnvironmentAtoms } from "@t3tools/client-runtime/state/issue-trackers";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import {
  createPeerLinkEnvironmentAtoms,
  createThreadHandoffEnvironmentAtoms,
} from "@t3tools/client-runtime/state/peerLinks";
import { createPreviewEnvironmentAtoms } from "@t3tools/client-runtime/state/preview";
import {
  createEnvironmentProjectAtoms,
  createProjectEnvironmentAtoms,
} from "@t3tools/client-runtime/state/projects";
import {
  createEnvironmentRpcQueryAtomFamily,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  PullRequestDiffLoader,
  createPullRequestEnvironmentAtoms,
} from "@t3tools/client-runtime/state/pull-requests";
import { createReviewEnvironmentAtoms } from "@t3tools/client-runtime/state/review";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import {
  ShellSnapshotLoader,
  createEnvironmentShellAtoms,
  createShellEnvironmentAtoms,
  type EnvironmentShellState,
} from "@t3tools/client-runtime/state/shell";
import { createSourceControlEnvironmentAtoms } from "@t3tools/client-runtime/state/source-control";
import { createTerminalEnvironmentAtoms } from "@t3tools/client-runtime/state/terminal";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadStateAtoms,
  createOlderSettledThreadAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
} from "@t3tools/client-runtime/state/threads";
import {
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type ServerConfig,
  WS_METHODS,
} from "@t3tools/contracts";
import { createVcsEnvironmentAtoms } from "@t3tools/client-runtime/state/vcs";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  discoverPrimaryServer,
  resolvePrimaryBearerToken,
  type DiscoveredServerTarget,
} from "./discovery.ts";
import { getDpopKeyPath, writeFileAtomicSecure } from "./paths.ts";
import { createTuiStorage } from "./storage.ts";

let gtInitialized = false;

export async function ensureGtInitialized(): Promise<void> {
  if (gtInitialized) return;
  await initializeGT({
    defaultLocale: "en",
    locales: ["en"],
    loadTranslations: async () => ({}),
  });
  gtInitialized = true;
}

async function loadOrCreatePersistentDpopKey(): Promise<DpopProof.DpopProofKey> {
  const keyPath = getDpopKeyPath();
  let privateKey: CryptoKey;
  let publicJwk: { kty: "EC"; crv: "P-256"; x: string; y: string };

  if (fs.existsSync(keyPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(keyPath, "utf8")) as {
        privateJwk: JsonWebKey;
        publicJwk: { kty: "EC"; crv: "P-256"; x: string; y: string };
      };
      privateKey = await crypto.subtle.importKey(
        "jwk",
        saved.privateJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign"],
      );
      publicJwk = saved.publicJwk;
      return makeDpopKeyObject(privateKey, publicJwk);
    } catch {}
  }

  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const privJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const pubJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  publicJwk = {
    kty: "EC",
    crv: "P-256",
    x: pubJwk.x!,
    y: pubJwk.y!,
  };
  writeFileAtomicSecure(keyPath, JSON.stringify({ privateJwk: privJwk, publicJwk }), 0o600);
  return makeDpopKeyObject(pair.privateKey, publicJwk);
}

function makeDpopKeyObject(
  privateKey: CryptoKey,
  publicJwk: { kty: "EC"; crv: "P-256"; x: string; y: string },
): DpopProof.DpopProofKey {
  return {
    publicJwk,
    sign: (signingInput: Uint8Array) =>
      Effect.tryPromise({
        try: async () => {
          const sig = await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            privateKey,
            signingInput as BufferSource,
          );
          return new Uint8Array(sig);
        },
        catch: (cause) =>
          new DpopProof.DpopProofError({ message: "DPoP signing failed", cause }),
      }),
  };
}

export interface CreateT3RuntimeOptions {
  readonly url?: string;
  readonly token?: string;
  readonly pairingToken?: string;
  readonly dbPath?: string;
}

export async function createT3ClientRuntime(options: CreateT3RuntimeOptions = {}) {
  await ensureGtInitialized();

  const discovered: DiscoveredServerTarget | null = discoverPrimaryServer({ url: options.url });
  const initialToken = discovered
    ? await resolvePrimaryBearerToken(discovered, {
        token: options.token,
        pairingToken: options.pairingToken,
      })
    : null;

  const storage = createTuiStorage(options.dbPath);

  let wakeupEmitter: ((reason: Wakeups.ConnectionWakeup) => void) | null = null;

  const layerWakeups = Layer.effect(
    Wakeups.ConnectionWakeups,
    Effect.sync(() =>
      Wakeups.ConnectionWakeups.of({
        changes: Stream.callback<Wakeups.ConnectionWakeup>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              wakeupEmitter = (reason) => {
                Queue.offerUnsafe(queue, reason);
              };
            }),
            () =>
              Effect.sync(() => {
                wakeupEmitter = null;
              }),
          ),
        ),
      }),
    ),
  );

  const layerHttpClient = layerRemoteHttpClient(globalThis.fetch);
  const layerCrypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
    Layer.provideMerge(SecureRandom.layerWebCrypto),
  );
  const layerDpopSigner = DpopProof.layerSigner({
    keyStore: "indexed-db",
    loadOrCreateKey: Effect.tryPromise({
      try: loadOrCreatePersistentDpopKey,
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
        label: "t3pane",
        deviceType: "desktop",
        os: process.platform,
      },
    }),
    Layer.succeed(ClientCapabilities.CloudSession, {
      identity: Effect.succeedNone,
      clerkToken: Effect.fail(
        new ConnectionBlockedError({
          reason: "authentication",
          detail: "T3 Connect cloud session not configured in t3pane.",
        }),
      ),
    }),
    Layer.succeed(ClientCapabilities.RelayDeviceIdentity, {
      deviceId: Effect.succeedNone,
    }),
    Layer.succeed(ClientCapabilities.PrimaryEnvironmentAuth, {
      bearerToken: Effect.tryPromise({
        try: async () => {
          if (initialToken) return initialToken;
          if (!discovered) return null;
          return resolvePrimaryBearerToken(discovered, {
            token: options.token,
            pairingToken: options.pairingToken,
          });
        },
        catch: () =>
          new ConnectionBlockedError({
            reason: "authentication",
            detail: "Could not resolve bearer token for local T3 Code server.",
          }),
      }).pipe(Effect.map(Option.fromNullishOr)),
    }),
    Layer.succeed(ClientCapabilities.SshEnvironmentGateway, {
      provision: () =>
        Effect.fail(
          new ConnectionBlockedError({
            reason: "unsupported",
            detail: "Provision SSH environments via `t3` CLI or Desktop.",
          }),
        ),
      prepare: () =>
        Effect.fail(
          new ConnectionBlockedError({
            reason: "unsupported",
            detail: "SSH tunneling is handled by external SSH tunnels in t3pane.",
          }),
        ),
      disconnect: () => Effect.void,
    }),
  );

  const layerPlatformSource = Layer.effect(
    PlatformConnectionSource.PlatformConnectionSource,
    Effect.gen(function* () {
      if (!discovered) {
        return PlatformConnectionSource.PlatformConnectionSource.of({
          registrations: Stream.succeed([]),
        });
      }
      const descriptor = yield* fetchRemoteEnvironmentDescriptor({
        httpBaseUrl: discovered.httpBaseUrl,
      }).pipe(Effect.option);
      if (Option.isNone(descriptor)) {
        return PlatformConnectionSource.PlatformConnectionSource.of({
          registrations: Stream.succeed([]),
        });
      }
      const reg: PlatformConnectionRegistration = new PrimaryConnectionRegistration({
        target: new PrimaryConnectionTarget({
          environmentId: descriptor.value.environmentId,
          label: descriptor.value.label,
          httpBaseUrl: discovered.httpBaseUrl,
          wsBaseUrl: discovered.wsBaseUrl,
        }),
      });
      return PlatformConnectionSource.PlatformConnectionSource.of({
        registrations: Stream.succeed([reg]),
      });
    }),
  );

  const layerPlatform = Layer.mergeAll(
    storage.layer,
    Connectivity.layer({
      status: Effect.succeed("online"),
      changes: Stream.empty,
    }),
    layerWakeups,
    layerCapabilities,
    layerPlatformSource,
  ).pipe(Layer.provide(layerBase));

  const serverConfigOptions = {
    keybindingsOverridesOnly: true,
    sparseSettings: true,
    environmentThemes: true,
    usageLimitSources: true,
    hostPressure: true,
    usageLimitsCommand: true,
    providerCatalogsOnDemand: true,
    providerCatalogDigests: true,
    providerStatusDeltas: true,
    modelCapabilityProfiles: true,
  } as const;

  const layerSnapshotLoader = Layer.mergeAll(
    BoundedThreadSnapshotLoader.layer,
    ShellSnapshotLoader.layer,
    ThreadHistoryController.layer,
    PullRequestDiffLoader.layer,
    Layer.succeed(ClientCapabilities.TimelineHistoryGaps, true),
  );

  const layerApp = ClientState.layer(serverConfigOptions).pipe(
    Layer.provideMerge(layerSnapshotLoader),
    Layer.provideMerge(
      Connection.layerWithOptions({
        ...serverConfigOptions,
        pingInterval: "10 seconds",
      }),
    ),
    Layer.provideMerge(Layer.mergeAll(layerBase, layerPlatform)),
  );

  const atomRuntime = Atom.runtime(layerApp);
  const registry = AtomRegistry.make();

  // Instantiate all upstream domain atom families once on the single shared AtomRuntime!
  const catalog = createEnvironmentCatalogAtoms(atomRuntime);
  const session = createEnvironmentSessionAtoms(atomRuntime);
  const server = createServerEnvironmentAtoms(atomRuntime, {
    initialConfigValueAtom: session.initialConfigValueAtom,
    omitRefreshedProviders: true,
  });
  const providerWorkspaceSnapshotRefresh = createProviderWorkspaceSnapshotRefreshAtomFamily({
    providers: server.providersValueAtom,
    refreshProviders: server.refreshProviders,
  });
  const shell = createEnvironmentShellAtoms(atomRuntime);
  const shellCommands = createShellEnvironmentAtoms(atomRuntime);
  const environmentSnapshotAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => Option.getOrNull(get(shell.stateValueAtom(environmentId)).snapshot)),
  );
  const environmentProjects = createEnvironmentProjectAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    snapshotAtom: environmentSnapshotAtom,
    serverConfigValueAtom: server.configValueAtom,
  });
  const projects = createProjectEnvironmentAtoms(atomRuntime, {
    projectAtom: environmentProjects.projectAtom,
  });
  const projectContentSearch = createEnvironmentRpcQueryAtomFamily(atomRuntime, {
    label: "environment-data:projects:search-contents",
    tag: WS_METHODS.projectsSearchContents,
    staleTimeMs: 5_000,
  });
  const threadFamilies = createThreadFamilyAtoms(atomRuntime, shell.stateAtom);
  const olderSettledThreads = createOlderSettledThreadAtoms(atomRuntime, shell.stateAtom);
  const threads = createEnvironmentThreadStateAtoms(atomRuntime);
  const threadDetails = createEnvironmentThreadDetailAtoms(threads.stateAtom);
  const threadCommands = createThreadEnvironmentAtoms(
    atomRuntime,
    threadFamilies.snapshotAtom,
    shell.commandHistoryAtom,
  );
  const orchestration = createOrchestrationEnvironmentAtoms(atomRuntime, {
    shellState: shell.stateValueAtom,
  });
  const git = createGitEnvironmentAtoms(atomRuntime);
  const vcs = createVcsEnvironmentAtoms(atomRuntime);
  const filesystem = createFilesystemEnvironmentAtoms(atomRuntime);
  const pullRequests = createPullRequestEnvironmentAtoms(atomRuntime);
  const issues = createIssueEnvironmentAtoms(atomRuntime);
  const issueTrackers = createIssueTrackerEnvironmentAtoms(atomRuntime);
  const sourceControl = createSourceControlEnvironmentAtoms(atomRuntime);
  const terminal = createTerminalEnvironmentAtoms(atomRuntime);
  const preview = createPreviewEnvironmentAtoms(atomRuntime);
  const peerLinks = createPeerLinkEnvironmentAtoms(atomRuntime);
  const handoff = createThreadHandoffEnvironmentAtoms(atomRuntime);
  const auth = createAuthEnvironmentAtoms(atomRuntime);
  const review = createReviewEnvironmentAtoms(atomRuntime);
  const pairRemoteEnvironment = createRuntimeCommand(atomRuntime, {
    label: "environment-catalog:pair-remote",
    execute: (input: ConnectionOnboarding.PairingConnectionInput) =>
      ConnectionOnboarding.ConnectionOnboarding.pipe(
        Effect.flatMap((onboarding) => onboarding.registerPairing(input)),
      ),
  });

  // Reactive multi-environment aggregation atoms (subscribes dynamically to every enabled env)
  const allShellSnapshotsAtom = Atom.make((get) => {
    const cat = get(catalog.catalogValueAtom);
    const out = new Map<EnvironmentId, OrchestrationV2ShellSnapshot>();
    for (const [envId, entry] of cat.entries) {
      if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
      const state = get(shell.stateValueAtom(envId));
      const snap = Option.getOrNull(state.snapshot);
      if (snap) out.set(envId, snap);
    }
    return out;
  }).pipe(Atom.withLabel("t3pane:all-shell-snapshots"));

  const allServerConfigsAtom = Atom.make((get) => {
    const cat = get(catalog.catalogValueAtom);
    const out = new Map<EnvironmentId, ServerConfig>();
    for (const [envId, entry] of cat.entries) {
      if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
      const cfg = get(server.configValueAtom(envId));
      if (cfg) out.set(envId, cfg);
    }
    return out;
  }).pipe(Atom.withLabel("t3pane:all-server-configs"));

  const allConnectionStatesAtom = Atom.make((get) => {
    const cat = get(catalog.catalogValueAtom);
    const out = new Map<EnvironmentId, SupervisorConnectionState>();
    for (const [envId, entry] of cat.entries) {
      if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
      const res = get(catalog.stateAtom(envId));
      out.set(envId, AsyncResult.isSuccess(res) ? res.value : AVAILABLE_CONNECTION_STATE);
    }
    return out;
  }).pipe(Atom.withLabel("t3pane:all-connection-states"));

  let previousShellSnapshotStatuses: ReadonlyMap<
    EnvironmentId,
    EnvironmentShellState["status"]
  > = new Map();
  const allShellSnapshotStatusesAtom = Atom.make((get) => {
    const cat = get(catalog.catalogValueAtom);
    const out = new Map<EnvironmentId, EnvironmentShellState["status"]>();
    for (const [envId, entry] of cat.entries) {
      if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
      out.set(envId, get(shell.stateValueAtom(envId)).status);
    }
    if (out.size === previousShellSnapshotStatuses.size) {
      let same = true;
      for (const [envId, status] of out) {
        if (previousShellSnapshotStatuses.get(envId) !== status) {
          same = false;
          break;
        }
      }
      if (same) return previousShellSnapshotStatuses;
    }
    previousShellSnapshotStatuses = out;
    return out;
  }).pipe(Atom.withLabel("t3pane:all-shell-snapshot-statuses"));

  return {
    discovered,
    hasAuth: Boolean(initialToken),
    atomRuntime,
    registry,
    atoms: {
      catalog,
      pairRemoteEnvironment,
      allShellSnapshotsAtom,
      allShellSnapshotStatusesAtom,
      allServerConfigsAtom,
      allConnectionStatesAtom,
      session,
      server,
      providerWorkspaceSnapshotRefresh,
      shell,
      shellCommands,
      environmentProjects,
      projects,
      projectContentSearch,
      threadFamilies,
      olderSettledThreads,
      threads,
      threadDetails,
      threadCommands,
      orchestration,
      git,
      vcs,
      filesystem,
      pullRequests,
      issues,
      issueTrackers,
      sourceControl,
      terminal,
      preview,
      peerLinks,
      handoff,
      auth,
      review,
    },
    notifyWakeup(reason: Wakeups.ConnectionWakeup) {
      wakeupEmitter?.(reason);
    },
    async dispose() {
      await registry.dispose();
      storage.close();
    },
  };
}

export type T3ClientRuntime = Awaited<ReturnType<typeof createT3ClientRuntime>>;
