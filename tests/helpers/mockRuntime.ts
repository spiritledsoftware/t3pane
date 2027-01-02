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
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ExecutionEnvironmentCapabilities,
  type ExecutionEnvironmentDescriptor,
  type ExecutionEnvironmentPlatform,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  type OrchestrationV2AppThreadLineage,
  type OrchestrationV2Run,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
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

const DEFAULT_TEST_MODEL = "gemini-4-neon";

function omitUndefined<T extends object>(obj: T | undefined): Partial<T> {
  if (!obj) return {};
  const result: Partial<T> = {};
  for (const key of Object.keys(obj) as Array<keyof T>) {
    if (obj[key] !== undefined) {
      result[key] = obj[key];
    }
  }
  return result;
}

function resolveTestModelSelection(overrides: {
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly modelSelection?: ModelSelection | undefined;
}): {
  readonly providerInstanceId: ProviderInstanceId;
  readonly modelSelection: ModelSelection;
} {
  const providerInstanceId =
    overrides.providerInstanceId ??
    overrides.modelSelection?.instanceId ??
    DEFAULT_TEST_PROVIDER_ID;
  const modelSelection = overrides.modelSelection ?? {
    instanceId: providerInstanceId,
    model: DEFAULT_TEST_MODEL,
  };
  return { providerInstanceId, modelSelection };
}

type RuntimeAtoms = T3ClientRuntime["atoms"];

const DEFAULT_ALLOWED_ATOM = Atom.make(true);

export interface StubRuntimeCommand<W = unknown, A = undefined, E = never>
  extends AtomCommand<W, A, E> {
  readonly requiredScopes: (input?: unknown) => ReadonlyArray<never>;
  readonly permissionAtom: (environmentId: EnvironmentId | null, input?: unknown) => Atom.Atom<boolean>;
}

/**
 * Creates a schema-valid `AtomCommand` (`{ label, run }`) matching `createRuntimeCommand`
 * and guarded RPC commands (`requiredScopes`, `permissionAtom`).
 * The optional `execute` callback may return either an `Effect` or a plain synchronous value.
 */
export function makeRuntimeCommand<W = unknown, A = undefined, E = never>(
  label: string,
  execute?: (input: W, registry: AtomRegistry.AtomRegistry) => Effect.Effect<A, E> | A,
): StubRuntimeCommand<W, A, E> {
  return {
    label,
    requiredScopes: () => [],
    permissionAtom: () => DEFAULT_ALLOWED_ATOM,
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
  const { providerInstanceId, modelSelection } = resolveTestModelSelection(overrides);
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
    modelSelection,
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

export function makeSubagentLineage(
  parentThreadId: ThreadId,
): OrchestrationV2ThreadShell["lineage"] {
  return {
    parentThreadId,
    relationshipToParent: "subagent",
    rootThreadId: parentThreadId,
  };
}

export function makeSubagentChildOverrides(
  parentThreadId: ThreadId,
  childThreadId: ThreadId,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): Partial<OrchestrationV2ThreadShell> {
  return {
    id: childThreadId,
    creationSource: "mcp",
    status: "running",
    activeRunId: RunId.make("run-child"),
    activityRunStatus: "running",
    lineage: makeSubagentLineage(parentThreadId),
    ...overrides,
  };
}

export function makeRun(overrides: Partial<OrchestrationV2Run> = {}): OrchestrationV2Run {
  const cleanOverrides = omitUndefined(overrides);
  const id = cleanOverrides.id ?? RunId.make("run-1");
  const threadId = cleanOverrides.threadId ?? ThreadId.make("thread-1");
  const status = cleanOverrides.status ?? "completed";
  const { providerInstanceId, modelSelection } = resolveTestModelSelection(cleanOverrides);
  const requestedAt = cleanOverrides.requestedAt ?? DateTime.makeUnsafe(DEFAULT_TEST_ISO);
  const isPreStart = status === "preparing" || status === "queued";
  const isTerminal =
    status === "completed" ||
    status === "interrupted" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "rolled_back";
  const startedAt =
    cleanOverrides.startedAt !== undefined
      ? cleanOverrides.startedAt
      : isPreStart
        ? null
        : requestedAt;
  const completedAt =
    cleanOverrides.completedAt !== undefined
      ? cleanOverrides.completedAt
      : isTerminal
        ? (startedAt ?? requestedAt)
        : null;

  return {
    id,
    threadId,
    ordinal: 1,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`msg-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt,
    startedAt,
    completedAt,
    checkpointId: null,
    contextHandoffId: null,
    ...cleanOverrides,
  };
}

export interface MakeThreadProjectionThreadOverrides
  extends Omit<Partial<OrchestrationV2AppThread>, "lineage"> {
  readonly lineage?: Partial<OrchestrationV2AppThreadLineage>;
}

export interface MakeThreadProjectionOverrides
  extends Omit<Partial<OrchestrationV2ThreadProjection>, "thread"> {
  readonly thread?: MakeThreadProjectionThreadOverrides;
}

export function makeThreadProjection(
  overrides: MakeThreadProjectionOverrides = {},
): OrchestrationV2ThreadProjection {
  const { thread: threadOverrides, ...rawProjectionRest } = overrides;
  const projectionRest = omitUndefined(rawProjectionRest);
  const { lineage: rawLineageOverrides, ...rawThreadRest } = threadOverrides ?? {};
  const threadRest = omitUndefined(rawThreadRest);
  const lineageOverrides = omitUndefined(rawLineageOverrides);

  const id = threadRest.id ?? ThreadId.make("thread-1");
  const createdAt = threadRest.createdAt ?? DateTime.makeUnsafe(DEFAULT_TEST_ISO);
  const updatedAt = threadRest.updatedAt ?? projectionRest.updatedAt ?? createdAt;
  const { providerInstanceId, modelSelection } = resolveTestModelSelection(threadRest);

  const lineage: OrchestrationV2AppThreadLineage = {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: lineageOverrides.rootThreadId ?? lineageOverrides.parentThreadId ?? id,
    ...lineageOverrides,
  };

  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: DEFAULT_TEST_PROJECT_ID,
    title: `Thread ${id}`,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    activeProviderThreadId: null,
    forkedFrom: null,
    createdAt,
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: updatedAt,
    deletedAt: null,
    ...threadRest,
    lineage,
  };

  return {
    thread,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt,
    ...projectionRest,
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
  readonly catalog?: Partial<RuntimeAtoms["catalog"]>;
  readonly server?: Partial<RuntimeAtoms["server"]>;
  readonly shell?: Partial<RuntimeAtoms["shell"]>;
  readonly shellCommands?: Partial<RuntimeAtoms["shellCommands"]>;
  readonly providerWorkspaceSnapshotRefresh?: (target: {
    readonly environmentId: EnvironmentId;
    readonly instanceId: ProviderInstanceId;
    readonly cwd: string;
  }) => Atom.Atom<ProviderWorkspaceSnapshotRefreshState>;
  readonly threadDetails?: {
    readonly threadAtom?: (ref: ScopedThreadRef) => Atom.Atom<unknown>;
    readonly isolatedTimelineVisibleTurnItemsAtom?: (
      ref: ScopedThreadRef,
    ) => Atom.Atom<ReadonlyArray<unknown>>;
    readonly pendingRequestsAtom?: (
      ref: ScopedThreadRef,
    ) => Atom.Atom<PendingThreadRequests | null>;
    readonly queueWorkflowAtom?: (
      ref: ScopedThreadRef,
    ) => Atom.Atom<ThreadQueueWorkflowState | null>;
    readonly runStopAtom?: (ref: ScopedThreadRef) => Atom.Atom<unknown>;
    readonly checkpointSummariesAtom?: (
      ref: ScopedThreadRef,
    ) => Atom.Atom<ReadonlyArray<unknown>>;
    readonly turnSubagentsAtom?: (ref: ScopedThreadRef) => Atom.Atom<unknown>;
    readonly assistantMessageTextAtom?: (
      ref: ScopedThreadRef,
      itemId: string,
    ) => Atom.Atom<string | null>;
    readonly reasoningTextAtom?: (
      ref: ScopedThreadRef,
      itemId: string,
    ) => Atom.Atom<string | null>;
  };
  readonly threadCommands?: Record<string, AtomCommand<any, any, any>>;
  readonly orchestration?: Record<string, unknown>;
  readonly vcs?: Record<string, unknown>;
  readonly projects?: Record<string, unknown>;
  readonly projectContentSearch?: RuntimeAtoms["projectContentSearch"];
  readonly pullRequests?: Record<string, unknown>;
  readonly issues?: Record<string, unknown>;
  readonly terminal?: Record<string, unknown>;
  readonly preview?: Record<string, unknown>;
  readonly peerLinks?: Record<string, unknown>;
  readonly handoff?: Record<string, unknown>;
  readonly auth?: Record<string, unknown>;
  readonly pairRemoteEnvironment?: AtomCommand<any, any, any>;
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
    status?: EnvironmentShellState["status"],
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

const DEFAULT_CONNECTED_STATE: SupervisorConnectionState = makeConnectionState({
  phase: "connected",
});

// Compile-time contract guards for the runtime slices used by Surfaces and T3UiProvider.
type CatalogSurfaceSlice = Pick<
  RuntimeAtoms["catalog"],
  "catalogValueAtom" | "sessionGenerationAtom" | "stateAtom" | "retryNow" | "setEnabled"
>;
type ServerSurfaceSlice = Pick<
  RuntimeAtoms["server"],
  | "configValueAtom"
  | "providersValueAtom"
  | "usageModelFilterAtom"
  | "usageSummary"
  | "refreshProviders"
  | "workflowsLive"
  | "scheduledTasksLive"
  | "setScheduledTaskEnabled"
  | "runScheduledTaskNow"
  | "deleteScheduledTask"
  | "upsertScheduledTask"
  | "updateSettings"
  | "answerSecretRequest"
  | "resourceTelemetry"
>;
type ShellSurfaceSlice = Pick<RuntimeAtoms["shell"], "stateValueAtom">;
type ShellCommandsSurfaceSlice = Pick<RuntimeAtoms["shellCommands"], "openInEditor">;
type ThreadDetailsSurfaceSlice = Pick<
  RuntimeAtoms["threadDetails"],
  | "threadAtom"
  | "isolatedTimelineVisibleTurnItemsAtom"
  | "pendingRequestsAtom"
  | "queueWorkflowAtom"
  | "runStopAtom"
  | "checkpointSummariesAtom"
  | "turnSubagentsAtom"
  | "assistantMessageTextAtom"
  | "reasoningTextAtom"
>;
type ThreadCommandsSurfaceSlice = Pick<
  RuntimeAtoms["threadCommands"],
  | "startTurn"
  | "interruptTurn"
  | "setRuntimeMode"
  | "setInteractionMode"
  | "setModelSelection"
  | "revertCheckpoint"
  | "promoteQueuedRun"
  | "cancelQueuedRun"
  | "resumeThreadQueue"
  | "visit"
  | "markUnread"
  | "updateMetadata"
  | "snooze"
  | "unsnooze"
  | "archive"
  | "unarchive"
  | "settle"
  | "unsettle"
  | "pin"
  | "unpin"
  | "delete"
  | "regenerateTitle"
  | "armTitleRegeneration"
  | "respondToApproval"
  | "respondToUserInput"
  | "dismissUserInput"
  | "forkFromRun"
  | "linkPullRequest"
>;
type OrchestrationSurfaceSlice = Pick<
  RuntimeAtoms["orchestration"],
  "forceStopThread" | "fullThreadDiff" | "archivedShellSnapshot"
>;
type VcsSurfaceSlice = Pick<
  RuntimeAtoms["vcs"],
  "status" | "readRefs" | "listRefs" | "refreshStatus" | "createRef" | "createWorktree" | "removeWorktree"
>;
type ProjectsSurfaceSlice = Pick<
  RuntimeAtoms["projects"],
  "searchEntries" | "readFile" | "create" | "update" | "openScratch"
>;
type PullRequestsSurfaceSlice = Pick<
  RuntimeAtoms["pullRequests"],
  | "list"
  | "detail"
  | "activity"
  | "diff"
  | "reviewGuide"
  | "comment"
  | "replyToThread"
  | "setThreadResolution"
  | "submitReview"
  | "runAction"
  | "generateReviewGuide"
  | "invalidate"
>;
type IssuesSurfaceSlice = Pick<RuntimeAtoms["issues"], "list" | "detail" | "comment">;
type TerminalSurfaceSlice = Pick<
  RuntimeAtoms["terminal"],
  "attach" | "resize" | "write" | "close" | "clear"
>;
type PreviewSurfaceSlice = Pick<RuntimeAtoms["preview"], "list">;
type PeerLinksSurfaceSlice = Pick<
  RuntimeAtoms["peerLinks"],
  "names" | "refreshNamesLacking" | "threadView" | "list" | "link" | "unlink"
>;
type HandoffSurfaceSlice = Pick<RuntimeAtoms["handoff"], "options" | "start">;
type AuthSurfaceSlice = Pick<
  RuntimeAtoms["auth"],
  "accessChanges" | "createPairingCredential" | "revokeClient"
>;

/**
 * Builds a complete stub `T3ClientRuntime` backed by a real `AtomRegistry` and reactive atoms.
 * All default commands use real `AtomCommand` (`{ label, run }`) shapes, every Surface-used
 * namespace is populated and checked against `T3ClientRuntime["atoms"]`, and `all*` maps are
 * derived from `catalogAtom` + per-env backing atoms (matching `createT3ClientRuntime`).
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
  const snapshotsByEnvAtom =
    options.snapshotsAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(initialSnapshots);
  const snapshotStatusesByEnvAtom =
    options.snapshotStatusesAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, EnvironmentShellState["status"]>>(initialStatuses);
  const serverConfigsByEnvAtom =
    options.serverConfigsAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, ServerConfig>>(initialConfigs);
  const connectionStatesByEnvAtom =
    options.connectionStatesAtom ??
    Atom.make<ReadonlyMap<EnvironmentId, SupervisorConnectionState>>(initialConnStates);

  const sessionGenerationAtom = Atom.family((_envId: EnvironmentId) => Atom.make(1));
  const connectionStateAtom = Atom.family((envId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.success(get(connectionStatesByEnvAtom).get(envId) ?? DEFAULT_CONNECTED_STATE),
    ),
  );
  const configValueAtom = Atom.family((envId: EnvironmentId | null) =>
    Atom.make((get) => (envId === null ? null : (get(serverConfigsByEnvAtom).get(envId) ?? null))),
  );
  const providersValueAtom = Atom.family((envId: EnvironmentId | null) =>
    Atom.make((get) => (envId === null ? [] : (get(serverConfigsByEnvAtom).get(envId)?.providers ?? []))),
  );
  const shellStateValueAtom = Atom.family((envId: EnvironmentId) =>
    Atom.make((get): EnvironmentShellState => {
      const snap = get(snapshotsByEnvAtom).get(envId) ?? null;
      const status = get(snapshotStatusesByEnvAtom).get(envId) ?? (snap ? "live" : "empty");
      return {
        snapshot: Option.fromNullishOr(snap),
        status,
        error: Option.none(),
        generation: snap ? 1 : 0,
        removedAt: new Map(),
      };
    }),
  );

  // Derived multi-environment aggregation atoms matching `src/runtime/clientRuntime.ts`
  const allShellSnapshotsAtom: RuntimeAtoms["allShellSnapshotsAtom"] = Atom.make((get) => {
    const cat = get(catalogAtom);
    const out = new Map<EnvironmentId, OrchestrationV2ShellSnapshot>();
    for (const [envId, entry] of cat.entries) {
      if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
      const snap = Option.getOrNull(get(shellStateValueAtom(envId)).snapshot);
      if (snap) out.set(envId, snap);
    }
    return out;
  });

  const allShellSnapshotStatusesAtom: RuntimeAtoms["allShellSnapshotStatusesAtom"] = Atom.make(
    (get) => {
      const cat = get(catalogAtom);
      const out = new Map<EnvironmentId, EnvironmentShellState["status"]>();
      for (const [envId, entry] of cat.entries) {
        if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
        out.set(envId, get(shellStateValueAtom(envId)).status);
      }
      return out;
    },
  );

  const allServerConfigsAtom: RuntimeAtoms["allServerConfigsAtom"] = Atom.make((get) => {
    const cat = get(catalogAtom);
    const out = new Map<EnvironmentId, ServerConfig>();
    for (const [envId, entry] of cat.entries) {
      if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
      const cfg = get(configValueAtom(envId));
      if (cfg) out.set(envId, cfg);
    }
    return out;
  });

  const allConnectionStatesAtom: RuntimeAtoms["allConnectionStatesAtom"] = Atom.make((get) => {
    const cat = get(catalogAtom);
    const out = new Map<EnvironmentId, SupervisorConnectionState>();
    for (const [envId, entry] of cat.entries) {
      if (!entry.enabled || entry.unsupportedReason !== undefined) continue;
      const res = get(connectionStateAtom(envId));
      out.set(envId, AsyncResult.isSuccess(res) ? res.value : DEFAULT_CONNECTED_STATE);
    }
    return out;
  });

  const defaultRefreshAtom = Atom.make<ProviderWorkspaceSnapshotRefreshState>(
    DEFAULT_REFRESH_STATE,
  );
  const initialAsyncAtom = <A = never, E = never>() =>
    Atom.make<AsyncResult.AsyncResult<A, E>>(AsyncResult.initial());
  const defaultInitialAsyncAtom = initialAsyncAtom<any, any>();
  const defaultNullAtom = Atom.make<null>(null);
  const defaultUndefinedAtom = Atom.make<undefined>(undefined);
  const defaultEmptyArrayAtom = Atom.make<ReadonlyArray<never>>([]);
  const defaultNullStringAtom = Atom.make<string | null>(null);

  const catalogSlice = {
    catalogValueAtom: catalogAtom,
    sessionGenerationAtom,
    stateAtom: connectionStateAtom,
    retryNow: makeRuntimeCommand<any, any, any>("stub:catalog:retryNow"),
    setEnabled: makeRuntimeCommand<any, any, any>("stub:catalog:setEnabled"),
    ...options.catalog,
  } satisfies CatalogSurfaceSlice;

  const serverSlice = {
    configValueAtom,
    providersValueAtom,
    usageModelFilterAtom: (_envId: EnvironmentId) => defaultUndefinedAtom,
    usageSummary: () => defaultInitialAsyncAtom,
    refreshProviders: makeRuntimeCommand<any, any, any>("stub:server:refreshProviders"),
    workflowsLive: () => defaultInitialAsyncAtom,
    scheduledTasksLive: () => defaultInitialAsyncAtom,
    setScheduledTaskEnabled: makeRuntimeCommand<any, any, any>(
      "stub:server:setScheduledTaskEnabled",
    ),
    runScheduledTaskNow: makeRuntimeCommand<any, any, any>("stub:server:runScheduledTaskNow"),
    deleteScheduledTask: makeRuntimeCommand<any, any, any>("stub:server:deleteScheduledTask"),
    upsertScheduledTask: makeRuntimeCommand<any, any, any>("stub:server:upsertScheduledTask"),
    updateSettings: makeRuntimeCommand<any, any, any>("stub:server:updateSettings"),
    answerSecretRequest: makeRuntimeCommand<any, any, any>("stub:server:answerSecretRequest"),
    resourceTelemetry: () => defaultInitialAsyncAtom,
    ...options.server,
  } satisfies ServerSurfaceSlice;

  const shellSlice = {
    stateValueAtom: shellStateValueAtom,
    ...options.shell,
  } satisfies ShellSurfaceSlice;

  const shellCommandsSlice = {
    openInEditor: makeRuntimeCommand<any, any, any>("stub:shellCommands:openInEditor"),
    ...options.shellCommands,
  } satisfies ShellCommandsSurfaceSlice;

  const threadDetailsSlice = {
    threadAtom: (() => defaultNullAtom) as ThreadDetailsSurfaceSlice["threadAtom"],
    isolatedTimelineVisibleTurnItemsAtom: (() =>
      defaultEmptyArrayAtom) as ThreadDetailsSurfaceSlice["isolatedTimelineVisibleTurnItemsAtom"],
    pendingRequestsAtom: (() => defaultNullAtom) as ThreadDetailsSurfaceSlice["pendingRequestsAtom"],
    queueWorkflowAtom: (() => defaultNullAtom) as ThreadDetailsSurfaceSlice["queueWorkflowAtom"],
    runStopAtom: (() => defaultNullAtom) as ThreadDetailsSurfaceSlice["runStopAtom"],
    checkpointSummariesAtom: (() =>
      defaultEmptyArrayAtom) as ThreadDetailsSurfaceSlice["checkpointSummariesAtom"],
    turnSubagentsAtom: (() => defaultNullAtom) as ThreadDetailsSurfaceSlice["turnSubagentsAtom"],
    assistantMessageTextAtom: (_ref: ScopedThreadRef, _itemId: string) => defaultNullStringAtom,
    reasoningTextAtom: (_ref: ScopedThreadRef, _itemId: string) => defaultNullStringAtom,
    ...(options.threadDetails as Partial<ThreadDetailsSurfaceSlice>),
  } satisfies ThreadDetailsSurfaceSlice;

  const threadCommandsSlice = {
    startTurn: makeRuntimeCommand<any, any, any>("stub:thread:startTurn"),
    interruptTurn: makeRuntimeCommand<any, any, any>("stub:thread:interruptTurn"),
    setRuntimeMode: makeRuntimeCommand<any, any, any>("stub:thread:setRuntimeMode"),
    setInteractionMode: makeRuntimeCommand<any, any, any>("stub:thread:setInteractionMode"),
    setModelSelection: makeRuntimeCommand<any, any, any>("stub:thread:setModelSelection"),
    revertCheckpoint: makeRuntimeCommand<any, any, any>("stub:thread:revertCheckpoint"),
    promoteQueuedRun: makeRuntimeCommand<any, any, any>("stub:thread:promoteQueuedRun"),
    cancelQueuedRun: makeRuntimeCommand<any, any, any>("stub:thread:cancelQueuedRun"),
    resumeThreadQueue: makeRuntimeCommand<any, any, any>("stub:thread:resumeThreadQueue"),
    visit: makeRuntimeCommand<any, any, any>("stub:thread:visit"),
    markUnread: makeRuntimeCommand<any, any, any>("stub:thread:markUnread"),
    updateMetadata: makeRuntimeCommand<any, any, any>("stub:thread:updateMetadata"),
    snooze: makeRuntimeCommand<any, any, any>("stub:thread:snooze"),
    unsnooze: makeRuntimeCommand<any, any, any>("stub:thread:unsnooze"),
    archive: makeRuntimeCommand<any, any, any>("stub:thread:archive"),
    unarchive: makeRuntimeCommand<any, any, any>("stub:thread:unarchive"),
    settle: makeRuntimeCommand<any, any, any>("stub:thread:settle"),
    unsettle: makeRuntimeCommand<any, any, any>("stub:thread:unsettle"),
    pin: makeRuntimeCommand<any, any, any>("stub:thread:pin"),
    unpin: makeRuntimeCommand<any, any, any>("stub:thread:unpin"),
    delete: makeRuntimeCommand<any, any, any>("stub:thread:delete"),
    regenerateTitle: makeRuntimeCommand<any, any, any>("stub:thread:regenerateTitle"),
    armTitleRegeneration: makeRuntimeCommand<any, any, any>("stub:thread:armTitleRegeneration"),
    respondToApproval: makeRuntimeCommand<any, any, any>("stub:thread:respondToApproval"),
    respondToUserInput: makeRuntimeCommand<any, any, any>("stub:thread:respondToUserInput"),
    dismissUserInput: makeRuntimeCommand<any, any, any>("stub:thread:dismissUserInput"),
    forkFromRun: makeRuntimeCommand<any, any, any>("stub:thread:forkFromRun"),
    linkPullRequest: makeRuntimeCommand<any, any, any>("stub:thread:linkPullRequest"),
    ...options.threadCommands,
  } satisfies ThreadCommandsSurfaceSlice;

  const orchestrationSlice = {
    forceStopThread: makeRuntimeCommand<any, any, any>(
      "stub:orchestration:forceStopThread",
      () => ({
        outcome: "stopped" as const,
        sharedWithThreadIds: [],
      }),
    ),
    fullThreadDiff: () => defaultInitialAsyncAtom,
    archivedShellSnapshot: () => defaultInitialAsyncAtom,
    ...options.orchestration,
  } satisfies OrchestrationSurfaceSlice;

  const vcsSlice = {
    status: () => defaultInitialAsyncAtom,
    readRefs: makeRuntimeCommand<any, any, any>("stub:vcs:readRefs", () => ({
      isRepo: false,
      refs: [],
    })),
    listRefs: () => defaultInitialAsyncAtom,
    refreshStatus: makeRuntimeCommand<any, any, any>("stub:vcs:refreshStatus"),
    createRef: makeRuntimeCommand<any, any, any>("stub:vcs:createRef"),
    createWorktree: makeRuntimeCommand<any, any, any>("stub:vcs:createWorktree"),
    removeWorktree: makeRuntimeCommand<any, any, any>("stub:vcs:removeWorktree"),
    ...options.vcs,
  } satisfies VcsSurfaceSlice;

  const projectsSlice = {
    searchEntries: () => defaultInitialAsyncAtom,
    readFile: () => defaultInitialAsyncAtom,
    create: makeRuntimeCommand<any, any, any>("stub:projects:create"),
    update: makeRuntimeCommand<any, any, any>("stub:projects:update"),
    openScratch: makeRuntimeCommand<any, any, any>("stub:projects:openScratch"),
    ...options.projects,
  } satisfies ProjectsSurfaceSlice;

  const pullRequestsSlice = {
    list: () => defaultInitialAsyncAtom,
    detail: () => defaultInitialAsyncAtom,
    activity: () => defaultInitialAsyncAtom,
    diff: () => defaultInitialAsyncAtom,
    reviewGuide: () => defaultInitialAsyncAtom,
    comment: makeRuntimeCommand<any, any, any>("stub:pullRequests:comment"),
    replyToThread: makeRuntimeCommand<any, any, any>("stub:pullRequests:replyToThread"),
    setThreadResolution: makeRuntimeCommand<any, any, any>(
      "stub:pullRequests:setThreadResolution",
    ),
    submitReview: makeRuntimeCommand<any, any, any>("stub:pullRequests:submitReview"),
    runAction: makeRuntimeCommand<any, any, any>("stub:pullRequests:runAction"),
    generateReviewGuide: makeRuntimeCommand<any, any, any>(
      "stub:pullRequests:generateReviewGuide",
    ),
    invalidate: makeRuntimeCommand<any, any, any>("stub:pullRequests:invalidate"),
    ...options.pullRequests,
  } satisfies PullRequestsSurfaceSlice;

  const issuesSlice = {
    list: () => defaultInitialAsyncAtom,
    detail: () => defaultInitialAsyncAtom,
    comment: makeRuntimeCommand<any, any, any>("stub:issues:comment"),
    ...options.issues,
  } satisfies IssuesSurfaceSlice;

  const terminalSlice = {
    attach: () => defaultInitialAsyncAtom,
    resize: makeRuntimeCommand<any, any, any>("stub:terminal:resize"),
    write: makeRuntimeCommand<any, any, any>("stub:terminal:write"),
    close: makeRuntimeCommand<any, any, any>("stub:terminal:close"),
    clear: makeRuntimeCommand<any, any, any>("stub:terminal:clear"),
    ...options.terminal,
  } satisfies TerminalSurfaceSlice;

  const previewSlice = {
    list: () => defaultInitialAsyncAtom,
    ...options.preview,
  } satisfies PreviewSurfaceSlice;

  const peerLinksSlice = {
    names: () => defaultInitialAsyncAtom,
    refreshNamesLacking: (
      _registry: AtomRegistry.AtomRegistry,
      _environmentId: EnvironmentId,
      _wanted: ReadonlyArray<EnvironmentId>,
    ) => {},
    threadView: () => defaultInitialAsyncAtom,
    list: () => defaultInitialAsyncAtom,
    link: makeRuntimeCommand<any, any, any>("stub:peerLinks:link"),
    unlink: makeRuntimeCommand<any, any, any>("stub:peerLinks:unlink"),
    ...options.peerLinks,
  } satisfies PeerLinksSurfaceSlice;

  const handoffSlice = {
    options: () => defaultInitialAsyncAtom,
    start: makeRuntimeCommand<any, any, any>("stub:handoff:start"),
    ...options.handoff,
  } satisfies HandoffSurfaceSlice;

  const authSlice = {
    accessChanges: () => defaultInitialAsyncAtom,
    createPairingCredential: makeRuntimeCommand<any, any, any>(
      "stub:auth:createPairingCredential",
    ),
    revokeClient: makeRuntimeCommand<any, any, any>("stub:auth:revokeClient"),
    ...options.auth,
  } satisfies AuthSurfaceSlice;

  const pairRemoteEnvironment =
    options.pairRemoteEnvironment ??
    makeRuntimeCommand<any, any, any>("stub:environment-catalog:pair-remote");
  const projectContentSearch =
    options.projectContentSearch ??
    ((() => defaultInitialAsyncAtom) as RuntimeAtoms["projectContentSearch"]);

  let disposed = false;

  const setMapEntry = <K, V>(
    atom: Atom.Writable<ReadonlyMap<K, V>>,
    key: K,
    value: V,
  ) => {
    const next = new Map(registry.get(atom));
    next.set(key, value);
    registry.set(atom, next);
  };

  const stub: StubRuntimeStateControls = {
    catalogAtom,
    snapshotsAtom: snapshotsByEnvAtom,
    snapshotStatusesAtom: snapshotStatusesByEnvAtom,
    serverConfigsAtom: serverConfigsByEnvAtom,
    connectionStatesAtom: connectionStatesByEnvAtom,
    setSnapshot(environmentId, snapshot, status = "live") {
      setMapEntry(snapshotsByEnvAtom, environmentId, snapshot);
      setMapEntry(snapshotStatusesByEnvAtom, environmentId, status);
    },
    setServerConfig(environmentId, config) {
      setMapEntry(serverConfigsByEnvAtom, environmentId, config);
    },
    setConnectionState(environmentId, state) {
      setMapEntry(connectionStatesByEnvAtom, environmentId, state);
    },
    setSnapshotStatus(environmentId, status) {
      setMapEntry(snapshotStatusesByEnvAtom, environmentId, status);
    },
  };

  // Exhaustive key check against `T3ClientRuntime["atoms"]` so missing top-level namespaces fail tsc.
  const atoms = {
    catalog: catalogSlice,
    pairRemoteEnvironment,
    allShellSnapshotsAtom,
    allShellSnapshotStatusesAtom,
    allServerConfigsAtom,
    allConnectionStatesAtom,
    session: {},
    server: serverSlice,
    providerWorkspaceSnapshotRefresh:
      options.providerWorkspaceSnapshotRefresh ?? (() => defaultRefreshAtom),
    shell: shellSlice,
    shellCommands: shellCommandsSlice,
    environmentProjects: {},
    projects: projectsSlice,
    projectContentSearch,
    threadFamilies: {},
    olderSettledThreads: {},
    threads: {},
    threadDetails: threadDetailsSlice,
    threadCommands: threadCommandsSlice,
    orchestration: orchestrationSlice,
    git: {},
    vcs: vcsSlice,
    filesystem: {},
    pullRequests: pullRequestsSlice,
    issues: issuesSlice,
    issueTrackers: {},
    sourceControl: {},
    terminal: terminalSlice,
    preview: previewSlice,
    peerLinks: peerLinksSlice,
    handoff: handoffSlice,
    auth: authSlice,
    review: {},
  } satisfies Record<keyof RuntimeAtoms, unknown>;

  const runtime = {
    discovered: null,
    hasAuth: false,
    registry,
    stub,
    atoms,
    notifyWakeup() {},
    async dispose() {
      if (disposed) return;
      disposed = true;
      await registry.dispose();
    },
  };

  return runtime as unknown as StubT3ClientRuntime;
}
