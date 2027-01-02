import { StyledText, type TextRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { usePaneWidth } from "../paneWidth.tsx";
import { KeyHintsBar, QuietAction, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";
import { PendingTerminalCommandQueue } from "../terminal/initialCommandQueue.ts";
import { VtRenderScheduler } from "../terminal/vtRenderScheduler.ts";
import { VtScreen, keyEventToPtySequence } from "../terminal/vtScreen.ts";

/**
 * Full VT100/xterm-256color/truecolor T3 Server-backed PTY terminal drawer/surface
 * (`--single` mode or remote/linked environments).
 * On local environments in native-split mode, `SurfaceManager.openTerminal` spawns a real native shell pane instead.
 */
export function TerminalSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [tabs, setTabs] = createSignal<ReadonlyArray<string>>(["default"]);
  const [terminalId, setTerminalId] = createSignal("default");
  const [captureInput, setCaptureInput] = createSignal(true);
  const [renderTick, setRenderTick] = createSignal(0);

  useSurfaceKeyContext("terminal", () => ({
    active: isFocused(),
    terminalFocus: isFocused() && captureInput(),
    editableFocus: isFocused() && captureInput(),
  }));

  const envId = () => ui.activeThreadShell()?.environmentId ?? ui.primaryEnvId();
  const threadId = createMemo(
    () => ui.activeThreadShell()?.thread.id ?? ThreadId.make("t3pane-terminal"),
  );
  const cwd = createMemo(
    () =>
      ui.activeThreadShell()?.thread.worktreePath ??
      ui.activeProject()?.project.workspaceRoot ??
      process.cwd(),
  );

  const paneWidth = usePaneWidth();

  // Estimate inner grid dimensions accurately for both standalone and single-pane right split
  const gridSize = createMemo(() => {
    const totalH = dims().height;
    const paneW = paneWidth();
    return {
      cols: Math.max(20, paneW - 2),
      rows: Math.max(8, totalH - 3),
    };
  });

  // Dedicated headless VT100 emulator instance per mounted TerminalSurface
  const vt = new VtScreen(gridSize().cols, gridSize().rows, 1000);
  const renderScheduler = new VtRenderScheduler(() => {
    setRenderTick((t) => t + 1);
  });
  let fedSessionKey = "";
  let fedChunkCount = 0;
  let fedLastChunkLen = 0;

  const initialCommandQueue = new PendingTerminalCommandQueue<EnvironmentId, ThreadId>((entry) => {
    void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.write, {
      environmentId: entry.environmentId,
      input: {
        threadId: entry.threadId,
        terminalId: entry.terminalId,
        data: entry.data,
      },
    });
  });

  onCleanup(() => {
    initialCommandQueue.dispose();
    renderScheduler.dispose();
    vt.dispose();
  });

  // Attach to T3 Code server's persistent PTY stream
  const termAttachRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.terminal.attach({
        environmentId: e,
        input: {
          threadId: threadId(),
          terminalId: terminalId(),
          cwd: cwd(),
          cols: gridSize().cols,
          rows: gridSize().rows,
        },
      });
    },
    AsyncResult.initial(),
  );

  // Resize headless VT100 + notify server PTY when dimensions change
  createEffect(() => {
    const { cols, rows } = gridSize();
    vt.resize(cols, rows);
    renderScheduler.flush();
    const e = envId();
    if (!e) return;
    void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.resize, {
      environmentId: e,
      input: { threadId: threadId(), terminalId: terminalId(), cols, rows },
    });
  });

  // Incrementally stream raw ANSI bytes from T3 server chunks into the VT100 screen
  createEffect(() => {
    const curEnvId = envId();
    const curThreadId = threadId();
    const curTerminalId = terminalId();
    const key = `${curEnvId ?? ""}:${curThreadId}:${curTerminalId}`;
    const res = termAttachRes();
    if (key !== fedSessionKey) {
      fedSessionKey = key;
      fedChunkCount = 0;
      fedLastChunkLen = 0;
      vt.reset();
      renderScheduler.flush();
    }
    if (res._tag === "Failure") {
      if (curEnvId) {
        initialCommandQueue.cancel(curEnvId, curThreadId, curTerminalId);
      }
      return;
    }
    if (res._tag !== "Success") return;

    if (curEnvId) {
      initialCommandQueue.notifyAttached(curEnvId, curThreadId, curTerminalId);
    }

    const chunks = res.value.output.chunks;
    // Detect buffer reset / clear
    if (
      chunks.length < fedChunkCount ||
      (chunks.length === fedChunkCount &&
        chunks.length > 0 &&
        chunks[chunks.length - 1]!.data.length < fedLastChunkLen)
    ) {
      vt.reset();
      fedChunkCount = 0;
      fedLastChunkLen = 0;
      renderScheduler.flush();
    }

    let delta = "";
    if (fedChunkCount > 0 && chunks.length >= fedChunkCount) {
      const prevTail = chunks[fedChunkCount - 1]!.data;
      if (prevTail.length > fedLastChunkLen) {
        delta += prevTail.slice(fedLastChunkLen);
      }
    }
    for (let i = fedChunkCount; i < chunks.length; i++) {
      delta += chunks[i]!.data;
    }

    if (chunks.length > 0) {
      fedChunkCount = chunks.length;
      fedLastChunkLen = chunks[chunks.length - 1]!.data.length;
    }

    if (delta.length > 0) {
      vt.write(delta, () => {
        renderScheduler.schedule();
      });
    }
  });

  let screenTextRef: TextRenderable | undefined;

  const styledScreen = createMemo<StyledText>(() => {
    void renderTick();
    const theme = ui.theme();
    return vt.renderToStyledText({
      defaultFg: theme.colors.terminalForeground,
      defaultBg: theme.colors.terminalBackground,
      cursorFg: theme.colors.terminalBackground,
      cursorBg: captureInput() && isFocused() ? theme.colors.accent : theme.colors.textMuted,
      light: theme.appearance === "light",
      showCursor: isFocused(),
    });
  });

  // Assign StyledText directly on the TextRenderable so @opentui/solid doesn't coerce it to "[object Object]"
  createEffect(() => {
    const st = styledScreen();
    if (screenTextRef) {
      screenTextRef.content = st;
    }
  });

  const writeToPty = (data: string) => {
    const e = envId();
    if (!e || !data) return;
    if (vt.isScrolledUp) {
      vt.scrollToBottom();
      renderScheduler.flush();
    }
    void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.write, {
      environmentId: e,
      input: { threadId: threadId(), terminalId: terminalId(), data },
    });
  };

  let nextTabNum = 1;
  const spawnNewTab = (initialCommand?: string) => {
    const nextId = `term-${++nextTabNum}`;
    const targetEnvId = envId();
    const targetThreadId = threadId();
    setTabs((prev) => [...prev, nextId]);
    setTerminalId(nextId);
    if (initialCommand && targetEnvId) {
      initialCommandQueue.schedule({
        environmentId: targetEnvId,
        threadId: targetThreadId,
        terminalId: nextId,
        data: initialCommand,
      });
    }
  };

  const closeActiveTab = () => {
    const e = envId();
    const cur = terminalId();
    if (e) {
      initialCommandQueue.cancel(e, threadId(), cur);
      void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.close, {
        environmentId: e,
        input: { threadId: threadId(), terminalId: cur },
      });
    }
    const list = tabs();
    if (list.length <= 1) {
      void ui.dispatchCommand("rightPanel.close");
      return;
    }
    const nextList = list.filter((id) => id !== cur);
    setTabs(nextList);
    setTerminalId(nextList[nextList.length - 1] ?? "default");
  };

  const cycleTab = (delta: 1 | -1) => {
    const list = tabs();
    if (list.length <= 1) return;
    const idx = Math.max(0, list.indexOf(terminalId()));
    setTerminalId(list[(idx + delta + list.length) % list.length]!);
  };

  let lastTermCmdSeq = 0;
  createEffect(() => {
    const cmd = ui.appState.terminalCommand();
    if (!cmd || cmd.seq === lastTermCmdSeq) return;
    lastTermCmdSeq = cmd.seq;
    if (cmd.targetSurfaceId && cmd.targetSurfaceId !== ui.surface.id) return;
    switch (cmd.kind) {
      case "new":
        ui.appState.consumeTerminalCommand(cmd.seq);
        spawnNewTab(cmd.commandText);
        break;
      case "close":
        if (isFocused()) {
          ui.appState.consumeTerminalCommand(cmd.seq);
          closeActiveTab();
        }
        break;
      case "previous":
        if (isFocused()) {
          ui.appState.consumeTerminalCommand(cmd.seq);
          cycleTab(-1);
        }
        break;
      case "next":
        if (isFocused()) {
          ui.appState.consumeTerminalCommand(cmd.seq);
          cycleTab(1);
        }
        break;
    }
  });

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    // Ctrl+] releases direct PTY capture so normal navigation keys work cleanly
    if (key.ctrl && key.name === "]") {
      key.preventDefault();
      setCaptureInput((v) => !v);
      return;
    }

    // Shift+PageUp / Shift+PageDown scrolls VT100 scrollback history
    if (key.shift && key.name === "pageup") {
      key.preventDefault();
      vt.scrollLines(-Math.max(4, Math.floor(gridSize().rows / 2)));
      renderScheduler.flush();
      return;
    }
    if (key.shift && key.name === "pagedown") {
      key.preventDefault();
      vt.scrollLines(Math.max(4, Math.floor(gridSize().rows / 2)));
      renderScheduler.flush();
      return;
    }

    // When NOT capturing direct PTY input, offer clean navigation/management keys
    if (!captureInput()) {
      if (key.name === "i" || key.name === "return") {
        key.preventDefault();
        setCaptureInput(true);
      } else if (key.name === "k" || key.name === "up") {
        key.preventDefault();
        vt.scrollLines(-3);
        renderScheduler.flush();
      } else if (key.name === "j" || key.name === "down") {
        key.preventDefault();
        vt.scrollLines(3);
        renderScheduler.flush();
      } else if (key.name === "n") {
        key.preventDefault();
        spawnNewTab();
      } else if (key.name === "y") {
        key.preventDefault();
        ui.copyToClipboard(vt.getPlainLines().join("\n"), "Copied terminal viewport");
      }
      return;
    }

    // Forward raw VT100 sequence directly to server PTY
    const seq = keyEventToPtySequence(key, vt.applicationCursorKeys);
    if (seq !== null) {
      key.preventDefault();
      writeToPty(seq);
    }
  });

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={c().terminalBackground}
    >
      <SurfaceHeader
        title={`${ui.icons().terminal} Terminal`}
        subtitle={captureInput() ? "PTY LIVE" : "SCROLL"}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={2} flexShrink={0}>
            <For each={tabs()}>
              {(id, idx) => (
                <text
                  fg={terminalId() === id ? c().accent : c().textMuted}
                  onMouseDown={() => setTerminalId(id)}
                >
                  {terminalId() === id ? <strong>{`#${idx() + 1}`}</strong> : `#${idx() + 1}`}
                </text>
              )}
            </For>
            <QuietAction label={ui.icons().plus} color={c().accent} onPress={() => spawnNewTab()} />
            <QuietAction
              label="clr"
              onPress={() => {
                const e = envId();
                if (!e) return;
                vt.reset();
                renderScheduler.flush();
                void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.clear, {
                  environmentId: e,
                  input: { threadId: threadId(), terminalId: terminalId() },
                });
              }}
            />
            <Show when={ui.surfaceManager.isNativeSplitMode && ui.mux.capabilities.nativeShell}>
              <QuietAction
                label="native"
                color={c().accent}
                onPress={() =>
                  void ui.surfaceManager.openTerminal({
                    cwd: cwd(),
                    isLocalEnvironment: true,
                    title: "Shell",
                  })
                }
              />
            </Show>
            <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
              {ui.icons().close}
            </text>
          </box>
        }
      />

      {/* Full-color VT100 Cell Grid */}
      <box
        flexGrow={1}
        width="100%"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={c().terminalBackground}
        onMouseDown={() => setCaptureInput(true)}
      >
        <Show
          when={termAttachRes()._tag !== "Failure"}
          fallback={<text fg={c().error}>Terminal connection failed.</text>}
        >
          <text
            ref={(el) => {
              screenTextRef = el;
              el.content = styledScreen();
            }}
            wrapMode="none"
          />
        </Show>
      </box>

      <KeyHintsBar
        hints={
          captureInput()
            ? [
                { key: "Ctrl+]", label: "Scroll Mode" },
                { key: "Shift+PgUp/Dn", label: "Scrollback" },
                { key: "F6", label: "Next Pane" },
                { key: "Alt+W", label: "Close" },
              ]
            : [
                { key: "i/Enter", label: "Resume PTY" },
                { key: "j/k", label: "Scroll" },
                { key: "y", label: "Copy Screen" },
                { key: "n", label: "New Tab" },
              ]
        }
        statusRight={vt.isScrolledUp ? "SCROLLED" : `${gridSize().cols}×${gridSize().rows}`}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
