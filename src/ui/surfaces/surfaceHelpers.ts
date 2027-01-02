import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { createEffect, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import type { ActiveReferenceHint, SurfaceKind } from "../../state/appState.ts";
import type { T3UiContextValue } from "../context.tsx";

export function useVcsStatusForCwd(
  ui: Pick<T3UiContextValue, "runtime">,
  envId: () => EnvironmentId | null | undefined,
  cwd: () => string | null,
) {
  return useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      const dir = cwd();
      if (!e || !dir) return null;
      return ui.runtime.atoms.vcs.status({
        environmentId: e,
        input: { cwd: dir, omitWorkingTreeFiles: false },
      });
    },
    AsyncResult.initial(),
  );
}

export function useSurfaceReferenceHint(
  ui: Pick<T3UiContextValue, "appState">,
  surface: SurfaceKind,
  isFocused: () => boolean,
  hint: () => ActiveReferenceHint | null,
) {
  createEffect(() => {
    const current = hint();
    if (isFocused() && current) {
      ui.appState.setSurfaceReferenceHint(surface, current);
    } else {
      ui.appState.setSurfaceReferenceHint(surface, null);
    }
  });
  onCleanup(() => {
    ui.appState.setSurfaceReferenceHint(surface, null);
  });
}
