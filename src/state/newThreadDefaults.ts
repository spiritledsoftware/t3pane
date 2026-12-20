import {
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type OrchestrationProjectShell,
  type ProjectId,
  type ProviderInteractionMode,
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

const EFFORT_OPTION_IDS = ["effort", "thought_level", "reasoningEffort", "variant"] as const;

function isProviderUsableForProject(
  config: ServerConfig,
  projectId: ProjectId | null,
  instanceId: ProviderInstanceId,
): boolean {
  const provider = config.providers.find((entry) => entry.instanceId === instanceId);
  if (config.providers.length > 0 && (!provider || !provider.enabled)) {
    return false;
  }
  const settings = config.settings;
  if (!settings) return true;
  if (
    projectId !== null &&
    settings.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId]?.enabled === false
  ) {
    return false;
  }
  if (Object.hasOwn(settings.providerInstances, instanceId)) {
    return resolveProjectProviderInstanceEnabled(settings, projectId, instanceId);
  }
  return provider ? provider.enabled : resolveProjectProviderInstanceEnabled(settings, projectId, instanceId);
}

function defaultModelForProvider(provider: ServerProvider): string | null {
  return (
    provider.models.find((model) => model.isDefault && !model.isCustom)?.slug ??
    provider.models.find((model) => !model.isCustom)?.slug ??
    provider.models[0]?.slug ??
    null
  );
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
 * matching T3 Code's project-override -> environment default -> provider default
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
    const provider =
      config.providers.find(
        (entry) =>
          entry.enabled &&
          entry.models.length > 0 &&
          isProviderUsableForProject(config, projectId, entry.instanceId),
      ) ??
      config.providers.find((entry) => entry.enabled && entry.models.length > 0) ??
      config.providers[0];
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

function applyEffortOverride(
  selection: ModelSelection,
  pickedEffort: string | null | undefined,
): ModelSelection {
  if (!pickedEffort) return selection;
  const otherOpts = (selection.options ?? []).filter((opt) => opt.id !== "effort");
  return {
    ...selection,
    options: [...otherOpts, { id: "effort", value: pickedEffort }],
  };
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
  const effortOption = input.pickedEffort
    ? [{ id: "effort", value: input.pickedEffort }]
    : undefined;

  if (input.pickedProvider && input.pickedModel) {
    return {
      instanceId: ProviderInstanceId.make(input.pickedProvider),
      model: input.pickedModel,
      ...(effortOption ? { options: effortOption } : {}),
    };
  }

  if (input.existingSelection) {
    return applyEffortOverride(input.existingSelection, input.pickedEffort);
  }

  const serverDefault = resolveDefaultNewThreadModelSelection(
    input.config,
    input.project,
    input.now,
  );
  if (serverDefault) {
    return applyEffortOverride(serverDefault, input.pickedEffort);
  }

  return {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-sonnet-4-5",
    ...(effortOption ? { options: effortOption } : {}),
  };
}

export function extractSelectionEffortLabel(
  selection: ModelSelection | null | undefined,
  pickedEffort?: string | null,
): string {
  if (pickedEffort) return pickedEffort;
  const options = selection?.options;
  if (!options || options.length === 0) return "";
  for (const id of EFFORT_OPTION_IDS) {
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
