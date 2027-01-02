import { pathToFiletype, type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ProjectId,
  type EnvironmentId,
  type PullRequestSummary,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal, untrack } from "solid-js";
import { getTuiKeybindingsPath } from "../../runtime/paths.ts";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { getCommandMetadata } from "../../state/keybindingCommands.ts";
import {
  createTuiKeyContext,
  formatLeaderDisplay,
  formatPrefixHeader,
  getCheatsheetKeybindingRows,
  validateLeaderKeyChord,
} from "../../state/keybindings.ts";
import { extractSelectionEffortLabel } from "../../state/newThreadDefaults.ts";
import {
  rankProjectsForSwitcher,
  type ProjectSwitchSummary,
} from "../../state/projectScope.ts";
import {
  partitionPresentedSidebarThreads,
  presentSidebarThreads,
  resolveSnoozeActionState,
} from "../../state/sidebarThreads.ts";
import { runCheckedAtomCommand } from "../../state/threadExecution.ts";
import { isThreadSettled, presentThreadForStatus } from "../../state/threadStatus.ts";
import { filterListedThreads } from "../../state/threadVisibility.ts";
import {
  formatRelativeTime,
  toneColor,
  truncateText,
  useSurfaceKeyContext,
  useT3Ui,
  type ScopedProject,
  type ScopedThread,
} from "../context.tsx";
import { AutoScrollBox, HighlightedText, QuietAction, RailBlock, TextInput } from "../components/Primitives.tsx";
import { fuzzyFilterRank, fuzzyMatch } from "../fuzzy.ts";
import {
  chunkKeymapGridRows,
  computeKeymapGridLayout,
  formatKeymapGridCell,
} from "../overlays/keymapGrid.ts";
import {
  computePickerDetailMaxCols,
  computeProjectDetailMaxCols,
  formatBranchPickerRowMeta,
  formatEffortRowLabel,
  formatPickerGroupLabel,
  formatProjectCount,
  formatProjectPickerDetail,
  formatThreadCount,
  resolvePickerEmptyMessage,
  shouldShowGroupInLeftList,
  truncatePathKeepLeafWithHighlights,
} from "../overlays/pickerRowFormat.ts";
import {
  buildModelPreviewInfo,
  formatDisplayPath,
  shouldUseSplitPicker,
  sliceFilePreview,
  truncatePathKeepLeaf,
} from "../overlays/telescopePreview.ts";
import { listAvailableThemes, resolveTuiTheme } from "../theme/palette.ts";

type PickerPreview =
  | { readonly kind: "thread"; readonly scoped: ScopedThread }
  | {
      readonly kind: "project";
      readonly summary: ProjectSwitchSummary<ScopedProject, ScopedThread>;
    }
  | {
      readonly kind: "all-projects";
      readonly summaries: ReadonlyArray<ProjectSwitchSummary<ScopedProject, ScopedThread>>;
      readonly totalThreads: number;
    }
  | { readonly kind: "file"; readonly path: string; readonly line?: number; readonly matchText?: string }
  | { readonly kind: "pr"; readonly pr: PullRequestSummary }
  | {
      readonly kind: "model";
      readonly provider: ServerProvider;
      readonly model: ServerProvider["models"][number];
    }
  | {
      readonly kind: "theme";
      readonly themeId: string;
      readonly themeLabel: string;
      readonly customThemes: ReadonlyArray<ThemeDefinition>;
    };

interface PickerEntry {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly detail?: string;
  readonly shortcut?: string;
  readonly matchIndices?: ReadonlyArray<number>;
  readonly preview?: PickerPreview;
  readonly onSelect: () => void | boolean | Promise<void | boolean>;
}

const EFFORT_LEVELS = [
  { id: "low", label: "Low", detail: "Fastest responses, minimal reasoning tokens" },
  { id: "medium", label: "Medium", detail: "Balanced speed & reasoning depth" },
  { id: "high", label: "High", detail: "Deep reasoning for complex engineering tasks" },
  { id: "xhigh", label: "Extra High (xhigh)", detail: "Maximum reasoning depth for hard problems" },
] as const;

function ProjectLivePreview(props: {
  readonly summary: ProjectSwitchSummary<ScopedProject, ScopedThread>;
  readonly previewCols: number;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const proj = () => props.summary.scoped;
  const multiEnv = () => ui.environmentIds().length > 1;
  const isLocalEnv = () =>
    ui.localEnvironmentId() !== null && proj().environmentId === ui.localEnvironmentId();
  const isSelected = () => {
    const sel = ui.appState.selectedProjectRef();
    return (
      sel !== null &&
      sel.environmentId === proj().environmentId &&
      sel.projectId === proj().project.id
    );
  };
  const cols = () => Math.max(20, props.previewCols);

  return (
    <box flexDirection="column" gap={1} width="100%">
      <box flexDirection="row" justifyContent="space-between" gap={1} width="100%" overflow="hidden">
        <text fg={c().text} flexShrink={1} wrapMode="none">
          <strong>
            {truncateText(proj().project.title, Math.max(10, cols() - (isSelected() ? 16 : 2)))}
          </strong>
        </text>
        <Show when={isSelected()}>
          <text fg={c().accent} flexShrink={0} wrapMode="none">
            {`${ui.icons().done} active filter`}
          </text>
        </Show>
      </box>
      <text fg={c().textMuted} wrapMode="none">
        {truncatePathKeepLeaf(formatDisplayPath(proj().project.workspaceRoot, isLocalEnv()), cols())}
      </text>
      <box flexDirection="row" gap={2} flexWrap="wrap">
        <text fg={props.summary.activeCount > 0 ? c().accent : c().textMuted}>
          {`${props.summary.activeCount} active`}
        </text>
        <Show when={props.summary.workingCount > 0}>
          <text fg={ui.theme().semantic.info}>
            {`${ui.icons().running} ${props.summary.workingCount} working`}
          </text>
        </Show>
        <text fg={c().textMuted}>{`${props.summary.settledCount} settled`}</text>
        <Show when={multiEnv()}>
          <text fg={c().textMuted}>{`${ui.icons().server} ${proj().environmentLabel}`}</text>
        </Show>
      </box>

      <Show
        when={props.summary.recentThreads.length > 0}
        fallback={
          <RailBlock railColor={c().border}>
            <text fg={c().textMuted}>No threads in this project yet.</text>
            <text fg={c().textMuted}>Press Enter or Alt+N to start a new thread here.</text>
          </RailBlock>
        }
      >
        <box flexDirection="column" gap={0} width="100%">
          <text fg={c().textMuted}>
            <strong>Recent threads</strong>
          </text>
          <For each={props.summary.recentThreads.slice(0, 6)}>
            {(entry) => {
              const badge = () => ui.resolveThreadBadge(entry.item);
              const relTime = () =>
                formatRelativeTime(entry.item.thread.updatedAt, ui.snoozeWakeClock());
              return (
                <box flexDirection="row" justifyContent="space-between" gap={1} width="100%" height={1}>
                  <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
                    <text fg={toneColor(ui.theme(), badge().tone)} flexShrink={0} wrapMode="none">
                      {badge().icon}
                    </text>
                    <text fg={c().text} wrapMode="none">
                      {truncateText(entry.item.thread.title, Math.max(10, cols() - relTime().length - 4))}
                    </text>
                  </box>
                  <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                    {relTime()}
                  </text>
                </box>
              );
            }}
          </For>
        </box>
      </Show>

      <Show when={proj().project.scripts.length > 0}>
        <box flexDirection="column" gap={0} width="100%">
          <text fg={c().textMuted}>
            <strong>Scripts</strong>
          </text>
          <text fg={c().text} wrapMode="none">
            {truncateText(
              proj()
                .project.scripts.slice(0, 5)
                .map((s) => s.name)
                .join(" · "),
              cols(),
            )}
          </text>
        </box>
      </Show>
    </box>
  );
}

function AllProjectsLivePreview(props: {
  readonly summaries: ReadonlyArray<ProjectSwitchSummary<ScopedProject, ScopedThread>>;
  readonly totalThreads: number;
  readonly previewCols: number;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const cols = () => Math.max(20, props.previewCols);
  const activeTotal = () => props.summaries.reduce((acc, s) => acc + s.activeCount, 0);
  const workingTotal = () => props.summaries.reduce((acc, s) => acc + s.workingCount, 0);

  return (
    <box flexDirection="column" gap={1} width="100%">
      <text fg={c().text}>
        <strong>All Projects</strong>
      </text>
      <text fg={c().textMuted}>
        Show threads across every project in the sidebar and thread switcher.
      </text>
      <box flexDirection="row" gap={2} flexWrap="wrap">
        <text fg={c().accent}>{formatProjectCount(props.summaries.length)}</text>
        <text fg={c().text}>{`${activeTotal()} active`}</text>
        <Show when={workingTotal() > 0}>
          <text fg={ui.theme().semantic.info}>
            {`${ui.icons().running} ${workingTotal()} working`}
          </text>
        </Show>
        <text fg={c().textMuted}>{`${props.totalThreads} total`}</text>
      </box>
      <Show when={props.summaries.length > 0}>
        <box flexDirection="column" gap={0} width="100%">
          <text fg={c().textMuted}>
            <strong>Most recent</strong>
          </text>
          <For each={props.summaries.slice(0, 6)}>
            {(s) => {
              const countStr = () =>
                s.activeCount > 0 ? `${s.activeCount} active` : formatThreadCount(s.totalCount);
              return (
                <box flexDirection="row" justifyContent="space-between" gap={1} width="100%" height={1}>
                  <text fg={c().text} flexShrink={1} wrapMode="none">
                    {truncateText(s.scoped.project.title, Math.max(10, cols() - countStr().length - 2))}
                  </text>
                  <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                    {countStr()}
                  </text>
                </box>
              );
            }}
          </For>
        </box>
      </Show>
    </box>
  );
}

function ThreadLivePreview(props: { readonly scoped: ScopedThread }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const badge = () => ui.resolveThreadBadge(props.scoped);

  const items = useDynamicAtom(
    ui.runtime.registry,
    () =>
      ui.runtime.atoms.threadDetails.isolatedTimelineVisibleTurnItemsAtom({
        environmentId: props.scoped.environmentId,
        threadId: props.scoped.thread.id,
      }),
    [],
  );

  const recentTurns = createMemo(() =>
    items()
      .filter(
        ({ item }) =>
          item.type === "user_message" ||
          item.type === "assistant_message" ||
          item.type === "proposed_plan",
      )
      .slice(-6),
  );

  return (
    <box flexDirection="column" gap={1} width="100%">
      <text fg={c().text}>
        <strong>{props.scoped.thread.title}</strong>
      </text>
      <box flexDirection="row" gap={2} flexWrap="wrap">
        <text fg={toneColor(ui.theme(), badge().tone)}>
          {`${badge().icon} ${badge().label}`}
        </text>
        <Show when={props.scoped.project}>
          <text fg={c().textMuted}>{props.scoped.project!.title}</text>
        </Show>
        <Show when={props.scoped.thread.branch}>
          <text fg={c().accent}>{`${ui.icons().branch} ${props.scoped.thread.branch}`}</text>
        </Show>
        <text fg={c().textMuted}>{formatRelativeTime(props.scoped.thread.updatedAt)}</text>
      </box>
      <Show when={props.scoped.thread.modelSelection}>
        {(ms) => (
          <text fg={c().textMuted}>
            {`${ui.icons().model} ${ms().instanceId}/${ms().model} · ${props.scoped.thread.runtimeMode}`}
          </text>
        )}
      </Show>

      <Show
        when={recentTurns().length > 0}
        fallback={
          <Show
            when={props.scoped.thread.latestVisibleMessage?.text}
            fallback={<text fg={c().textMuted}>No turns yet.</text>}
          >
            {(snippet) => (
              <RailBlock railColor={c().border}>
                <text fg={c().text}>{truncateText(snippet(), 420)}</text>
              </RailBlock>
            )}
          </Show>
        }
      >
        <For each={recentTurns()}>
          {({ item }) => {
            const isUser = item.type === "user_message";
            const raw =
              item.type === "proposed_plan"
                ? (item.markdown ?? "")
                : item.type === "user_message" || item.type === "assistant_message"
                  ? item.text
                  : "";
            return (
              <RailBlock railColor={isUser ? c().accent : c().border}>
                <text fg={isUser ? c().accent : c().textMuted}>
                  <strong>{isUser ? "You" : item.type === "proposed_plan" ? "Plan" : "T3"}</strong>
                </text>
                <text fg={c().text}>{truncateText(raw.replace(/\s+/g, " ").trim(), 220)}</text>
              </RailBlock>
            );
          }}
        </For>
      </Show>
    </box>
  );
}

function FileLivePreview(props: {
  readonly envId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly filePath: string;
  readonly focusLine?: number;
  readonly matchText?: string;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  const contentRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (!props.envId || !props.cwd || !props.filePath) return null;
      return ui.runtime.atoms.projects.readFile({
        environmentId: props.envId,
        input: { cwd: props.cwd, relativePath: props.filePath },
      });
    },
    AsyncResult.initial(),
  );

  const slice = createMemo(() => {
    const res = contentRes();
    if (res._tag !== "Success" || typeof res.value.contents !== "string") return null;
    return sliceFilePreview(res.value.contents, props.focusLine, 26);
  });

  const filetype = createMemo(() => pathToFiletype(props.filePath) ?? undefined);

  return (
    <box flexDirection="column" gap={1} width="100%">
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <text fg={c().accent} wrapMode="none">
          <strong>
            {`${ui.fileIcon(props.filePath)} ${truncateText(props.filePath, 44)}`}
          </strong>
        </text>
        <Show when={slice()}>
          {(s) => (
            <text fg={c().textMuted} flexShrink={0}>
              {`L${s().startLine}–${s().endLine}/${s().totalLines}`}
            </text>
          )}
        </Show>
      </box>
      <Show when={props.focusLine !== undefined && props.matchText}>
        <RailBlock railColor={c().accent} bg={c().surfaceRaised}>
          <text fg={c().accent}>{`Match L${props.focusLine}`}</text>
          <text fg={c().text}>{truncateText(props.matchText!, 76)}</text>
        </RailBlock>
      </Show>
      <Show
        when={slice()}
        fallback={
          <text fg={c().textMuted}>
            {contentRes()._tag === "Failure" ? "Binary or unreadable file." : "Loading preview…"}
          </text>
        }
      >
        {(s) => (
          <code content={s().code} filetype={filetype()} syntaxStyle={ui.syntaxStyle()} />
        )}
      </Show>
    </box>
  );
}

function PrLivePreview(props: { readonly pr: PullRequestSummary }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const pr = () => props.pr;
  const stateColor = () =>
    pr().state === "open"
      ? ui.theme().semantic.success
      : pr().state === "merged"
        ? ui.theme().semantic.guest
        : c().error;

  return (
    <box flexDirection="column" gap={1} width="100%">
      <text fg={c().text}>
        <a href={pr().url}>
          <strong>{`#${pr().number} ${pr().title}`}</strong>
        </a>
      </text>
      <box flexDirection="row" gap={2} flexWrap="wrap">
        <text fg={stateColor()}>
          <strong>{pr().state.toUpperCase()}</strong>
        </text>
        <Show when={pr().isDraft}>
          <text fg={c().textMuted}>draft</text>
        </Show>
        <text fg={c().textMuted}>{pr().repository}</text>
        <text fg={c().textMuted}>{`@${pr().author?.login ?? "unknown"}`}</text>
        <text fg={c().textMuted}>{formatRelativeTime(pr().updatedAt)}</text>
      </box>
      <Show when={pr().headBranch || pr().baseBranch}>
        <text fg={c().accent}>
          {`${ui.icons().branch} ${pr().headBranch ?? "?"} → ${pr().baseBranch ?? "?"}`}
        </text>
      </Show>
      <Show when={pr().stack}>
        {(st) => (
          <text fg={ui.theme().semantic.indigo}>
            {`Stack ${st().position}/${st().size}`}
          </text>
        )}
      </Show>
      <text fg={ui.theme().semantic.info}>
        <a href={pr().url}>{pr().url}</a>
      </text>
      <text fg={c().textMuted}>Enter opens PR in Pull Requests view.</text>
    </box>
  );
}

function ModelLivePreview(props: {
  readonly provider: ServerProvider;
  readonly model: ServerProvider["models"][number];
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const info = createMemo(() => buildModelPreviewInfo(props.provider, props.model));

  return (
    <box flexDirection="column" gap={1} width="100%">
      <text fg={c().text}>
        <strong>{info().title}</strong>
      </text>
      <text fg={c().accent}>{info().slug}</text>
      <RailBlock railColor={info().enabled ? ui.theme().semantic.success : c().warning}>
        <text fg={c().text}>{`Provider: ${info().providerLabel} (${info().driver})`}</text>
        <text fg={info().enabled ? ui.theme().semantic.success : c().warning}>
          {`Status: ${info().status}${info().enabled ? " · enabled" : " · disabled"}`}
        </text>
        <Show when={info().contextWindow}>
          <text fg={c().textMuted}>{`Context window: ${info().contextWindow}`}</text>
        </Show>
      </RailBlock>
      <box flexDirection="column" gap={0}>
        <text fg={c().textMuted}>
          <strong>Effort levels</strong>
        </text>
        <text fg={c().text}>{info().effortLevels.join(" · ")}</text>
      </box>
      <Show when={info().capabilities.length > 0}>
        <box flexDirection="column" gap={0}>
          <text fg={c().textMuted}>
            <strong>Capabilities</strong>
          </text>
          <text fg={c().text}>{info().capabilities.join(" · ")}</text>
        </box>
      </Show>
    </box>
  );
}

function ThemeLivePreview(props: {
  readonly themeId: string;
  readonly themeLabel: string;
  readonly customThemes: ReadonlyArray<ThemeDefinition>;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const ansiActive = () => ui.appState.tuiSettings().ansiColors;
  const resolved = createMemo(() =>
    resolveTuiTheme(
      props.themeId,
      ui.appState.preferences().appearance,
      props.customThemes,
      {
        transparentBackground: false,
        ansiColors: ansiActive(),
      },
    ),
  );
  const pc = () => resolved().colors;
  const ps = () => resolved().semantic;

  const swatches = createMemo(() => [
    { label: "canvas", color: pc().canvas },
    { label: "surface", color: pc().surfaceRaised },
    { label: "text", color: pc().text },
    { label: "accent", color: pc().accent },
    { label: "warn", color: pc().warning },
    { label: "err", color: pc().error },
  ]);

  return (
    <box flexDirection="column" gap={1} width="100%">
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <text fg={c().text}>
          <strong>{props.themeLabel}</strong>
        </text>
        <text fg={c().textMuted}>{resolved().appearance}</text>
      </box>

      <Show when={ansiActive()}>
        <text fg={c().warning}>
          ANSI-16 palette active — disables custom hex themes until toggled off
        </text>
      </Show>

      {/* Swatch Strip */}
      <box flexDirection="row" gap={1} flexWrap="wrap">
        <For each={swatches()}>
          {(sw) => (
            <box flexDirection="row" gap={0} flexShrink={0}>
              <text fg={sw.color}>{"██"}</text>
              <text fg={c().textMuted}>{` ${sw.label}`}</text>
            </box>
          )}
        </For>
      </box>

      {/* Mini Live TUI Surface Mockup rendered in the hovered theme's palette */}
      <box
        flexDirection="column"
        width="100%"
        backgroundColor={pc().canvas}
        border={true}
        borderStyle="rounded"
        borderColor={pc().border}
        padding={1}
        gap={1}
      >
        <box
          flexDirection="row"
          justifyContent="space-between"
          width="100%"
          backgroundColor={pc().toolbar}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={pc().accent}>
            <strong>t3pane</strong>
          </text>
          <text fg={pc().textMuted}>main · +14 -3</text>
        </box>

        <box
          flexDirection="column"
          border={["left"]}
          borderColor={pc().accent}
          backgroundColor={pc().messageSurface}
          paddingLeft={1}
        >
          <text fg={pc().accent}>
            <strong>You</strong>
          </text>
          <text fg={pc().messageForeground}>Refactor fuzzy picker highlights</text>
        </box>

        <box flexDirection="column" gap={0}>
          <text fg={pc().textMuted}>
            <strong>T3</strong>
          </text>
          <text fg={pc().text}>Added smart-case subsequence matching:</text>
          <box flexDirection="column" backgroundColor={pc().codeBackground} paddingLeft={1}>
            <text fg={ps().diffRemoveFg} bg={ps().diffRemoveBg}>
              {"- return text.includes(q);"}
            </text>
            <text fg={ps().diffAddFg} bg={ps().diffAddBg}>
              {"+ return fuzzyMatch(q, text);"}
            </text>
          </box>
        </box>

        <box flexDirection="row" justifyContent="space-between" width="100%" backgroundColor={pc().chrome}>
          <box backgroundColor={ps().success}>
            <text fg={pc().accentSurfaceForeground}>
              <strong>{" INSERT "}</strong>
            </text>
          </box>
          <text fg={pc().accent}>{"◈ gemini-4-neon"}</text>
          <text fg={ps().success}>{"▓▓▓░░ 42%"}</text>
        </box>
      </box>

      <text fg={c().textMuted}>Enter applies theme · Alt+Shift+A toggles dark/light</text>
    </box>
  );
}

export function OverlaySurface(props: { readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const mode = () => ui.appState.overlay();

  let keymapScrollRef: ScrollBoxRenderable | undefined;
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [modelPickerProviderId, setModelPickerProviderId] = createSignal<string | null>(null);
  const [addProjectPath, setAddProjectPath] = createSignal(process.cwd());
  const [addProjectTitle, setAddProjectTitle] = createSignal("");
  const [addProjectField, setAddProjectField] = createSignal<"path" | "title">("path");
  let addProjectSubmitting = false;
  let handoffSubmitting = false;

  useSurfaceKeyContext("overlay", () => {
    const k = mode().kind;
    return {
      active: k !== "none",
      editableFocus: k !== "none" && k !== "keymap-cheatsheet" && k !== "confirm",
    };
  });

  // Reset search & selection whenever overlay mode changes
  createEffect(() => {
    const m = mode();
    setSelectedIdx(0);
    setModelPickerProviderId(null);
    setQuery(m.kind === "command-palette" ? (m.initialQuery ?? "") : "");
    if (m.kind === "add-project") {
      setAddProjectField("path");
    }
  });

  const activeEnvId = createMemo(
    () =>
      ui.activeThreadShell()?.environmentId ??
      ui.activeProject()?.environmentId ??
      ui.primaryEnvId(),
  );

  const activeCwd = createMemo(
    () =>
      ui.activeThreadShell()?.thread.worktreePath ??
      ui.activeProject()?.project.workspaceRoot ??
      null,
  );

  // Live VCS refs query when Branch Picker is open
  const vcsRefsResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (mode().kind !== "branch-picker") return null;
      const envId = activeEnvId();
      const cwd = activeCwd();
      if (!envId || !cwd) return null;
      return ui.runtime.atoms.vcs.listRefs({ environmentId: envId, input: { cwd } });
    },
    AsyncResult.initial(),
  );

  // Live project content search when Content Search overlay is open
  const contentSearchResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (mode().kind !== "content-search") return null;
      const envId = activeEnvId();
      const cwd = activeCwd();
      const q = query().trim();
      if (!envId || !cwd || q.length < 2) return null;
      return ui.runtime.atoms.projectContentSearch({
        environmentId: envId,
        input: {
          cwd,
          query: q,
          limit: 40,
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
        },
      });
    },
    AsyncResult.initial(),
  );

  // Live workspace file search when File Picker is open
  const fileSearchResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (mode().kind !== "file-picker") return null;
      const envId = activeEnvId();
      const cwd = activeCwd();
      if (!envId || !cwd) return null;
      return ui.runtime.atoms.projects.searchEntries({
        environmentId: envId,
        input: { cwd, query: query().trim(), limit: 60 },
      });
    },
    AsyncResult.initial(),
  );

  // Live Pull Requests list when PR Picker is open
  const prPickerResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (mode().kind !== "pr-picker") return null;
      const envId = activeEnvId();
      if (!envId) return null;
      return ui.runtime.atoms.pullRequests.list({
        environmentId: envId,
        input: {
          state: "open",
          involvement: "all",
          limit: 50,
        },
      });
    },
    AsyncResult.initial(),
  );

  // Live handoff options when Handoff modal is open
  const handoffOptionsResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const m = mode();
      if (m.kind !== "handoff") return null;
      return ui.runtime.atoms.handoff.options({
        environmentId: m.environmentId,
        input: { threadId: m.threadId },
      });
    },
    AsyncResult.initial(),
  );

  const close = () => {
    void ui.surfaceManager.closeOverlay();
  };

  const splitCandidateCols = () =>
    props.standalone ? dims().width : Math.floor(dims().width * 0.86);
  const canSplitTelescope = () => shouldUseSplitPicker(splitCandidateCols());
  const overlayColsForSplit = (split: boolean) =>
    props.standalone ? dims().width : Math.floor(dims().width * (split ? 0.86 : 0.76));
  const leftListInnerColsForSplit = (split: boolean) => {
    const inner = Math.max(24, overlayColsForSplit(split) - 2);
    const pane = split ? Math.floor(inner * 0.46) : inner;
    return Math.max(20, pane - 3);
  };

  // Memoize project-picker aggregation independently of `query()` so typing stays O(P).
  // Always includes all connected environments so users are never trapped by an env filter.
  const projectPickerData = createMemo(() => {
    if (mode().kind !== "project-picker") {
      return {
        summaries: [] as ProjectSwitchSummary<ScopedProject, ScopedThread>[],
        totalThreads: 0,
        multiEnv: false,
      };
    }
    const allListedForPicker = partitionPresentedSidebarThreads(
      presentSidebarThreads(filterListedThreads(ui.allThreads()), ui.threadStatusContext()),
      {
        nowMs: ui.snoozeWakeClock(),
        boringSidebar: ui.appState.preferences().boringSidebar,
      },
    ).ordered;
    const summaries = rankProjectsForSwitcher(
      ui.allProjects(),
      allListedForPicker,
      ui.snoozeWakeClock(),
    );
    return {
      summaries,
      totalThreads: allListedForPicker.length,
      multiEnv: ui.environmentIds().length > 1,
    };
  });

  const entries = createMemo<ReadonlyArray<PickerEntry>>(() => {
    const m = mode();
    const q = query().trim();

    if (m.kind === "project-picker") {
      const { summaries, totalThreads, multiEnv } = projectPickerData();
      const currentRef = ui.appState.selectedProjectRef();
      const donePrefix = `${ui.icons().done} `;
      const runningGlyph = ui.icons().running;

      const split = canSplitTelescope();
      const listCols = leftListInnerColsForSplit(split);
      const showGroup = shouldShowGroupInLeftList("project-picker", split, listCols);
      const detailMaxCols = computeProjectDetailMaxCols(listCols, split, showGroup);
      const allProjectsEntry: PickerEntry = {
        id: "proj:__all__",
        group: "Scope",
        label: `${currentRef === null && ui.appState.selectedEnvFilter() === null ? donePrefix : ""}${ui.icons().projects} All Projects`,
        detail: formatThreadCount(totalThreads),
        preview: { kind: "all-projects", summaries, totalThreads },
        onSelect: () => {
          ui.switchProject(null, { clearEnvFilter: true });
        },
      };

      const projectItems = summaries.map((summary) => {
        const proj = summary.scoped;
        const isCurrent =
          currentRef !== null &&
          currentRef.environmentId === proj.environmentId &&
          currentRef.projectId === proj.project.id;
        const prefix = isCurrent ? donePrefix : "";
        const rawLabel = proj.project.title;
        const detail = formatProjectPickerDetail({
          environmentLabel: proj.environmentLabel,
          multiEnv,
          totalCount: summary.totalCount,
          activeCount: summary.activeCount,
          workingCount: summary.workingCount,
          runningGlyph,
          maxCols: detailMaxCols,
        });
        return {
          summary,
          rawLabel,
          prefixLen: prefix.length,
          entry: {
            id: `proj:${proj.environmentId}:${proj.project.id}`,
            group: "Project",
            label: `${prefix}${rawLabel}`,
            detail,
            preview: { kind: "project" as const, summary },
            onSelect: () => {
              ui.switchProject({
                environmentId: proj.environmentId,
                projectId: proj.project.id,
              });
            },
          },
        };
      });

      const addProjectEntry: PickerEntry = {
        id: "proj:__add__",
        group: "Action",
        label: `${ui.icons().plus} Add Project…`,
        detail: "Register a workspace folder",
        onSelect: () => ui.surfaceManager.openOverlay({ kind: "add-project" }),
      };

      if (!q) {
        return [allProjectsEntry, ...projectItems.map((p) => p.entry), addProjectEntry];
      }

      const ranked = fuzzyFilterRank(
        projectItems,
        q,
        (p) => p.rawLabel,
        (p) => `${p.summary.scoped.project.workspaceRoot} ${p.summary.scoped.environmentLabel}`,
      ).map(({ item, indices }) => ({
        ...item.entry,
        matchIndices: indices.map((i) => i + item.prefixLen),
      }));

      const out: PickerEntry[] = [];
      const allMatch = fuzzyMatch(q, "All Projects");
      if (allMatch) {
        const isAllSelected = currentRef === null && ui.appState.selectedEnvFilter() === null;
        const offset = (isAllSelected ? donePrefix.length : 0) + ui.icons().projects.length + 1;
        out.push({
          ...allProjectsEntry,
          matchIndices: allMatch.indices.map((i) => i + offset),
        });
      }
      out.push(...ranked);
      const addMatch = fuzzyMatch(q, "Add Project");
      if (addMatch) {
        out.push({
          ...addProjectEntry,
          matchIndices: addMatch.indices.map((i) => i + ui.icons().plus.length + 1),
        });
      }
      return out;
    }

    if (m.kind === "thread-switcher") {
      return fuzzyFilterRank(
        ui.listedThreads(),
        q,
        (t) => t.thread.title,
        (t) => `${t.project?.title ?? ""} ${t.thread.branch ?? ""}`,
      )
        .slice(0, 60)
        .map(({ item: t, indices }) => ({
          id: `th:${t.environmentId}:${t.thread.id}`,
          group: t.project?.title ?? "thread",
          label: t.thread.title,
          detail: formatRelativeTime(t.thread.updatedAt),
          matchIndices: indices,
          preview: { kind: "thread", scoped: t },
          onSelect: () => {
            ui.appState.selectThread(t.environmentId, t.thread.id);
          },
        }));
    }

    if (m.kind === "pr-picker") {
      const res = prPickerResult();
      const list = res._tag === "Success" ? res.value.entries : [];
      return fuzzyFilterRank(
        list,
        q,
        (pr) => `#${pr.number} ${pr.title}`,
        (pr) => `${pr.repository} ${pr.author?.login ?? ""}`,
      )
        .slice(0, 50)
        .map(({ item: pr, indices }) => ({
          id: pr.url,
          group: pr.repository,
          label: `#${pr.number} ${pr.title}`,
          detail: `@${pr.author?.login ?? "?"}`,
          matchIndices: indices,
          preview: { kind: "pr", pr },
          onSelect: async () => {
            ui.appState.setSelectedPrUrl(pr.url);
            await ui.surfaceManager.openSurface("pull-requests");
          },
        }));
    }

    if (m.kind === "command-palette") {
      const actionsOnly = q.startsWith(">");
      const term = actionsOnly ? q.slice(1).trim() : q;
      const tui = ui.appState.tuiSettings();

      const actions: PickerEntry[] = [
        { id: "act:project-picker", group: "Pickers", label: "Switch Project (Telescope)…", shortcut: "Alt+O", onSelect: () => ui.surfaceManager.openOverlay({ kind: "project-picker" }) },
        { id: "act:threads", group: "Pickers", label: "Switch Thread (Telescope)…", shortcut: "SPC t", onSelect: () => ui.surfaceManager.openOverlay({ kind: "thread-switcher" }) },
        { id: "act:file-picker", group: "Pickers", label: "Go to File (Telescope)…", shortcut: "Ctrl+P", onSelect: () => ui.surfaceManager.openOverlay({ kind: "file-picker" }) },
        { id: "act:content-search", group: "Pickers", label: "Search Project Contents (Telescope)…", shortcut: "SPC /", onSelect: () => ui.surfaceManager.openOverlay({ kind: "content-search" }) },
        { id: "act:pr-picker", group: "Pickers", label: "Pick Pull Request (Telescope)…", shortcut: "SPC r", onSelect: () => ui.surfaceManager.openOverlay({ kind: "pr-picker" }) },
        { id: "act:new", group: "Actions", label: "New thread", shortcut: "SPC n", onSelect: () => ui.dispatchCommand("chat.new") },
        { id: "act:sidebar", group: "Actions", label: "Toggle / Open Sidebar", shortcut: "Ctrl+B", onSelect: () => ui.dispatchCommand("sidebar.toggle") },
        { id: "act:sidebar-focus", group: "Actions", label: "Focus Sidebar", shortcut: "Alt+B", onSelect: () => ui.dispatchCommand("sidebar.focus") },
        { id: "act:diff", group: "Actions", label: "Toggle Diffs pane", shortcut: "g d", onSelect: () => ui.dispatchCommand("diff.toggle") },
        { id: "act:files", group: "Actions", label: "Toggle Files explorer", shortcut: "g f", onSelect: () => ui.dispatchCommand("files.toggle") },
        { id: "act:term", group: "Actions", label: "Open Terminal", shortcut: "g t", onSelect: () => ui.dispatchCommand("terminal.toggle") },
        { id: "act:details", group: "Actions", label: "Toggle Thread Details", shortcut: "Alt+I", onSelect: () => ui.dispatchCommand("threadPanel.toggle") },
        { id: "act:close-pane", group: "Actions", label: "Close Active Secondary Pane", shortcut: "Alt+W", onSelect: () => ui.dispatchCommand("rightPanel.close") },
        { id: "act:prs", group: "Views", label: "Pull Requests", shortcut: "g p", onSelect: () => ui.dispatchCommand("pullRequests.open") },
        { id: "act:issues", group: "Views", label: "Issues (Linear / Jira / GitHub)", shortcut: "g i", onSelect: () => ui.dispatchCommand("issues.open") },
        { id: "act:workflows", group: "Views", label: "Workflows", shortcut: "g w", onSelect: () => ui.dispatchCommand("workflows.open") },
        { id: "act:usage", group: "Views", label: "Usage & Quotas", shortcut: "g u", onSelect: () => ui.dispatchCommand("usage.open") },
        { id: "act:preview", group: "Views", label: "Preview & Media", shortcut: "g m", onSelect: () => ui.dispatchCommand("preview.toggle") },
        { id: "act:connections", group: "Views", label: "Connections & Peer Links", shortcut: "g c", onSelect: () => ui.dispatchCommand("connections.open") },
        { id: "act:scheduled", group: "Views", label: "Scheduled Tasks", onSelect: () => ui.dispatchCommand("scheduledTasks.open") },
        { id: "act:settings", group: "Views", label: "Open Settings", shortcut: "g s", onSelect: () => ui.dispatchCommand("settings.open") },
        { id: "act:keymap", group: "Help", label: "Keymap & Key Sequences", shortcut: "?", onSelect: () => ui.surfaceManager.openOverlay({ kind: "keymap-cheatsheet" }) },
        { id: "act:model", group: "Composer", label: "Switch Model / Provider…", shortcut: "SPC m", onSelect: () => ui.surfaceManager.openOverlay({ kind: "model-picker" }) },
        { id: "act:effort", group: "Composer", label: "Change Effort / Thinking…", shortcut: "SPC e", onSelect: () => ui.surfaceManager.openOverlay({ kind: "effort-picker" }) },
        { id: "act:mode", group: "Composer", label: "Cycle Permission Mode", shortcut: "Alt+A", onSelect: () => ui.dispatchCommand("composer.mode") },
        { id: "act:plan-mode", group: "Composer", label: "Toggle Plan Mode", shortcut: "Alt+Shift+M", onSelect: () => ui.dispatchCommand("composer.togglePlanMode") },
        { id: "act:resume-queue", group: "Thread", label: "Resume Held Queue", shortcut: "Alt+Shift+R", onSelect: () => ui.dispatchCommand("thread.resumeQueue") },
        { id: "act:edit-queued", group: "Thread", label: "Edit Queued Follow-up", shortcut: "Alt+Shift+U", onSelect: () => ui.dispatchCommand("thread.editQueuedMessage") },
        { id: "act:worktree", group: "Composer", label: "Toggle Local / Worktree mode", shortcut: "SPC x", onSelect: () => ui.dispatchCommand("composer.workspace") },
        { id: "act:branch", group: "Composer", label: "Pick Branch / Base Ref…", shortcut: "SPC b", onSelect: () => ui.surfaceManager.openOverlay({ kind: "branch-picker" }) },
        { id: "act:stash", group: "Composer", label: "Browse Prompt Stashes…", shortcut: "Ctrl+S", onSelect: () => ui.surfaceManager.openOverlay({ kind: "stash-picker" }) },
        { id: "act:theme", group: "Appearance", label: "Change Theme…", onSelect: () => ui.surfaceManager.openOverlay({ kind: "theme-picker" }) },
        { id: "act:appearance", group: "Appearance", label: "Toggle Light / Dark appearance", shortcut: "Alt+Shift+A", onSelect: () => ui.dispatchCommand("appearance.cycle") },
        { id: "act:nerd-fonts", group: "Appearance", label: `Toggle Nerd Font Icons (${tui.nerdFontIcons ? "on" : "off"})`, onSelect: () => ui.dispatchCommand("nerdFonts.toggle") },
        { id: "act:transparent-bg", group: "Appearance", label: `Toggle Transparent Background (${tui.transparentBackground ? "on" : "off"})`, onSelect: () => ui.dispatchCommand("transparentBg.toggle") },
        { id: "act:compact-chrome", group: "Appearance", label: `Cycle Compact Pane Chrome (${tui.compactChrome})`, onSelect: () => ui.dispatchCommand("compactChrome.cycle") },
        { id: "act:ansi-colors", group: "Appearance", label: `Toggle ANSI-16 Terminal Palette (${tui.ansiColors ? "on" : "off"})`, onSelect: () => ui.dispatchCommand("ansiColors.toggle") },
        { id: "act:zen", group: "Appearance", label: "Toggle Zen / Compact Chrome", shortcut: "SPC z", onSelect: () => ui.dispatchCommand("zenMode.toggle") },
        { id: "act:add-proj", group: "Projects", label: "Add Project…", onSelect: () => ui.surfaceManager.openOverlay({ kind: "add-project" }) },
        { id: "act:focus", group: "Session", label: "Focus Next Pane", shortcut: "F6", onSelect: () => ui.dispatchCommand("workspace.focusNext") },
        { id: "act:reopen", group: "Session", label: "Reopen Closed View", shortcut: "Alt+Shift+T", onSelect: () => ui.dispatchCommand("view.reopenClosed") },
        { id: "act:detach", group: "Session", label: "Detach Session (keep daemon warm)", shortcut: "Ctrl+Shift+Q", onSelect: () => ui.dispatchCommand("session.detach") },
        { id: "act:quit", group: "Session", label: "Quit t3pane Session (close all panes)", shortcut: "Ctrl+Q", onSelect: () => ui.dispatchCommand("session.quit") },
      ];

      const threads: PickerEntry[] = actionsOnly
        ? []
        : ui
            .listedThreads()
            .slice(0, term ? 60 : 12)
            .map((t) => ({
              id: `th:${t.thread.id}`,
              group: "Threads",
              label: t.thread.title,
              detail: `${t.project?.title ?? ""} · ${formatRelativeTime(t.thread.updatedAt)}`,
              preview: { kind: "thread", scoped: t },
              onSelect: () => {
                ui.appState.selectThread(t.environmentId, t.thread.id);
              },
            }));

      const multiEnvPalette = ui.environmentIds().length > 1;
      const localEnvId = ui.localEnvironmentId();
      const projects: PickerEntry[] = actionsOnly
        ? []
        : [
            ...(ui.appState.selectedProjectRef() || ui.appState.selectedEnvFilter()
              ? [
                  {
                    id: "pr:__all__",
                    group: "Projects",
                    label: "All Projects (Clear Project Filter)",
                    onSelect: () => {
                      ui.switchProject(null, { clearEnvFilter: true });
                    },
                  },
                ]
              : []),
            ...ui.allProjects().map((p) => {
              const displayRoot = formatDisplayPath(
                p.project.workspaceRoot,
                localEnvId !== null && p.environmentId === localEnvId,
              );
              return {
                id: `pr:${p.environmentId}:${p.project.id}`,
                group: "Projects",
                label: `Switch Project: ${p.project.title}`,
                detail: multiEnvPalette ? `${p.environmentLabel} · ${displayRoot}` : displayRoot,
                onSelect: () => {
                  ui.switchProject({
                    environmentId: p.environmentId,
                    projectId: p.project.id,
                  });
                },
              };
            }),
          ];

      const combined = [...actions, ...threads, ...projects];
      if (!term) return combined.slice(0, Math.max(actions.length, 44));
      return fuzzyFilterRank(
        combined,
        term,
        (e) => e.label,
        (e) => `${e.group} ${e.detail ?? ""}`,
      )
        .slice(0, 44)
        .map(({ item, indices }) => ({ ...item, matchIndices: indices }));
    }

    if (m.kind === "model-picker") {
      const effectiveSelection = ui.resolvedModelSelection();
      const currentInstance = effectiveSelection.instanceId;
      const currentModel = effectiveSelection.model;
      const providers = [...(ui.activeServerConfig()?.providers ?? [])].sort((a, b) => {
        const aCurrent = a.instanceId === currentInstance ? 4 : 0;
        const bCurrent = b.instanceId === currentInstance ? 4 : 0;
        const aScore = aCurrent + (a.enabled ? 2 : 0) + (a.status === "ready" ? 1 : 0);
        const bScore = bCurrent + (b.enabled ? 2 : 0) + (b.status === "ready" ? 1 : 0);
        return bScore - aScore;
      });
      const allModels: Array<{
        readonly entry: PickerEntry;
        readonly rawName: string;
        readonly prefixLen: number;
      }> = [];
      const providerFilter = modelPickerProviderId();
      for (const provider of providers) {
        if (!provider.enabled && !q) continue;
        if (providerFilter && provider.instanceId !== providerFilter) continue;
        const providerLabel = provider.displayName ?? provider.driver;
        for (const model of provider.models) {
          const isCurrent =
            provider.instanceId === currentInstance && model.slug === currentModel;
          const prefix = isCurrent ? `${ui.icons().done} ` : "";
          const rawName = model.name || model.slug;
          allModels.push({
            rawName,
            prefixLen: prefix.length,
            entry: {
              id: `${provider.instanceId}:${model.slug}`,
              group: `${providerLabel}${provider.enabled ? "" : " (off)"}`,
              label: `${prefix}${rawName}`,
              detail: model.slug,
              preview: { kind: "model", provider, model },
              onSelect: () => {
                if (isCurrent) {
                  ui.appState.pushToast(`Model: ${rawName}`, "success");
                  return;
                }
                ui.appState.setSelectedProvider(provider.instanceId);
                ui.appState.setSelectedModel(model.slug);
                ui.appState.setSelectedEffort(null);
                const t = ui.activeThreadShell();
                if (t) {
                  void runAtomCommand(
                    ui.runtime.registry,
                    ui.runtime.atoms.threadCommands.setModelSelection,
                    {
                      environmentId: t.environmentId,
                      input: {
                        threadId: t.thread.id,
                        modelSelection: {
                          instanceId: provider.instanceId,
                          model: model.slug,
                        },
                      },
                    },
                  );
                }
                ui.appState.pushToast(`Model: ${rawName}`, "success");
              },
            },
          });
        }
      }
      const rankedModels = !q
        ? allModels.slice(0, 60).map((m) => m.entry)
        : fuzzyFilterRank(
            allModels,
            q,
            (m) => m.rawName,
            (m) => `${m.entry.group} ${m.entry.detail ?? ""}`,
          )
            .slice(0, 60)
            .map(({ item, indices }) => ({
              ...item.entry,
              matchIndices: indices.map((i) => i + item.prefixLen),
            }));
      return rankedModels.map((entry, idx) =>
        idx < 9 ? { ...entry, shortcut: `Alt+${idx + 1}` } : entry,
      );
    }

    if (m.kind === "environment-picker") {
      const current = ui.primaryEnvId();
      const labels = ui.environmentLabels();
      const configs = ui.serverConfigsByEnv();
      const envs = ui.environmentIds().map((id) => ({
        id,
        label: labels.get(id) ?? id,
        detail: configs.get(id)?.environment.serverVersion
          ? `v${configs.get(id)!.environment.serverVersion}`
          : id,
      }));
      return fuzzyFilterRank(
        envs,
        q,
        (e) => e.label,
        (e) => `${e.id} ${e.detail}`,
      ).map(({ item: e, indices }) => ({
        id: e.id,
        group: "Environments",
        label: `${e.id === current ? `${ui.icons().done} ` : ""}${e.label}`,
        detail: e.detail,
        matchIndices: e.id === current ? indices.map((i) => i + ui.icons().done.length + 1) : indices,
        onSelect: () => {
          ui.switchEnvironment(e.id);
        },
      }));
    }

    if (m.kind === "effort-picker") {
      const targetEnvId = activeEnvId();
      const cfg =
        (targetEnvId ? ui.serverConfigsByEnv().get(targetEnvId) : undefined) ??
        ui.activeServerConfig();
      const effective = ui.resolvedModelSelection();
      const currentEffort =
        extractSelectionEffortLabel(effective, ui.appState.selectedEffort(), cfg) || "medium";
      const doneGlyph = ui.icons().done;
      return fuzzyFilterRank(
        EFFORT_LEVELS,
        q,
        (e) => e.label,
        (e) => e.detail,
      ).map(({ item: e, indices }) => {
        const isActive = e.id === currentEffort;
        const formatted = formatEffortRowLabel(e.label, isActive, doneGlyph);
        return {
          id: e.id,
          group: "Effort",
          label: formatted.text,
          detail: e.detail,
          matchIndices: indices.map((i) => i + formatted.prefixLen),
          onSelect: () => {
            ui.setReasoningEffort(e.id, e.label);
          },
        };
      });
    }

    if (m.kind === "theme-picker") {
      const custom: ThemeDefinition[] = (ui.activeServerConfig()?.environmentThemes ?? [])
        .filter((et) => et.colors !== undefined)
        .map((et) => ({
          id: et.id,
          label: et.name,
          appearance: et.appearance,
          colors: et.colors as ThemeDefinition["colors"],
          variants: et.variants as ThemeDefinition["variants"],
        }));
      const iconPrefix = `${ui.icons().palette} `;
      return fuzzyFilterRank(
        listAvailableThemes(custom),
        q,
        (t) => t.label,
        (t) => t.id,
      ).map(({ item: t, indices }) => ({
        id: t.id,
        group: "Themes",
        label: `${iconPrefix}${t.label}${ui.appState.preferences().themeId === t.id ? ` ${ui.icons().done}` : ""}`,
        detail: t.id,
        matchIndices: indices.map((i) => i + iconPrefix.length),
        preview: { kind: "theme", themeId: t.id, themeLabel: t.label, customThemes: custom },
        onSelect: () => {
          ui.appState.updatePreferences({ themeId: t.id });
          ui.appState.pushToast(`Theme: ${t.label}`, "success");
        },
      }));
    }

    if (m.kind === "stash-picker") {
      return fuzzyFilterRank(
        ui.appState.stashes(),
        q,
        (s) => truncateText(s.text.replace(/\s+/g, " "), 58),
        (s) => s.text,
      ).map(({ item: s, indices }) => ({
        id: s.id,
        group: "Stashes",
        label: truncateText(s.text.replace(/\s+/g, " "), 58),
        detail: formatRelativeTime(s.createdAt),
        matchIndices: indices,
        onSelect: () => {
          const key = ui.activeThreadShell()?.thread.id ?? ui.appState.activeDraft()?.draftId ?? "global";
          ui.appState.setDraftText(key, s.text);
          ui.appState.setStashes((prev) => prev.filter((x) => x.id !== s.id));
          ui.appState.pushToast("Restored stashed prompt", "success");
        },
      }));
    }

    if (m.kind === "branch-picker") {
      const res = vcsRefsResult();
      const refs = res._tag === "Success" ? res.value.refs : [];
      return fuzzyFilterRank(
        refs,
        q,
        (r) => r.name,
        (r) => r.remoteName ?? undefined,
      )
        .slice(0, 50)
        .map(({ item: r, indices }) => {
          const prefix = r.current ? `${ui.icons().pinned} ` : `${ui.icons().branch} `;
          const meta = formatBranchPickerRowMeta(r);
          return {
            id: `${r.isRemote ? "remote" : "local"}:${r.name}`,
            group: meta.group,
            label: `${prefix}${r.name}`,
            detail: meta.detail,
            matchIndices: indices.map((i) => i + prefix.length),
            onSelect: () => {
              ui.appState.setBaseBranch(r.name);
              ui.appState.pushToast(`Branch: ${r.name}`, "success");
            },
          };
        });
    }

    if (m.kind === "file-picker") {
      const res = fileSearchResult();
      const items = res._tag === "Success" ? res.value.entries : [];
      const split = canSplitTelescope();
      const listCols = leftListInnerColsForSplit(split);
      const showGroup = shouldShowGroupInLeftList("file-picker", split);
      return items.map((entry) => {
        const icon = ui.fileIcon(entry.path, entry.kind === "directory").trim();
        const prefix = icon ? `${icon} ` : "";
        const pathBudget = Math.max(
          14,
          listCols - 2 - (showGroup ? 6 : 0) - prefix.length,
        );
        const fm = q ? fuzzyMatch(q, entry.path) : null;
        const truncated = truncatePathKeepLeafWithHighlights(entry.path, pathBudget, fm?.indices);
        const label = `${prefix}${truncated.text}`;
        return {
          id: entry.path,
          group: entry.kind === "directory" ? "dir" : "file",
          label,
          matchIndices: truncated.indices
            ? truncated.indices.map((i) => i + prefix.length)
            : undefined,
          preview: entry.kind === "file" ? { kind: "file", path: entry.path } : undefined,
          onSelect: async () => {
            ui.appState.setSelectedFilePath(entry.path, activeCwd());
            await ui.surfaceManager.openSurface("files");
          },
        };
      });
    }

    if (m.kind === "content-search") {
      const res = contentSearchResult();
      const matches = res._tag === "Success" ? res.value.matches : [];
      return matches.map((match, idx) => ({
        id: `${match.path}:${match.lineNumber}:${idx}`,
        group: match.path,
        label: `L${match.lineNumber}: ${truncateText(match.lineContent.trim(), 56)}`,
        preview: {
          kind: "file",
          path: match.path,
          line: match.lineNumber,
          matchText: match.lineContent.trim(),
        },
        onSelect: async () => {
          ui.appState.setSelectedFilePath(match.path, activeCwd());
          await ui.surfaceManager.openSurface("files");
        },
      }));
    }

    if (m.kind === "thread-context-menu") {
      const target = ui
        .allThreads()
        .find((t) => t.environmentId === m.environmentId && t.thread.id === m.threadId);
      if (!target) return [];
      const { environmentId, thread } = target;
      const presented = presentThreadForStatus(thread, {
        environmentId,
        context: ui.threadStatusContext(),
      });
      const settled = isThreadSettled(thread);
      const pinned = Boolean(thread.pinnedAt);
      const snoozeState = resolveSnoozeActionState(presented, ui.snoozeWakeClock());
      return [
        {
          id: "ctx:split",
          group: "Open",
          label: "Open in Native Split Pane",
          onSelect: () =>
            void ui.surfaceManager.openSurface("thread", {
              params: { environmentId, threadId: thread.id },
              title: truncateText(thread.title, 28),
            }),
        },
        {
          id: "ctx:pin",
          group: "Status",
          label: pinned ? "Unpin thread" : "Pin thread",
          onSelect: () =>
            void runAtomCommand(
              ui.runtime.registry,
              pinned ? ui.runtime.atoms.threadCommands.unpin : ui.runtime.atoms.threadCommands.pin,
              { environmentId, input: { threadId: thread.id } },
            ),
        },
        {
          id: "ctx:settle",
          group: "Status",
          label: settled ? "Un-settle thread" : "Settle thread",
          onSelect: () =>
            void runAtomCommand(
              ui.runtime.registry,
              settled ? ui.runtime.atoms.threadCommands.unsettle : ui.runtime.atoms.threadCommands.settle,
              {
                environmentId,
                input: settled ? { threadId: thread.id, reason: "user" as const } : { threadId: thread.id },
              } as never,
            ),
        },
        ...(snoozeState.snoozed
          ? [
              {
                id: "ctx:unsnooze",
                group: "Snooze",
                label: "Unsnooze thread",
                onSelect: () => ui.unsnoozeThread(presented),
              },
            ]
          : []),
        {
          id: "ctx:snooze-1h",
          group: "Snooze",
          label: "Snooze for 1 hour",
          onSelect: () => {
            ui.snoozeThread(presented, 3600_000, "Snoozed 1h");
          },
        },
        {
          id: "ctx:snooze-tmrw",
          group: "Snooze",
          label: "Snooze until tomorrow",
          onSelect: () => {
            ui.snoozeThread(presented, 86400_000, "Snoozed until tomorrow");
          },
        },
        {
          id: "ctx:regen",
          group: "Organize",
          label: "Regenerate title",
          onSelect: () =>
            void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.regenerateTitle, {
              environmentId,
              input: { threadId: thread.id },
            }),
        },
        {
          id: "ctx:handoff",
          group: "Transfer",
          label: "Hand off to another machine…",
          onSelect: () =>
            void ui.surfaceManager.openOverlay({
              kind: "handoff",
              environmentId,
              threadId: thread.id,
            }),
        },
        {
          id: "ctx:copy-id",
          group: "Copy",
          label: "Copy Thread ID",
          detail: thread.id,
          onSelect: () => ui.copyToClipboard(thread.id, "Copied thread ID"),
        },
        ...(thread.branch
          ? [
              {
                id: "ctx:copy-branch",
                group: "Copy",
                label: "Copy Branch Name",
                detail: thread.branch,
                onSelect: () => ui.copyToClipboard(thread.branch!, "Copied branch"),
              },
            ]
          : []),
        {
          id: "ctx:archive",
          group: "Remove",
          label: "Archive thread",
          onSelect: () => {
            ui.archiveThread(presented);
          },
        },
        {
          id: "ctx:delete",
          group: "Remove",
          label: "Delete thread…",
          onSelect: () =>
            void ui.surfaceManager.openOverlay({
              kind: "confirm",
              title: "Delete Thread",
              message: `Delete "${truncateText(thread.title, 44)}"?`,
              confirmLabel: "Delete",
              onConfirm: () => {
                void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.delete, {
                  environmentId,
                  input: { threadId: thread.id },
                });
              },
            }),
        },
      ];
    }

    if (m.kind === "handoff") {
      const res = handoffOptionsResult();
      const targets = res._tag === "Success" ? res.value.options : [];
      return targets.map((t) => ({
        id: t.environmentId,
        group: "Peers",
        label: t.label,
        detail: t.reason ?? (t.projectId ? "Matching project ready" : "Select project on target"),
        onSelect: async () => {
          if (handoffSubmitting) return false;
          handoffSubmitting = true;
          try {
            const handoffRes = await runCheckedAtomCommand({
              execute: () =>
                runAtomCommand(ui.runtime.registry, ui.runtime.atoms.handoff.start, {
                  environmentId: m.environmentId,
                  input: {
                    threadId: m.threadId,
                    targetEnvironmentId: t.environmentId,
                    ...(t.projectId ? { targetProjectId: t.projectId } : {}),
                  } as never,
                }),
              errorPrefix: `Could not start handoff to ${t.label}`,
              pushToast: ui.appState.pushToast,
            });
            if (!handoffRes.ok) return false;
            ui.appState.pushToast(`Handoff started to ${t.label}`, "success");
            return true;
          } finally {
            handoffSubmitting = false;
          }
        },
      }));
    }

    return [];
  });

  createEffect(() => {
    const len = entries().length;
    if (len > 0 && selectedIdx() >= len) {
      setSelectedIdx(len - 1);
    }
  });

  const selectedEntry = () => entries()[selectedIdx()] ?? null;

  const isTelescopeMode = () => {
    const k = mode().kind;
    return (
      k === "project-picker" ||
      k === "thread-switcher" ||
      k === "file-picker" ||
      k === "content-search" ||
      k === "pr-picker" ||
      k === "model-picker" ||
      k === "theme-picker" ||
      (k === "command-palette" && selectedEntry()?.preview !== undefined)
    );
  };

  const showSplitPreview = () => isTelescopeMode() && canSplitTelescope();
  const overlayCols = () => overlayColsForSplit(showSplitPreview());
  const leftListInnerCols = () => leftListInnerColsForSplit(showSplitPreview());
  const previewCols = () => Math.max(20, Math.floor((overlayCols() - 2) * 0.54) - 4);
  const keymapGridLayout = () => computeKeymapGridLayout(Math.max(28, overlayCols() - 8));
  const activeResultTag = (): "Initial" | "Success" | "Failure" | undefined => {
    switch (mode().kind) {
      case "file-picker":
        return fileSearchResult()._tag;
      case "content-search":
        return contentSearchResult()._tag;
      case "pr-picker":
        return prPickerResult()._tag;
      case "branch-picker":
        return vcsRefsResult()._tag;
      default:
        return undefined;
    }
  };

  // Handle modelPicker.previousProvider / nextProvider / jump.1..9 commands
  let lastModelPickerSeq = untrack(() => ui.appState.modelPickerCommand()?.seq ?? 0);
  createEffect(() => {
    const cmd = ui.appState.modelPickerCommand();
    if (!cmd || cmd.seq === lastModelPickerSeq || mode().kind !== "model-picker") return;
    lastModelPickerSeq = cmd.seq;
    ui.appState.consumeModelPickerCommand(cmd.seq);
    if (cmd.kind === "jump" && cmd.index !== undefined) {
      const target = entries()[cmd.index];
      if (target) {
        const res = target.onSelect();
        Promise.resolve(res).finally(() => {
          if (mode().kind === "model-picker") close();
        });
      }
      return;
    }
    if (cmd.kind === "previousProvider" || cmd.kind === "nextProvider") {
      const enabledIds = (ui.activeServerConfig()?.providers ?? [])
        .filter((p) => p.enabled)
        .map((p) => p.instanceId);
      if (enabledIds.length === 0) return;
      const cycle: ReadonlyArray<string | null> = [null, ...enabledIds];
      const curIdx = cycle.indexOf(modelPickerProviderId());
      const delta = cmd.kind === "nextProvider" ? 1 : -1;
      const next = cycle[(curIdx + delta + cycle.length) % cycle.length] ?? null;
      setModelPickerProviderId(next);
      setSelectedIdx(0);
    }
  });

  // Dynamic Keymap Cheatsheet groupings derived from active compiled keybinding rules (only when open)
  const cheatsheetSections = createMemo(() => {
    if (mode().kind !== "keymap-cheatsheet") {
      return {
        globalChords: [] as Array<{ readonly key: string; readonly label: string; readonly custom: boolean }>,
        prefixGroups: [] as Array<{
          readonly title: string;
          readonly isLeader: boolean;
          readonly rows: Array<{ readonly key: string; readonly label: string; readonly custom: boolean }>;
        }>,
      };
    }
    const leaderCanonical =
      validateLeaderKeyChord(ui.appState.tuiSettings().leaderKey) ?? "space";
    const leaderDisplay = formatLeaderDisplay(leaderCanonical);
    const baseValues = ui.evaluateWhenContext().values;
    const cheatsheetCtx = createTuiKeyContext(
      {
        mux: ui.mux.name,
        editableFocus: false,
        composerFocus: false,
        composerEmpty: Boolean(baseValues.composerEmpty),
        threadFocus: Boolean(baseValues.threadFocus),
        normalMode: true,
        insertMode: false,
        terminalFocus: false,
        terminalOpen: Boolean(baseValues.terminalOpen),
        sidebarFocus: Boolean(baseValues.sidebarFocus),
        diffFocus: Boolean(baseValues.diffFocus),
        filesFocus: Boolean(baseValues.filesFocus),
        previewFocus: Boolean(baseValues.previewFocus),
        previewOpen: Boolean(baseValues.previewOpen),
        settingsFocus: Boolean(baseValues.settingsFocus),
        rightPanelOpen: Boolean(baseValues.rightPanelOpen),
        turnRunning: Boolean(baseValues.turnRunning),
        draftThreadRoute: Boolean(baseValues.draftThreadRoute),
        overlayOpen: false,
        modelPickerOpen: false,
        usagePageOpen: Boolean(baseValues.usagePageOpen),
        singlePane: Boolean(baseValues.singlePane),
      },
      leaderCanonical,
    );
    const activeRows = getCheatsheetKeybindingRows(
      ui.appState.compiledKeybindings(),
      cheatsheetCtx,
    );

    const globalChords: Array<{ readonly key: string; readonly label: string; readonly custom: boolean }> = [];
    const byPrefix = new Map<
      string,
      {
        readonly title: string;
        readonly isLeader: boolean;
        readonly rows: Array<{ readonly key: string; readonly label: string; readonly custom: boolean }>;
      }
    >();

    for (const row of activeRows) {
      if (!row.command) continue;
      const label = getCommandMetadata(row.command).shortLabel;
      const custom = row.origin === "custom";
      if (row.chordKeys.length <= 1) {
        globalChords.push({ key: row.key, label, custom });
        continue;
      }
      const firstChord = row.chordKeys[0]!;
      const isLeader = row.usesLeader || firstChord === leaderCanonical;
      const prefixId = isLeader ? "__leader__" : firstChord;
      const title = isLeader
        ? `${formatPrefixHeader([leaderCanonical], leaderCanonical)} (<leader>)`
        : formatPrefixHeader([firstChord], leaderCanonical);
      const restKey = row.chordKeys.slice(1).join(" ");
      const displayKey = isLeader ? `${leaderDisplay} ${restKey}` : `${firstChord} ${restKey}`;
      const existing = byPrefix.get(prefixId);
      if (existing) {
        existing.rows.push({ key: displayKey, label, custom });
      } else {
        byPrefix.set(prefixId, { title, isLeader, rows: [{ key: displayKey, label, custom }] });
      }
    }

    // Show user-customized global chords first so they are immediately visible
    globalChords.sort((a, b) => (a.custom === b.custom ? 0 : a.custom ? -1 : 1));

    const prefixGroups = [...byPrefix.values()].sort((a, b) =>
      a.isLeader ? -1 : b.isLeader ? 1 : a.title.localeCompare(b.title),
    );
    return { globalChords, prefixGroups };
  });

  const globalChordRows = createMemo(() =>
    chunkKeymapGridRows(cheatsheetSections().globalChords, keymapGridLayout().columns),
  );

  const runPickerEntrySelect = (
    entry: PickerEntry,
    expectedKind: ReturnType<typeof mode>["kind"],
  ) => {
    void Promise.resolve()
      .then(() => entry.onSelect())
      .then(
        (outcome) => {
          if (outcome !== false && mode().kind === expectedKind) close();
        },
        (err) => {
          const message = err instanceof Error ? err.message : String(err);
          ui.appState.pushToast(`Action failed: ${message}`, "error");
        },
      );
  };

  useKeyboard((key) => {
    if (key.defaultPrevented) return;
    const m = mode();
    if (m.kind === "none") return;

    if (key.name === "escape" || (m.kind === "keymap-cheatsheet" && (key.name === "q" || key.sequence === "?"))) {
      key.preventDefault();
      close();
      return;
    }

    if (m.kind === "keymap-cheatsheet") {
      if (key.name === "j" || key.name === "down") {
        key.preventDefault();
        keymapScrollRef?.scrollBy(2);
      } else if (key.name === "k" || key.name === "up") {
        key.preventDefault();
        keymapScrollRef?.scrollBy(-2);
      } else if (key.name === "pagedown" || (key.ctrl && key.name === "d")) {
        key.preventDefault();
        keymapScrollRef?.scrollBy(8);
      } else if (key.name === "pageup" || (key.ctrl && key.name === "u")) {
        key.preventDefault();
        keymapScrollRef?.scrollBy(-8);
      }
      return;
    }

    if (m.kind === "confirm") {
      if (key.name === "return" || key.name === "y") {
        key.preventDefault();
        close();
        m.onConfirm();
      } else if (key.name === "n") {
        key.preventDefault();
        close();
      }
      return;
    }

    if (m.kind === "add-project") {
      const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
      if (noModifiers && key.name === "tab") {
        key.preventDefault();
        setAddProjectField((f) => (f === "path" ? "title" : "path"));
        return;
      }
      if (noModifiers && key.name === "return") {
        key.preventDefault();
        if (addProjectSubmitting) return;
        const envId = ui.primaryEnvId();
        const root = addProjectPath().trim();
        if (!envId) {
          ui.appState.pushToast("No active environment to add project to", "warning");
          return;
        }
        if (!root) {
          ui.appState.pushToast("Enter a workspace directory path", "warning");
          setAddProjectField("path");
          return;
        }
        const title = addProjectTitle().trim() || root.split("/").filter(Boolean).pop() || "Project";
        addProjectSubmitting = true;
        void (async () => {
          try {
            const res = await runCheckedAtomCommand({
              execute: () =>
                runAtomCommand(ui.runtime.registry, ui.runtime.atoms.projects.create, {
                  environmentId: envId,
                  input: {
                    projectId: ProjectId.make(crypto.randomUUID()),
                    title,
                    workspaceRoot: root,
                  },
                }),
              errorPrefix: `Could not add project ${title}`,
              pushToast: ui.appState.pushToast,
            });
            if (!res.ok) return;
            ui.appState.pushToast(`Added project ${title}`, "success");
            setAddProjectPath(process.cwd());
            setAddProjectTitle("");
            if (mode().kind === "add-project") close();
          } finally {
            addProjectSubmitting = false;
          }
        })();
      }
      return;
    }

    if (
      props.standalone &&
      m.kind === "theme-picker" &&
      !key.ctrl &&
      !key.super &&
      (key.option || key.meta) &&
      key.shift &&
      key.name.toLowerCase() === "a"
    ) {
      key.preventDefault();
      void ui.dispatchCommand("appearance.cycle");
      return;
    }

    const list = entries();
    if (key.name === "down" || (key.ctrl && key.name === "n")) {
      key.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i + 1) % list.length);
      return;
    }
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      key.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i - 1 + list.length) % list.length);
      return;
    }
    if (key.ctrl && key.name === "e") {
      // Quick open hovered file directly in $EDITOR from File Picker or Content Search!
      const prev = selectedEntry()?.preview;
      if (prev?.kind === "file") {
        key.preventDefault();
        close();
        void ui.openFileInEditor(prev.path, prev.line);
        return;
      }
    }
    if (
      m.kind === "project-picker" &&
      !key.ctrl &&
      !key.super &&
      !key.shift &&
      (key.option || key.meta) &&
      key.name.toLowerCase() === "n"
    ) {
      key.preventDefault();
      const prev = selectedEntry()?.preview;
      if (prev?.kind === "project") {
        const proj = prev.summary.scoped;
        ui.switchProject(
          { environmentId: proj.environmentId, projectId: proj.project.id },
          { startNewThread: true },
        );
        close();
        return;
      }
      if (prev?.kind === "all-projects") {
        close();
        void ui.dispatchCommand("chat.new");
        return;
      }
      return;
    }
    if (key.name === "return") {
      key.preventDefault();
      const chosen = list[selectedIdx()];
      if (chosen) {
        runPickerEntrySelect(chosen, m.kind);
      }
    }
  });

  const titleForMode = () => {
    switch (mode().kind) {
      case "command-palette":
        return "Command Palette  (> actions)";
      case "project-picker":
        return "Switch Project";
      case "thread-switcher": {
        const projTitle = ui.selectedProject()?.project.title ?? null;
        return projTitle ? `Switch Thread · ${projTitle}` : "Switch Thread";
      }
      case "file-picker":
        return "Go to File";
      case "content-search":
        return "Search Project Contents";
      case "pr-picker":
        return "Pull Requests";
      case "model-picker": {
        const pf = modelPickerProviderId();
        if (!pf) return "Select Model";
        const prov = ui.activeServerConfig()?.providers.find((p) => p.instanceId === pf);
        const label = prov?.displayName ?? prov?.driver ?? pf;
        return `Select Model · ${label}`;
      }
      case "effort-picker":
        return "Select Reasoning Effort";
      case "branch-picker":
        return "Select Branch / Base Ref";
      case "environment-picker":
        return "Select Environment / Host";
      case "stash-picker":
        return "Prompt Stash";
      case "theme-picker":
        return "Select Theme";
      case "keymap-cheatsheet":
        return "Keymap & Key Sequences";
      case "thread-context-menu":
        return "Thread Actions";
      case "handoff":
        return "Hand Off Thread";
      case "add-project":
        return "Add Project";
      case "confirm": {
        const m = mode();
        return m.kind === "confirm" ? m.title : "Confirm";
      }
      default:
        return "";
    }
  };

  return (
    <Show when={mode().kind !== "none"}>
      <box
        position={props.standalone ? "relative" : "absolute"}
        left={props.standalone ? 0 : showSplitPreview() ? "7%" : "12%"}
        top={props.standalone ? 0 : "8%"}
        width={props.standalone ? "100%" : showSplitPreview() ? "86%" : "76%"}
        height={props.standalone ? "100%" : "82%"}
        zIndex={80}
        flexDirection="column"
        border={true}
        borderStyle="rounded"
        borderColor={c().accent}
        backgroundColor={c().surfaceOverlay}
      >
        {/* Overlay Title Bar */}
        <box
          flexDirection="row"
          justifyContent="space-between"
          gap={1}
          height={1}
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().toolbar}
          overflow="hidden"
        >
          <text fg={c().accent} flexShrink={1} wrapMode="none">
            <strong>{truncateText(titleForMode(), Math.max(12, overlayCols() - 8))}</strong>
          </text>
          <text fg={c().textMuted} flexShrink={0} wrapMode="none" onMouseDown={close}>
            Esc
          </text>
        </box>

        {/* Keymap & Key Sequences Cheat-Sheet Modal */}
        <Show when={mode().kind === "keymap-cheatsheet"}>
          <AutoScrollBox
            ref={(el) => {
              keymapScrollRef = el;
            }}
            flexGrow={1}
            width="100%"
          >
            <box flexDirection="column" padding={1} gap={1}>
              <RailBlock railColor={c().accent}>
                <text fg={c().accent}>
                  <strong>Surface-Local Thread Controls (NORMAL / INSERT)</strong>
                </text>
                <box flexDirection="row" flexWrap="wrap" columnGap={3} rowGap={0} width="100%">
                  <text fg={c().text}>{"Esc      NORMAL / stop"}</text>
                  <text fg={c().text}>{"i / a    Return to INSERT"}</text>
                  <text fg={c().text}>{"j / k    Step blocks"}</text>
                  <text fg={c().text}>{"G        Jump to bottom"}</text>
                  <text fg={c().text}>{"[[ / ]]  Prev / next turn"}</text>
                  <text fg={c().text}>{"[t / ]t  Prev / next tools"}</text>
                  <text fg={c().text}>{"za / Ent Toggle fold"}</text>
                  <text fg={c().text}>{"zM / zR  Fold / unfold all"}</text>
                  <text fg={c().text}>{"Ctrl+O   Toggle work logs"}</text>
                  <text fg={c().text}>{"y / r    Yank / Quote"}</text>
                  <text fg={c().text}>{"Ctrl+G   Edit in $EDITOR"}</text>
                  <text fg={c().text}>{"Ctrl+Ent Steer active run"}</text>
                </box>
              </RailBlock>

              <box flexDirection="row" flexWrap="wrap" gap={2} width="100%">
                <For each={cheatsheetSections().prefixGroups}>
                  {(group) => (
                    <box flexGrow={1} minWidth={26}>
                      <RailBlock
                        railColor={
                          group.isLeader ? ui.theme().semantic.info : ui.theme().semantic.success
                        }
                      >
                        <text
                          fg={
                            group.isLeader ? ui.theme().semantic.info : ui.theme().semantic.success
                          }
                        >
                          <strong>{group.title}</strong>
                        </text>
                        <For each={group.rows}>
                          {(row) => (
                            <text fg={row.custom ? ui.theme().semantic.success : c().text}>
                              {`${row.custom ? "* " : "  "}${row.key.padEnd(14)} ${row.label}`}
                            </text>
                          )}
                        </For>
                      </RailBlock>
                    </box>
                  )}
                </For>
              </box>

              <RailBlock railColor={c().border}>
                <text fg={c().accent}>
                  <strong>{`Active Global Chords (${cheatsheetSections().globalChords.length}) · ${getTuiKeybindingsPath()}`}</strong>
                </text>
                <box flexDirection="column" gap={0} width="100%">
                  <For each={globalChordRows()}>
                    {(chunk) => (
                      <box flexDirection="row" gap={keymapGridLayout().columnGap} width="100%">
                        <For each={chunk}>
                          {(row) => (
                            <text
                              fg={row.custom ? ui.theme().semantic.success : c().text}
                              wrapMode="none"
                              flexShrink={0}
                            >
                              {formatKeymapGridCell(row, keymapGridLayout())}
                            </text>
                          )}
                        </For>
                      </box>
                    )}
                  </For>
                </box>
              </RailBlock>

              <RailBlock railColor={c().border}>
                <text fg={c().accent}>
                  <strong>Sidebar Single-Key Triage</strong>
                </text>
                <box flexDirection="row" flexWrap="wrap" columnGap={3} rowGap={0} width="100%">
                  <text fg={c().text}>{"/        Live filter"}</text>
                  <text fg={c().text}>{"j / k    Navigate rows"}</text>
                  <text fg={c().text}>{"Enter    Focus thread"}</text>
                  <text fg={c().text}>{"1–9      Quick-jump"}</text>
                  <text fg={c().text}>{"x        Settle & next"}</text>
                  <text fg={c().text}>{"p        Pin / unpin"}</text>
                  <text fg={c().text}>{"s        Snooze / wake"}</text>
                  <text fg={c().text}>{"a        Archive"}</text>
                  <text fg={c().text}>{"f        Filter triage"}</text>
                  <text fg={c().text}>{"F / P    Switch project"}</text>
                  <text fg={c().text}>{"Bksp     All projects"}</text>
                  <text fg={c().text}>{"n        New thread"}</text>
                </box>
              </RailBlock>
            </box>
          </AutoScrollBox>
          <box
            flexDirection="row"
            justifyContent="space-between"
            height={1}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={c().chrome}
          >
            <text fg={c().textMuted} wrapMode="none">
              {truncateText(
                "j/k Scroll · PgUp/PgDn Page · Esc/q/? Close",
                Math.max(20, overlayCols() - (overlayCols() >= 72 ? 32 : 4)),
              )}
            </text>
            <Show when={overlayCols() >= 72}>
              <text fg={c().textMuted} wrapMode="none" flexShrink={0}>
                Settings → Keybindings to edit
              </text>
            </Show>
          </box>
        </Show>

        {/* Confirm Modal */}
        <Show when={mode().kind === "confirm"}>
          {(() => {
            const m = () => mode() as Extract<ReturnType<typeof mode>, { kind: "confirm" }>;
            return (
              <box flexDirection="column" padding={2} gap={2}>
                <text fg={c().text}>{m().message}</text>
                <box flexDirection="row" gap={3}>
                  <QuietAction
                    keyHint="Enter/y"
                    label={m().confirmLabel ?? "Confirm"}
                    color={c().error}
                    bold={true}
                    onPress={() => {
                      const fn = m().onConfirm;
                      close();
                      fn();
                    }}
                  />
                  <QuietAction keyHint="Esc/n" label="Cancel" onPress={close} />
                </box>
              </box>
            );
          })()}
        </Show>

        {/* Add Project Modal */}
        <Show when={mode().kind === "add-project"}>
          <box flexDirection="column" padding={2} gap={1}>
            <text fg={addProjectField() === "path" ? c().accent : c().textMuted}>
              Workspace directory path:
            </text>
            <TextInput
              focused={addProjectField() === "path"}
              value={addProjectPath()}
              onInput={(v) => setAddProjectPath(v)}
              width="100%"
              backgroundColor={c().surface}
            />
            <text fg={addProjectField() === "title" ? c().accent : c().textMuted}>
              Optional display title:
            </text>
            <TextInput
              focused={addProjectField() === "title"}
              value={addProjectTitle()}
              onInput={(v) => setAddProjectTitle(v)}
              placeholder="(defaults to folder name)"
              width="100%"
              backgroundColor={c().surface}
            />
            <text fg={c().accent}>Tab switch field · Enter add project · Esc cancel</text>
          </box>
        </Show>

        {/* Searchable Fuzzy Picker (Telescope 2-col split on >= 90 cols, 1-col fallback when narrow) */}
        <Show
          when={
            mode().kind !== "confirm" &&
            mode().kind !== "add-project" &&
            mode().kind !== "keymap-cheatsheet"
          }
        >
          <box
            flexDirection="row"
            alignItems="center"
            height={2}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={c().surface}
            border={["bottom"]}
            borderColor={c().border}
          >
            <text fg={c().accent} flexShrink={0}>
              {`${ui.icons().search} `}
            </text>
            <TextInput
              focused={true}
              value={query()}
              placeholder="Type to filter…"
              onInput={(v) => {
                setQuery(v);
                setSelectedIdx(0);
              }}
              width="100%"
              backgroundColor={c().surface}
            />
          </box>

          <box flexDirection="row" flexGrow={1} width="100%">
            {/* Left Fuzzy Results List */}
            <AutoScrollBox
              width={showSplitPreview() ? "46%" : "100%"}
              height="100%"
            >
              <Show
                when={entries().length > 0}
                fallback={
                  <box padding={2}>
                    <text fg={c().textMuted}>
                      {resolvePickerEmptyMessage({
                        modeKind: mode().kind,
                        query: query(),
                        hasWorkspace: Boolean(activeEnvId() && activeCwd()),
                        hasEnv: Boolean(activeEnvId()),
                        resultTag: activeResultTag(),
                        selectedProjectTitle: ui.selectedProject()?.project.title ?? null,
                      })}
                    </text>
                  </box>
                }
              >
                <For each={entries()}>
                  {(entry, idx) => {
                    const active = () => selectedIdx() === idx();
                    const rowCols = () => leftListInnerCols();
                    const showGroup = () =>
                      shouldShowGroupInLeftList(mode().kind, showSplitPreview(), rowCols());
                    const groupText = () =>
                      showGroup()
                        ? formatPickerGroupLabel(
                            mode().kind,
                            entry.group,
                            showSplitPreview(),
                            rowCols(),
                          )
                        : "";
                    const detailMaxCols = () =>
                      computePickerDetailMaxCols({
                        modeKind: mode().kind,
                        rowInnerCols: rowCols(),
                        splitPreview: showSplitPreview(),
                        labelLength: entry.label.length,
                        groupLength: groupText().length,
                        keyHintLength: entry.shortcut?.length ?? 0,
                      });
                    return (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        width="100%"
                        height={1}
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={active() ? c().sidebarRowActive : undefined}
                        onMouseDown={() => {
                          setSelectedIdx(idx());
                          runPickerEntrySelect(entry, mode().kind);
                        }}
                      >
                        <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
                          <text fg={active() ? c().accent : c().textMuted} flexShrink={0}>
                            {active() ? ui.icons().cursor : " "}
                          </text>
                          <Show when={showGroup()}>
                            <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                              {groupText()}
                            </text>
                          </Show>
                          <HighlightedText
                            text={entry.label}
                            indices={entry.matchIndices}
                            fg={active() ? c().text : c().sidebarForeground}
                            matchFg={c().accent}
                            bold={active()}
                          />
                        </box>
                        <box flexDirection="row" gap={1} flexShrink={0}>
                          <Show
                            when={
                              entry.detail &&
                              detailMaxCols() >= 4 &&
                              (!showSplitPreview() || mode().kind === "project-picker")
                            }
                          >
                            <text fg={c().textMuted} wrapMode="none">
                              {truncateText(entry.detail!, detailMaxCols())}
                            </text>
                          </Show>
                          <Show when={entry.shortcut}>
                            <text fg={c().accent} wrapMode="none">
                              {entry.shortcut}
                            </text>
                          </Show>
                        </box>
                      </box>
                    );
                  }}
                </For>
              </Show>
            </AutoScrollBox>

            {/* Right Live Telescope Preview Pane */}
            <Show when={showSplitPreview()}>
              <box
                flexDirection="column"
                width="54%"
                height="100%"
                border={["left"]}
                borderColor={c().border}
                paddingLeft={1}
                paddingRight={1}
              >
                <AutoScrollBox flexGrow={1} width="100%">
                  <Show
                    when={selectedEntry()?.preview}
                    keyed
                    fallback={
                      <text fg={c().textMuted}>Select an item to preview.</text>
                    }
                  >
                    {(p) => {
                      if (p.kind === "thread") return <ThreadLivePreview scoped={p.scoped} />;
                      if (p.kind === "project") {
                        return <ProjectLivePreview summary={p.summary} previewCols={previewCols()} />;
                      }
                      if (p.kind === "all-projects") {
                        return (
                          <AllProjectsLivePreview
                            summaries={p.summaries}
                            totalThreads={p.totalThreads}
                            previewCols={previewCols()}
                          />
                        );
                      }
                      if (p.kind === "file") {
                        return (
                          <FileLivePreview
                            envId={activeEnvId()}
                            cwd={activeCwd()}
                            filePath={p.path}
                            focusLine={p.line}
                            matchText={p.matchText}
                          />
                        );
                      }
                      if (p.kind === "pr") return <PrLivePreview pr={p.pr} />;
                      if (p.kind === "model") {
                        return <ModelLivePreview provider={p.provider} model={p.model} />;
                      }
                      if (p.kind === "theme") {
                        return (
                          <ThemeLivePreview
                            themeId={p.themeId}
                            themeLabel={p.themeLabel}
                            customThemes={p.customThemes}
                          />
                        );
                      }
                      return null;
                    }}
                  </Show>
                </AutoScrollBox>
              </box>
            </Show>
          </box>

          <box
            flexDirection="row"
            justifyContent="space-between"
            height={1}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={c().chrome}
          >
            <text fg={c().textMuted} wrapMode="none">
              {truncateText(
                mode().kind === "model-picker"
                  ? "↑↓ Select · Alt+[/] Provider · Alt+1–9 Jump · Enter Apply · Esc Close"
                  : mode().kind === "project-picker"
                    ? selectedEntry()?.preview?.kind === "project" ||
                      selectedEntry()?.preview?.kind === "all-projects"
                      ? "↑↓ Select · Enter Switch · Alt+N New thread · Esc Close"
                      : "↑↓ Select · Enter Open · Esc Close"
                    : mode().kind === "environment-picker" && ui.environmentIds().length <= 1
                      ? "Enter Select · Alt+Shift+C Pair more hosts · Esc Close"
                      : selectedEntry()?.preview?.kind === "file"
                        ? "↑↓ Select · Enter Open · Ctrl+E $EDITOR · Esc Close"
                        : "↑↓ Select · Enter Open · Esc Close",
                Math.max(16, overlayCols() - 12),
              )}
            </text>
            <text fg={c().textMuted} wrapMode="none" flexShrink={0}>
              {entries().length > 0
                ? `${Math.min(entries().length, selectedIdx() + 1)}/${entries().length}`
                : "0/0"}
            </text>
          </box>
        </Show>
      </box>
    </Show>
  );
}
