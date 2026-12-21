import {
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { ProviderWorkspaceSnapshotRefreshState } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { ThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ExecutionEnvironmentCapabilities,
  type ExecutionEnvironmentDescriptor,
  type ExecutionEnvironmentPlatform,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type ServerAuthDescriptor,
  type ServerConfig,
  type ServerObservability,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { T3ClientRuntime } from "../../src/runtime/clientRuntime.ts";

export const DEFAULT_TEST_ISO = "2026-12-20T12:00:00.000Z";
export const DEFAULT_TEST_ENV_ID = EnvironmentId.make("env-local");
export const DEFAULT_TEST_PROJECT_ID = ProjectId.make("proj-1");
export const DEFAULT_TEST_PROVIDER_ID = ProviderInstanceId.make("antigravity");

/**
 * Creates a schema-valid `AtomCommand` (`{ label, run }`) matching `createRuntimeCommand`.
 * The optional `execute` callback may return either an `Effect` or a plain synchronous value.
 */
export function makeRuntimeCommand<W = unknown, A = undefined, E = never>(
  label: string,
  execute?: (input: W, registry: AtomRegistry.AtomRegistry) => Effect.Effect<A, E> | A,
): AtomCommand<W, A, E> {
  return {
    label,
    run: (registry, input) =>
      Effect.suspend(() => {
        if (!execute) {
          return Effect.succeed(undefined as A);
        }
        const result = execute(input, registry);
        return Effect.isEffect(result) ? (result as Effect.Effect<A, E>) : Effect.succeed(result);
      }),
  };
}

export function makeServerProviderModel(
  overrides: Partial<ServerProviderModel> = {},
): ServerProviderModel {
  return {
    slug: "gemini-4-neon",
    name: "Gemini Neon",
    isCustom: false,
    capabilities: null,
    ...overrides,
  };
}

export function makeServerProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: DEFAULT_TEST_PROVIDER_ID,
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: DEFAULT_TEST_ISO,
    models: [makeServerProviderModel()],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

export interface MakeServerConfigOverrides
  extends Omit<Partial<ServerConfig>, "environment" | "settings" | "auth" | "observability"> {
  readonly environment?: Partial<
    Omit<ExecutionEnvironmentDescriptor, "platform" | "capabilities">
  > & {
    readonly platform?: Partial<ExecutionEnvironmentPlatform>;
    readonly capabilities?: Partial<ExecutionEnvironmentCapabilities>;
  };
  readonly settings?: Partial<ServerConfig["settings"]>;
  readonly auth?: Partial<ServerAuthDescriptor>;
  readonly observability?: Partial<ServerObservability>;
}

export function makeServerConfig(overrides: MakeServerConfigOverrides = {}): ServerConfig {
  const {
    environment: envOverrides,
    settings: settingsOverrides,
    auth: authOverrides,
    observability: obsOverrides,
    ...rest
  } = overrides;

  const platform: ExecutionEnvironmentPlatform = {
    os: "darwin",
    arch: "arm64",
    ...envOverrides?.platform,
  };

  const capabilities: ExecutionEnvironmentCapabilities = {
    repositoryIdentity: true,
    threadForceStop: true,
    threadSnooze: true,
    threadVisitedTracking: true,
    threadPinning: true,
    threadPullRequests: true,
    threadStop: true,
    ...envOverrides?.capabilities,
  };

  const environment: ExecutionEnvironmentDescriptor = {
    environmentId: DEFAULT_TEST_ENV_ID,
    label: "Local",
    serverVersion: "1.0.0",
    ...envOverrides,
    platform,
    capabilities,
  };

  const auth: ServerAuthDescriptor = {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3_session",
    ...authOverrides,
  };

  const observability: ServerObservability = {
    logsDirectoryPath: "/tmp/t3-logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
    ...obsOverrides,
  };

  return {
    environment,
    auth,
    cwd: "/workspace/t3pane",
    keybindingsConfigPath: "/tmp/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      ...settingsOverrides,
    },
    environmentThemes: [],
    ...rest,
  };
}

export function makeProjectShell(
  overrides: Partial<OrchestrationProjectShell> = {},
): OrchestrationProjectShell {
  return {
    id: DEFAULT_TEST_PROJECT_ID,
    title: "t3pane",
    workspaceRoot: "/workspace/t3pane",
    defaultModelSelection: null,
    scripts: [],
    createdAt: DEFAULT_TEST_ISO,
    updatedAt: DEFAULT_TEST_ISO,
    ...overrides,
  };
}

export function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = overrides.id ?? ThreadId.make("thread-1");
  const status = overrides.status ?? "idle";
  const createdAt = overrides.createdAt ?? DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const updatedAt = overrides.updatedAt ?? DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  const providerInstanceId =
    overrides.providerInstanceId ??
    overrides.modelSelection?.instanceId ??
    DEFAULT_TEST_PROVIDER_ID;
  const hasRun = status !== "idle";
  const isTerminal =
    status === "completed" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled";

  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: DEFAULT_TEST_PROJECT_ID,
    title: `Thread ${id}`,
    providerInstanceId,
    modelSelection: overrides.modelSelection ?? {
      instanceId: providerInstanceId,
      model: "gemini-4-neon",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: hasRun ? RunId.make(`run-${id}`) : null,
    latestRunRequestedAt: hasRun ? createdAt : null,
    latestRunStartedAt: hasRun ? createdAt : null,
    latestRunCompletedAt: isTerminal ? updatedAt : null,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status,
    lastError: null,
    pendingRuntimeRequest: null,
    pendingGuestMessageCount: 0,
    latestVisibleMessage: null,
    latestUserMessageAt: createdAt,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt,
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: updatedAt,
    deletedAt: null,
    ...overrides,
  };
}

export function makeShellSnapshot(
  overrides: Partial<OrchestrationV2ShellSnapshot> = {},
): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: 2,
    snapshotSequence: 1,
    projects: [],
    threads: [],
    archivedThreads: [],
    ...overrides,
  };
}

export function makeCatalogEntry(
  environmentId: EnvironmentId,
  overrides: {
    readonly label?: string;
    readonly enabled?: boolean;
    readonly pinned?: boolean;
    readonly unsupportedReason?: string;
    readonly httpBaseUrl?: string;
    readonly wsBaseUrl?: string;
  } = {},
): ConnectionCatalogEntry {
  const label = overrides.label ?? String(environmentId);
  return {
    target: new PrimaryConnectionTarget({
      environmentId,
      label,
      httpBaseUrl: overrides.httpBaseUrl ?? "http://127.0.0.1:3773",
      wsBaseUrl: overrides.wsBaseUrl ?? "ws://127.0.0.1:3773",
    }),
    profile: Option.none(),
    enabled: overrides.enabled ?? true,
    ...(overrides.pinned !== undefined ? { pinned: overrides.pinned } : {}),
    ...(overrides.unsupportedReason !== undefined
      ? { unsupportedReason: overrides.unsupportedReason }
      : {}),
  };
}

export function makeConnectionState(
  overrides: Partial<SupervisorConnectionState> = {},
): SupervisorConnectionState {
  return {
    desired: true,
    network: "online",
    phase: "connected",
    stage: null,
    attempt: 0,
    generation: 1,
    lastFailure: null,
    retryAt: null,
    refusedRouteIds: [],
    ...overrides,
  };
}

export interface StubEnvironmentSeed {
  readonly environmentId: EnvironmentId;
  readonly label?: string;
  readonly enabled?: boolean;
  readonly unsupportedReason?: string;
  readonly snapshot?: OrchestrationV2ShellSnapshot;
  readonly snapshotStatus?: EnvironmentShellState["status"];
  readonly serverConfig?: ServerConfig;
  readonly connectionState?: SupervisorConnectionState;
}

export interface StubRuntimeOptions {
  readonly registry?: AtomRegistry.AtomRegistry;
  readonly environments?: ReadonlyArray<StubEnvironmentSeed>;
  readonly catalogAtom?: Atom.Writable<EnvironmentCatalogState>;
  readonly snapshotsAtom?: Atom.Writable<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>;
  readonly snapshotStatusesAtom?: Atom.Writable<
    ReadonlyMap<EnvironmentId, EnvironmentShellState["status"]>
  >;
  readonly serverConfigsAtom?: Atom.Writable<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly connectionStatesAtom?: Atom.Writable<
    ReadonlyMap<EnvironmentId, SupervisorConnectionState>
  >;
  readonly catalog?: Record<string, unknown>;
  readonly server?: Record<string, unknown>;
  readonly shell?: Record<string, unknown>;
  readonly providerWorkspaceSnapshotRefresh?: (target: {
    readonly environmentId: EnvironmentId;
    readonly instanceId: ProviderInstanceId;
    readonly cwd: string;
  }) => Atom.Atom<ProviderWorkspaceSnapshotRefreshState>;
  readonly threadDetails?: {
    readonly threadAtom?: (ref: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<unknown>;
    readonly isolatedTimelineVisibleTurnItemsAtom?: (ref: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<ReadonlyArray<unknown>>;
    readonly pendingRequestsAtom?: (ref: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<PendingThreadRequests | null>;
    readonly queueWorkflowAtom?: (ref: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<ThreadQueueWorkflowState | null>;
    readonly runStopAtom?: (ref: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<unknown>;
    readonly checkpointSummariesAtom?: (ref: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<ReadonlyArray<unknown>>;
    readonly turnSubagentsAtom?: (ref: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<unknown>;
    readonly assistantMessageTextAtom?: (ref: unknown) => Atom.Atom<string>;
    readonly reasoningTextAtom?: (ref: unknown) => Atom.Atom<string>;
  };
  readonly threadCommands?: Record<string, AtomCommand<any, any, any>>;
  readonly orchestration?: Record<string, unknown>;
  readonly vcs?: Record<string, unknown>;
  readonly projects?: Record<string, unknown>;
  readonly peerLinks?: Record<string, unknown>;
}

export interface StubRuntimeStateControls {
  readonly catalogAtom: Atom.Writable<EnvironmentCatalogState>;
  readonly snapshotsAtom: Atom.Writable<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>;
  readonly snapshotStatusesAtom: Atom.Writable<
    ReadonlyMap<EnvironmentId, EnvironmentShellState["status"]>
  >;
  readonly serverConfigsAtom: Atom.Writable<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly connectionStatesAtom: Atom.Writable<
    ReadonlyMap<EnvironmentId, SupervisorConnectionState>
  >;
  readonly setSnapshot: (
    environmentId: EnvironmentId,
    snapshot: OrchestrationV2ShellSnapshot,
  ) => void;
  readonly setServerConfig: (environmentId: EnvironmentId, config: ServerConfig) => void;
  readonly setConnectionState: (
    environmentId: EnvironmentId,
    state: SupervisorConnectionState,
  ) => void;
  readonly setSnapshotStatus: (
    environmentId: EnvironmentId,
    status: EnvironmentShellState["status"],
  ) => void;
}

export type StubT3ClientRuntime = T3ClientRuntime & {
  readonly stub: StubRuntimeStateControls;
};

const DEFAULT_REFRESH_STATE: ProviderWorkspaceSnapshotRefreshState = {
  requestedAt: null,
  retryNotBefore: null,
  failedAttempts: 0,
  hadSnapshot: true,
  snapshotPending: false,
};

/**
 * Builds a complete stub `T3ClientRuntime` backed by a real `AtomRegistry` and reactive atoms.
 * All default commands use real `AtomCommand` (`{ label, run }`) shapes, and `stub.*` mutators
 * keep `allShellSnapshotsAtom` / `shell.stateValueAtom` and `allServerConfigsAtom` /
 * `server.configValueAtom` / `server.providersValueAtom` synchronized automatically.
 */
export function createStubRuntime(options: StubRuntimeOptions = {}): StubT3ClientRuntime {
  const registry = options.registry ?? AtomRegistry.make();

  const catalogEntries = new Map<EnvironmentId, ConnectionCatalogEntry>();
  const initialSnapshots = new Map<EnvironmentId, OrchestrationV2ShellSnapshot>();
  const initialStatuses = new Map<EnvironmentId, EnvironmentShellState["status"]>();
  const initialConfigs = new Map<EnvironmentId, ServerConfig>();
  const initialConnStates = new Map<EnvironmentId, SupervisorConnectionState>();

  for (const seed of options.environments ?? []) {
    catalogEntries.set(
      seed.environmentId,
      makeCatalogEntry(seed.environmentId, {
        label: seed.label,
        enabled: seed.enabled,
        unsupportedReason: seed.unsupportedReason,
      }),
    );
    if (seed.snapshot) {
      initialSnapshots.set(seed.environmentId, seed.snapshot);
      initialStatuses.set(seed.environmentId, seed.snapshotStatus ?? "live");
    } else if (seed.snapshotStatus) {
      initialStatuses.set(seed.environmentId, seed.snapshotStatus);
    }
    if (seed.serverConfig) {
      initialConfigs.set(seed.environmentId, seed.serverConfig);
    }
    if (seed.connectionState) {
      initialConnStates.set(seed.environmentId, seed.connectionState);
    }
  }

  const catalogAtom =
    options.catalogAtom ??
    Atom.make<EnvironmentCatalogState>({
      isReady: true,
      entries: catalogEntries,
    });
  const snapshotsAtom =
    options.snapshotsAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(initialSnapshots);
  const snapshotStatusesAtom =
    options.snapshotStatusesAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, EnvironmentShellState["status"]>>(initialStatuses);
  const serverConfigsAtom =
    options.serverConfigsAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, ServerConfig>>(initialConfigs);
  const connectionStatesAtom =
    options.connectionStatesAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, SupervisorConnectionState>>(initialConnStates);

  const sessionGenerationAtom = Atom.family((_envId: EnvironmentId) => Atom.make(1));
  const connectionStateAtom = Atom.family((envId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.success(get(connectionStatesAtom).get(envId) ?? makeConnectionState()),
    ),
  );
  const configValueAtom = Atom.family((envId: EnvironmentId) =>
    Atom.make((get) => get(serverConfigsAtom).get(envId) ?? null),
  );
  const providersValueAtom = Atom.family((envId: EnvironmentId) =>
    Atom.make((get) => get(serverConfigsAtom).get(envId)?.providers ?? []),
  );
  const shellStateValueAtom = Atom.family((envId: EnvironmentId) =>
    Atom.make((get): EnvironmentShellState => {
      const snap = get(snapshotsAtom).get(envId) ?? null;
      const status = get(snapshotStatusesAtom).get(envId) ?? (snap ? "live" : "empty");
      return {
        snapshot: Option.fromNullishOr(snap),
        status,
        error: Option.none(),
        generation: snap ? 1 : 0,
        removedAt: new Map(),
      };
    }),
  );

  const defaultRefreshAtom = Atom.make<ProviderWorkspaceSnapshotRefreshState>(
    DEFAULT_REFRESH_STATE,
  );
  const defaultVcsStatusAtom = Atom.make(AsyncResult.initial());
  const defaultNullAtom = Atom.make(null);
  const defaultEmptyArrayAtom = Atom.make<ReadonlyArray<never>>([]);
  const defaultEmptyStringAtom = Atom.make("");

  const defaultThreadCommands: Record<string, AtomCommand<any, any, any>> = {
    startTurn: makeRuntimeCommand("stub:thread:startTurn"),
    interruptTurn: makeRuntimeCommand("stub:thread:interruptTurn"),
    setRuntimeMode: makeRuntimeCommand("stub:thread:setRuntimeMode"),
    setInteractionMode: makeRuntimeCommand("stub:thread:setInteractionMode"),
    setModelSelection: makeRuntimeCommand("stub:thread:setModelSelection"),
    revertCheckpoint: makeRuntimeCommand("stub:thread:revertCheckpoint"),
    promoteQueuedRun: makeRuntimeCommand("stub:thread:promoteQueuedRun"),
    cancelQueuedRun: makeRuntimeCommand("stub:thread:cancelQueuedRun"),
    resumeThreadQueue: makeRuntimeCommand("stub:thread:resumeThreadQueue"),
    visit: makeRuntimeCommand("stub:thread:visit"),
    markUnread: makeRuntimeCommand("stub:thread:markUnread"),
    updateMetadata: makeRuntimeCommand("stub:thread:updateMetadata"),
    snooze: makeRuntimeCommand("stub:thread:snooze"),
    unsnooze: makeRuntimeCommand("stub:thread:unsnooze"),
    archive: makeRuntimeCommand("stub:thread:archive"),
    settle: makeRuntimeCommand("stub:thread:settle"),
    unsettle: makeRuntimeCommand("stub:thread:unsettle"),
    pin: makeRuntimeCommand("stub:thread:pin"),
    unpin: makeRuntimeCommand("stub:thread:unpin"),
    delete: makeRuntimeCommand("stub:thread:delete"),
    regenerateTitle: makeRuntimeCommand("stub:thread:regenerateTitle"),
    armTitleRegeneration: makeRuntimeCommand("stub:thread:armTitleRegeneration"),
    respondToApproval: makeRuntimeCommand("stub:thread:respondToApproval"),
    respondToUserInput: makeRuntimeCommand("stub:thread:respondToUserInput"),
    dismissUserInput: makeRuntimeCommand("stub:thread:dismissUserInput"),
    forkFromRun: makeRuntimeCommand("stub:thread:forkFromRun"),
  };

  let disposed = false;

  const stub: StubRuntimeStateControls = {
    catalogAtom,
    snapshotsAtom,
    snapshotStatusesAtom,
    serverConfigsAtom,
    connectionStatesAtom,
    setSnapshot(environmentId, snapshot) {
      const next = new Map(registry.get(snapshotsAtom));
      next.set(environmentId, snapshot);
      registry.set(snapshotsAtom, next);
    },
    setServerConfig(environmentId, config) {
      const next = new Map(registry.get(serverConfigsAtom));
      next.set(environmentId, config);
      registry.set(serverConfigsAtom, next);
    },
    setConnectionState(environmentId, state) {
      const next = new Map(registry.get(connectionStatesAtom));
      next.set(environmentId, state);
      registry.set(connectionStatesAtom, next);
    },
    setSnapshotStatus(environmentId, status) {
      const next = new Map(registry.get(snapshotStatusesAtom));
      next.set(environmentId, status);
      registry.set(snapshotStatusesAtom, next);
    },
  };

  const runtime = {
    discovered: null,
    hasAuth: false,
    registry,
    stub,
    atoms: {
      catalog: {
        catalogValueAtom: catalogAtom,
        sessionGenerationAtom,
        stateAtom: connectionStateAtom,
        ...options.catalog,
      },
      allShellSnapshotsAtom: snapshotsAtom,
      allShellSnapshotStatusesAtom: snapshotStatusesAtom,
      allServerConfigsAtom: serverConfigsAtom,
      allConnectionStatesAtom: connectionStatesAtom,
      server: {
        configValueAtom,
        providersValueAtom,
        ...options.server,
      },
      providerWorkspaceSnapshotRefresh:
        options.providerWorkspaceSnapshotRefresh ?? (() => defaultRefreshAtom),
      shell: {
        stateValueAtom: shellStateValueAtom,
        ...options.shell,
      },
      threadDetails: {
        threadAtom: () => defaultNullAtom,
        isolatedTimelineVisibleTurnItemsAtom: () => defaultEmptyArrayAtom,
        pendingRequestsAtom: () => defaultNullAtom,
        queueWorkflowAtom: () => defaultNullAtom,
        runStopAtom: () => defaultNullAtom,
        checkpointSummariesAtom: () => defaultEmptyArrayAtom,
        turnSubagentsAtom: () => defaultNullAtom,
        assistantMessageTextAtom: () => defaultEmptyStringAtom,
        reasoningTextAtom: () => defaultEmptyStringAtom,
        ...options.threadDetails,
      },
      threadCommands: {
        ...defaultThreadCommands,
        ...options.threadCommands,
      },
      orchestration: {
        forceStopThread: makeRuntimeCommand("stub:orchestration:forceStopThread", () => ({
          outcome: "stopped" as const,
          sharedWithThreadIds: [],
        })),
        ...options.orchestration,
      },
      vcs: {
        status: () => defaultVcsStatusAtom,
        readRefs: makeRuntimeCommand("stub:vcs:readRefs", () => ({ isRepo: false, refs: [] })),
        ...options.vcs,
      },
      projects: {
        searchEntries: () => defaultVcsStatusAtom,
        ...options.projects,
      },
      peerLinks: {
        names: () => defaultVcsStatusAtom,
        refreshNamesLacking: makeRuntimeCommand("stub:peerLinks:refreshNamesLacking"),
        threadView: () => defaultVcsStatusAtom,
        ...options.peerLinks,
      },
    },
    notifyWakeup() {},
    async dispose() {
      if (disposed) return;
      disposed = true;
      await registry.dispose();
    },
  };

  return runtime as unknown as StubT3ClientRuntime;
}
