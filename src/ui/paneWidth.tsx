import { useTerminalDimensions } from "@opentui/solid";
import { createContext, useContext, type Accessor, type JSX } from "solid-js";

const PaneWidthContext = createContext<Accessor<number> | null>(null);

export function PaneWidthProvider(props: {
  readonly width: Accessor<number>;
  readonly children: JSX.Element;
}) {
  return (
    <PaneWidthContext.Provider value={props.width}>
      {props.children}
    </PaneWidthContext.Provider>
  );
}

/**
 * Returns the actual rendered inner width (in columns) of the enclosing pane/Surface.
 * Falls back to full terminal width when mounted standalone (e.g. Native Pane mode).
 */
export function usePaneWidth(override?: Accessor<number | undefined>): Accessor<number> {
  const ctx = useContext(PaneWidthContext);
  const fallbackDims = ctx ? null : useTerminalDimensions();
  return () => {
    const explicit = override?.();
    if (explicit !== undefined) return Math.max(1, explicit);
    if (ctx) return Math.max(1, ctx());
    return Math.max(1, fallbackDims!().width);
  };
}
