import {
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type OrchestrationProjectShell,
  type ProjectId,
  type ProviderInteractionMode,
  type ProviderOptionDescriptor,
  type RuntimeMode,
  type ServerConfig,
  type ServerProvider,
  type VcsRef,
} from "@t3tools/contracts";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

export type ProjectDefaultsSource = Pick<OrchestrationProjectShell, "id"> &
  LegacyProjectSettingsFields;

export type WorkspaceMode = "local" | "worktree";

export interface DraftThreadOptions {
  readonly workspaceMode?: WorkspaceMode;
  readonly baseBranch?: string | null;
  readonly worktreePath?: string | null;
}

export interface NewThreadStartTurnBootstrap {
  readonly createThread: {
    readonly projectId: ProjectId;
    readonly title: string;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly createdAt: string;
  };
  readonly prepareWorktree?: {
    readonly requireWorktree?: boolean;
    readonly projectCwd: string;
    readonly baseBranch?: string;
    readonly startFromOrigin?: boolean;
  };
  readonly runSetupScript?: boolean;
}

export const REASONING_EFFORT_OPTION_IDS: ReadonlyArray<string> = [
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
  "thought_level",
  "thinking",
];

function isProviderUsableForProject(
  config: ServerConfig,
  projectId: ProjectId | null,
  instanceId: ProviderInstanceId,
): boolean {
  const settings = config.settings;
  const projectOverride =
    projectId !== null
      ? settings?.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId]?.enabled
      : undefined;
  if (projectOverride === false) {
    return false;
  }
  const provider = config.providers.find((entry) => entry.instanceId === instanceId);
  if (config.providers.length > 0 && !provider) {
    return false;
  }
  if (projectOverride === true) {
    return true;
  }
  if (settings && Object.hasOwn(settings.providerInstances, instanceId)) {
    return resolveProjectProviderInstanceEnabled(settings, projectId, instanceId);
  }
  if (provider) {
    return provider.enabled;
  }
  return settings
    ? resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)
    : true;
}

function isProviderAvailable(provider: ServerProvider): boolean {
  const availability = (provider as { availability?: string }).availability;
  return provider.installed !== false && availability !== "unavailable";
}

function isProviderHealthy(provider: ServerProvider): boolean {
  return (
    isProviderAvailable(provider) &&
    provider.status !== "error" &&
    provider.auth?.status !== "unauthenticated"
  );
}

function defaultModelForProvider(provider: ServerProvider): string | null {
  return (
    provider.models.find((model) => model.isDefault && !model.isCustom)?.slug ??
    provider.models.find((model) => !model.isCustom)?.slug ??
    provider.models[0]?.slug ??
    null
  );
}

function resolveModelOptionDescriptors(
  config: ServerConfig | null | undefined,
  selection: Pick<ModelSelection, "instanceId" | "model">,
): ReadonlyArray<ProviderOptionDescriptor> {
  if (!config) return [];
  const provider = config.providers.find((entry) => entry.instanceId === selection.instanceId);
  const model = provider?.models.find((entry) => entry.slug === selection.model);
  return model?.capabilities?.optionDescriptors ?? [];
}

/**
 * Finds the select option descriptor governing reasoning/effort for a model,
 * matching T3 Code's `role === "reasoning"` and `REASONING_EFFORT_OPTION_IDS` rules.
 */
export function resolveReasoningOptionDescriptor(
  config: ServerConfig | null | undefined,
  selection: Pick<ModelSelection, "instanceId" | "model">,
): Extract<ProviderOptionDescriptor, { type: "select" }> | null {
  const selectDescriptors = resolveModelOptionDescriptors(config, selection).filter(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select" && descriptor.options.length > 0,
  );
  const byRole = selectDescriptors.find((descriptor) => descriptor.role === "reasoning");
  if (byRole) return byRole;
  for (const id of REASONING_EFFORT_OPTION_IDS) {
    const match = selectDescriptors.find((descriptor) => descriptor.id === id);
    if (match) return match;
  }
  return null;
}

/**
 * Resolves the wire option `id` used for reasoning/effort on `selection`
 * (e.g. `thought_level` for Antigravity, `reasoningEffort` for Codex, `variant`
 * for OpenCode, or `effort` for Claude).
 */
export function resolveReasoningOptionId(
  config: ServerConfig | null | undefined,
  selection: Pick<ModelSelection, "instanceId" | "model" | "options">,
): string {
  const descriptor = resolveReasoningOptionDescriptor(config, selection);
  if (descriptor) return descriptor.id;
  if (selection.options) {
    for (const id of REASONING_EFFORT_OPTION_IDS) {
      if (selection.options.some((opt) => opt.id === id)) {
        return id;
      }
    }
  }
  return "effort";
}

/**
 * Returns `selection` with its model-appropriate reasoning/effort option updated to `value`,
 * stripping any stale/conflicting reasoning option IDs while preserving all other options.
 */
export function applyReasoningEffortOption(
  selection: ModelSelection,
  value: string | null | undefined,
  config?: ServerConfig | null,
): ModelSelection {
  if (!value) return selection;
  const targetId = resolveReasoningOptionId(config, selection);
  const otherOpts = (selection.options ?? []).filter(
    (opt) => opt.id !== targetId && !REASONING_EFFORT_OPTION_IDS.includes(opt.id),
  );
  return {
    ...selection,
    options: [...otherOpts, { id: targetId, value }],
  };
}

/**
 * Resolves the default workspace mode ("local" | "worktree") for a new thread,
 * honoring project-scoped and environment-level server `defaultThreadEnvMode`
 * before falling back to local TUI preferences.
 */
export function resolveDefaultWorkspaceMode(
  config: ServerConfig | null | undefined,
  project: ProjectDefaultsSource | null | undefined,
  localFallback: WorkspaceMode = "local",
): WorkspaceMode {
  const projectId = project?.id ?? null;
  if (config?.settings) {
    const mode = resolveProjectSettings(config.settings, projectId, project ?? undefined).settings
      .defaultThreadEnvMode;
    if (mode === "worktree" || mode === "local") {
      return mode;
    }
  } else if (project?.defaultThreadEnvMode === "worktree" || project?.defaultThreadEnvMode === "local") {
    return project.defaultThreadEnvMode;
  }
  return localFallback;
}

/**
 * Resolves the active workspace mode for a draft or pre-draft composer:
 *   draft's mode -> explicit user toggle -> server/project default -> local preference.
 */
export function resolveEffectiveWorkspaceMode(input: {
  readonly draftMode?: WorkspaceMode | null;
  readonly workspaceModeExplicit: boolean;
  readonly workspaceMode: WorkspaceMode;
  readonly config: ServerConfig | null | undefined;
  readonly project: ProjectDefaultsSource | null | undefined;
  readonly localFallback: WorkspaceMode;
}): WorkspaceMode {
  if (input.draftMode) return input.draftMode;
  if (input.workspaceModeExplicit) return input.workspaceMode;
  return resolveDefaultWorkspaceMode(input.config, input.project, input.localFallback);
}

/**
 * Resolves whether new worktrees should start from origin for the target project/server.
 */
export function resolveWorktreeStartFromOrigin(
  config: ServerConfig | null | undefined,
  project: ProjectDefaultsSource | null | undefined,
): boolean {
  if (!config?.settings) return true;
  return resolveProjectSettings(config.settings, project?.id ?? null, project ?? undefined).settings
    .newWorktreesStartFromOrigin;
}

/**
 * Resolves the base ref for a new worktree launch: explicit picked branch, else the
 * repository's default local branch, else the current local branch, else "HEAD".
 */
export function resolveWorktreeBaseBranch(
  explicitBranch: string | null | undefined,
  refs?: ReadonlyArray<Pick<VcsRef, "name" | "current" | "isDefault" | "isRemote">> | null,
): string {
  const trimmed = explicitBranch?.trim();
  if (trimmed) return trimmed;
  if (refs && refs.length > 0) {
    const candidate =
      refs.find((ref) => ref.isDefault && !ref.isRemote)?.name ??
      refs.find((ref) => ref.current && !ref.isRemote)?.name ??
      refs.find((ref) => ref.isDefault)?.name ??
      refs.find((ref) => ref.current)?.name;
    const trimmedCandidate = candidate?.trim();
    if (trimmedCandidate) return trimmedCandidate;
  }
  return "HEAD";
}

/**
 * Resolves the server/project default `ModelSelection` for a new thread,
 * matching T3 Code's project-override -> environment default -> healthy provider default
 * -> usage-limit fallback chain.
 */
export function resolveDefaultNewThreadModelSelection(
  config: ServerConfig | null | undefined,
  project: ProjectDefaultsSource | null | undefined,
  now: number = Date.now(),
): ModelSelection | null {
  if (!config) return null;
  const projectId = project?.id ?? null;
  const resolvedSettings = config.settings
    ? resolveProjectSettings(config.settings, projectId, project ?? undefined).settings
    : null;
  const configuredDefault =
    resolvedSettings?.defaultModelSelection ?? project?.defaultModelSelection ?? null;

  let baseDefault: ModelSelection | null = null;
  if (
    configuredDefault !== null &&
    isProviderUsableForProject(config, projectId, configuredDefault.instanceId)
  ) {
    baseDefault = configuredDefault;
  }

  if (baseDefault === null) {
    const usableProviders = config.providers.filter(
      (entry) =>
        entry.models.length > 0 && isProviderUsableForProject(config, projectId, entry.instanceId),
    );
    const provider =
      usableProviders.find(isProviderHealthy) ??
      usableProviders.find((entry) => isProviderAvailable(entry) && entry.status !== "error") ??
      usableProviders[0];
    const model = provider ? defaultModelForProvider(provider) : null;
    if (provider && model) {
      baseDefault = { instanceId: provider.instanceId, model };
    }
  }

  if (baseDefault === null) return null;
  if (!config.settings) return baseDefault;

  const resolution = resolveNewThreadModelSelection({
    defaultSelection: baseDefault,
    fallbackSelection: config.settings.fallbackModelSelection ?? null,
    providers: config.providers,
    settings: config.settings,
    projectId,
    now,
  });
  return resolution.selection ?? baseDefault;
}

/**
 * Single source of truth for resolving the active `ModelSelection` for display,
 * model-picker highlighting, effort stepping, and sending turns:
 *   explicit picker pick -> existing thread selection -> server/project default -> fallback.
 */
export function resolveEffectiveModelSelection(input: {
  readonly config: ServerConfig | null | undefined;
  readonly project?: ProjectDefaultsSource | null;
  readonly existingSelection?: ModelSelection | null;
  readonly pickedProvider?: string | null;
  readonly pickedModel?: string | null;
  readonly pickedEffort?: string | null;
  readonly now?: number;
}): ModelSelection {
  if (input.pickedProvider && input.pickedModel) {
    const base: ModelSelection = {
      instanceId: ProviderInstanceId.make(input.pickedProvider),
      model: input.pickedModel,
    };
    return applyReasoningEffortOption(base, input.pickedEffort, input.config);
  }

  if (input.existingSelection) {
    return applyReasoningEffortOption(input.existingSelection, input.pickedEffort, input.config);
  }

  const serverDefault = resolveDefaultNewThreadModelSelection(
    input.config,
    input.project,
    input.now,
  );
  if (serverDefault) {
    return applyReasoningEffortOption(serverDefault, input.pickedEffort, input.config);
  }

  const fallback: ModelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-sonnet-4-5",
  };
  return applyReasoningEffortOption(fallback, input.pickedEffort, input.config);
}

export function extractSelectionEffortLabel(
  selection: ModelSelection | null | undefined,
  pickedEffort?: string | null,
  config?: ServerConfig | null,
): string {
  if (pickedEffort) return pickedEffort;
  const options = selection?.options;
  if (!selection || !options || options.length === 0) return "";
  const preferredId = resolveReasoningOptionId(config, selection);
  const preferred = options.find((opt) => opt.id === preferredId);
  if (preferred && typeof preferred.value === "string") {
    return preferred.value;
  }
  for (const id of REASONING_EFFORT_OPTION_IDS) {
    const match = options.find((opt) => opt.id === id);
    if (match && typeof match.value === "string") {
      return match.value;
    }
  }
  return "";
}

/**
 * Builds the `startTurn` `bootstrap` payload for creating a brand-new thread in either
 * local checkout, reused existing worktree, or a newly prepared worktree.
 */
export function buildNewThreadStartTurnBootstrap(input: {
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly workspaceMode: WorkspaceMode;
  readonly baseBranch: string | null | undefined;
  readonly explicitWorktreePath: string | null | undefined;
  readonly startFromOrigin: boolean;
  readonly createdAt?: string;
}): NewThreadStartTurnBootstrap {
  const useWorktree = input.workspaceMode === "worktree";
  const reusedWorktreePath =
    useWorktree && input.explicitWorktreePath?.trim()
      ? input.explicitWorktreePath.trim()
      : null;
  const prepareNewWorktree = useWorktree && reusedWorktreePath === null;
  const resolvedBaseBranch = prepareNewWorktree
    ? resolveWorktreeBaseBranch(input.baseBranch)
    : (input.baseBranch?.trim() || null);

  return {
    createThread: {
      projectId: input.projectId,
      title: input.title,
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      branch: useWorktree ? resolvedBaseBranch : null,
      worktreePath: reusedWorktreePath,
      createdAt: input.createdAt ?? new Date().toISOString(),
    },
    ...(prepareNewWorktree
      ? {
          prepareWorktree: {
            requireWorktree: true,
            projectCwd: input.projectCwd,
            baseBranch: resolvedBaseBranch!,
            ...(input.startFromOrigin ? { startFromOrigin: true } : {}),
          },
          runSetupScript: true,
        }
      : {}),
  };
}
