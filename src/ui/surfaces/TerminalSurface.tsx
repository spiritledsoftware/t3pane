import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { KeyHintsBar, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const CSI_RE = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");

function stripControlExceptNewlines(raw: string): string {
  return raw
    .replace(OSC_RE, "")
    .replace(CSI_RE, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "");
}

/**
 * T3 Server-backed PTY terminal drawer/surface (`--single` mode or remote/linked environments).
 * On local environments in native-split mode, `SurfaceManager.openTerminal` spawns a real native shell pane instead.
 */
export function TerminalSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [terminalId, setTerminalId] = createSignal("default");
  const [inputMode, setInputMode] = createSignal(true);
  const [commandLine, setCommandLine] = createSignal("");

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: inputMode });
  }

  const envId = () => ui.activeThreadShell()?.environmentId ?? ui.primaryEnvId();
  const threadId = createMemo(
    () => ui.activeThreadShell()?.thread.id ?? ThreadId.make("t3tui-terminal"),
  );
  const cwd = createMemo(
    () =>
      ui.activeThreadShell()?.thread.worktreePath ??
      ui.activeProject()?.project.workspaceRoot ??
      process.cwd(),
  );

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
          cols: Math.max(40, dims().width - 4),
          rows: Math.max(10, dims().height - 6),
        },
      });
    },
    AsyncResult.initial(),
  );

  // Sync terminal dimensions on resize
  createEffect(() => {
    const e = envId();
    if (!e) return;
    const cols = Math.max(40, dims().width - 4);
    const rows = Math.max(10, dims().height - 6);
    void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.resize, {
      environmentId: e,
      input: { threadId: threadId(), terminalId: terminalId(), cols, rows },
    });
  });

  const bufferText = createMemo(() => {
    const res = termAttachRes();
    if (res._tag !== "Success") return "";
    const text = res.value.output.chunks.map((ch) => ch.data).join("");
    const cleaned = stripControlExceptNewlines(text);
    const lines = cleaned.split("\n");
    return lines.slice(-200).join("\n");
  });

  const writeToPty = async (data: string) => {
    const e = envId();
    if (!e) return;
    await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.write, {
      environmentId: e,
      input: { threadId: threadId(), terminalId: terminalId(), data },
    });
  };

  useKeyboard((key) => {
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (key.name === "escape") {
      key.preventDefault();
      setInputMode((m) => !m);
      return;
    }

    if (key.ctrl && key.name === "c" && inputMode()) {
      key.preventDefault();
      void writeToPty("\x03");
      return;
    }

    if (key.ctrl && key.name === "l" && inputMode()) {
      key.preventDefault();
      const e = envId();
      if (e) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.clear, {
          environmentId: e,
          input: { threadId: threadId(), terminalId: terminalId() },
        });
      }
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
        title={`Terminal (${terminalId()})`}
        subtitle={cwd()}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={2}>
            <text
              fg={c().accent}
              onMouseDown={() => setTerminalId(`term-${Date.now().toString(36).slice(-3)}`)}
            >
              [+ New]
            </text>
            <text
              fg={c().textMuted}
              onMouseDown={() => {
                const e = envId();
                if (!e) return;
                void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.terminal.clear, {
                  environmentId: e,
                  input: { threadId: threadId(), terminalId: terminalId() },
                });
              }}
            >
              [Clear]
            </text>
            <Show when={ui.surfaceManager.isNativeSplitMode && ui.mux.capabilities.nativeShell}>
              <text
                fg={c().accent}
                onMouseDown={() =>
                  void ui.surfaceManager.openTerminal({
                    cwd: cwd(),
                    isLocalEnvironment: true,
                    title: "Shell",
                  })
                }
              >
                [Native Shell]
              </text>
            </Show>
            <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
              [✕]
            </text>
          </box>
        }
      />

      <scrollbox
        flexGrow={1}
        width="100%"
        stickyScroll={true}
        stickyStart="bottom"
        scrollX={false}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{ visible: true }}
      >
        <box padding={1} width="100%">
          <text fg={c().terminalForeground}>
            {bufferText() || (termAttachRes()._tag === "Failure" ? "Terminal connection failed." : "Connecting to T3 server PTY…")}
          </text>
        </box>
      </scrollbox>

      {/* Command Input Line forwarding directly to PTY */}
      <box
        flexDirection="row"
        alignItems="center"
        height={2}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={c().surface}
        border={["top"]}
        borderColor={inputMode() ? c().accent : c().border}
      >
        <text fg={c().accent}>{"$ "}</text>
        <input
          focused={isFocused() && inputMode() && ui.appState.overlay().kind === "none"}
          value={commandLine()}
          placeholder="Type command and press Enter (Ctrl+C sends SIGINT to PTY)…"
          onInput={(v) => setCommandLine(v)}
          onSubmit={(val) => {
            void writeToPty(`${val}\r`);
            setCommandLine("");
          }}
          width="100%"
          textColor={c().terminalForeground}
          backgroundColor={c().surface}
        />
      </box>

      <KeyHintsBar
        hints={[
          { key: "Enter", label: "Send to PTY" },
          { key: "Ctrl+C", label: "SIGINT" },
          { key: "Ctrl+L", label: "Clear" },
          { key: "Esc", label: "Toggle Input" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
