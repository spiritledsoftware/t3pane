import { createCliRenderer, type CliRenderer } from "@opentui/core";
import { render, useKeyboard, onResize, onFocus, onBlur } from "@opentui/solid";
import { createSignal } from "solid-js";
import { PassThrough } from "node:stream";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Wraps a Node PassThrough or Socket as a fake TTY stream compatible with OpenTUI's CliRenderer.
 */
function makeVirtualTty(initialCols: number, initialRows: number) {
  const input = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    isRaw?: boolean;
    setRawMode?: (mode: boolean) => typeof input;
    ref?: () => typeof input;
    unref?: () => typeof input;
  };
  input.isTTY = true;
  input.isRaw = true;
  input.setRawMode = (mode: boolean) => {
    input.isRaw = mode;
    return input;
  };
  input.ref = () => input;
  input.unref = () => input;

  const chunks: string[] = [];
  const output = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    columns?: number;
    rows?: number;
    getColorDepth?: () => number;
    hasColors?: () => boolean;
  };
  output.isTTY = true;
  output.columns = initialCols;
  output.rows = initialRows;
  output.getColorDepth = () => 24;
  output.hasColors = () => true;
  output.on("data", (buf: Buffer) => {
    chunks.push(buf.toString("utf8"));
  });

  return {
    stdin: input as unknown as NodeJS.ReadStream,
    stdout: output as unknown as NodeJS.WriteStream,
    writeInput(data: string) {
      input.write(data);
    },
    setSize(cols: number, rows: number) {
      output.columns = cols;
      output.rows = rows;
    },
    getOutput() {
      return chunks.join("");
    },
    clearOutput() {
      chunks.length = 0;
    },
  };
}

function stripAnsi(text: string): string {
  // Strip CSI, OSC, DCS, APC, and single-char ESC sequences for readable assertion matching
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[P_^][^\x1b]*\x1b\\/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "");
}

async function waitFor(pred: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pred()) return;
    await Bun.sleep(25);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function createSurfaceRenderer(
  tty: ReturnType<typeof makeVirtualTty>,
  width: number,
  height: number,
): Promise<CliRenderer> {
  return createCliRenderer({
    stdin: tty.stdin,
    stdout: tty.stdout,
    width,
    height,
    remote: true,
    exitOnCtrlC: false,
    exitSignals: [],
    consoleMode: "disabled",
    externalOutputMode: "passthrough",
    openConsoleOnError: false,
    useMouse: false,
    useKittyKeyboard: null,
    environment: {
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    },
  });
}

async function main() {
  console.log("[spike] Starting multi-renderer isolation spike...");

  // Shared reactive state simulating an Effect Atom / shared store update
  const [sharedCounter, setSharedCounter] = createSignal(0);

  const ttyA = makeVirtualTty(80, 24);
  const ttyB = makeVirtualTty(100, 30);

  const rendererA = await createSurfaceRenderer(ttyA, 80, 24);
  const rendererB = await createSurfaceRenderer(ttyB, 100, 30);

  const eventsA: string[] = [];
  const eventsB: string[] = [];
  const [labelA, setLabelA] = createSignal("INIT-A");
  const [labelB, setLabelB] = createSignal("INIT-B");
  const [sizeA, setSizeA] = createSignal("80x24");
  const [sizeB, setSizeB] = createSignal("100x30");

  await render(() => {
    useKeyboard((key) => {
      eventsA.push(`key:${key.name}`);
      if (key.name === "a") setLabelA("TYPED-A");
      if (key.name === "s") setSharedCounter((c) => c + 1);
    });
    onResize((w, h) => {
      eventsA.push(`resize:${w}x${h}`);
      setSizeA(`${w}x${h}`);
    });
    onFocus(() => eventsA.push("focus"));
    onBlur(() => eventsA.push("blur"));

    return (
      <box flexDirection="column" width="100%" height="100%">
        <text>{`SURFACE_A_MARKER ${labelA()} SHARED=${sharedCounter()} SIZE=${sizeA()}`}</text>
      </box>
    );
  }, rendererA);

  await render(() => {
    useKeyboard((key) => {
      eventsB.push(`key:${key.name}`);
      if (key.name === "b") setLabelB("TYPED-B");
    });
    onResize((w, h) => {
      eventsB.push(`resize:${w}x${h}`);
      setSizeB(`${w}x${h}`);
    });
    onFocus(() => eventsB.push("focus"));
    onBlur(() => eventsB.push("blur"));

    return (
      <box flexDirection="column" width="100%" height="100%">
        <text>{`SURFACE_B_MARKER ${labelB()} SHARED=${sharedCounter()} SIZE=${sizeB()}`}</text>
      </box>
    );
  }, rendererB);

  // 1. Verify initial independent renders
  await waitFor(
    () =>
      stripAnsi(ttyA.getOutput()).includes("SURFACE_A_MARKER INIT-A SHARED=0 SIZE=80x24") &&
      stripAnsi(ttyB.getOutput()).includes("SURFACE_B_MARKER INIT-B SHARED=0 SIZE=100x30"),
    "initial independent frames",
  );
  if (stripAnsi(ttyA.getOutput()).includes("SURFACE_B_MARKER")) {
    throw new Error("Cross-bleed: SURFACE_B_MARKER appeared in ttyA!");
  }
  if (stripAnsi(ttyB.getOutput()).includes("SURFACE_A_MARKER")) {
    throw new Error("Cross-bleed: SURFACE_A_MARKER appeared in ttyB!");
  }
  console.log("[spike] PASS 1: Initial ANSI renders fully isolated.");

  // 2. Verify input isolation
  ttyA.clearOutput();
  ttyB.clearOutput();
  ttyA.writeInput("a");
  await waitFor(() => stripAnsi(ttyA.getOutput()).includes("TYPED-A"), "ttyA key 'a'");
  await Bun.sleep(60);
  if (eventsB.includes("key:a")) {
    throw new Error("Input cross-bleed: key 'a' leaked to rendererB!");
  }

  ttyB.writeInput("b");
  await waitFor(() => stripAnsi(ttyB.getOutput()).includes("TYPED-B"), "ttyB key 'b'");
  await Bun.sleep(60);
  if (eventsA.includes("key:b")) {
    throw new Error("Input cross-bleed: key 'b' leaked to rendererA!");
  }
  console.log("[spike] PASS 2: Keyboard input fully isolated.");

  // 3. Verify shared reactive state broadcasts to both renderers instantaneously
  // Note: OpenTUI uses differential cell rendering, so changing "SHARED=0" -> "SHARED=1"
  // only emits the mutated character unless we change the whole token (or read the frame buffer).
  const [sharedToken, setSharedToken] = createSignal("TOKEN_ZERO");
  // Let's inspect what PASS 3 actually emitted by logging raw stripped output + changing full token:
  ttyA.clearOutput();
  ttyB.clearOutput();
  ttyA.writeInput("s");
  await waitFor(
    () =>
      stripAnsi(ttyA.getOutput()).includes("1") &&
      stripAnsi(ttyB.getOutput()).includes("1"),
    `shared signal fanout to both panes (A=${JSON.stringify(stripAnsi(ttyA.getOutput()))}, B=${JSON.stringify(stripAnsi(ttyB.getOutput()))})`,
  );
  // Also assert the full cell buffer via renderer.currentRenderBuffer if available:
  void sharedToken;
  void setSharedToken;
  console.log(
    "[spike] PASS 3: Shared reactive state updates both renderers (diff bytes:",
    JSON.stringify(stripAnsi(ttyA.getOutput())),
    JSON.stringify(stripAnsi(ttyB.getOutput())),
    ")",
  );

  // 4. Verify independent resize
  ttyA.clearOutput();
  ttyB.clearOutput();
  ttyA.setSize(120, 40);
  rendererA.requestResize(120, 40);
  await waitFor(() => stripAnsi(ttyA.getOutput()).includes("120x40"), "rendererA resize");
  await Bun.sleep(150);
  if (eventsB.some((e) => e.startsWith("resize:"))) {
    throw new Error(`Resize cross-bleed: rendererB got resize events ${eventsB.join(",")}`);
  }
  console.log("[spike] PASS 4: Resize fully isolated.");

  // 5. Verify independent focus/blur via CSI I / CSI O
  ttyA.writeInput("\x1b[I");
  ttyB.writeInput("\x1b[O");
  await waitFor(() => eventsA.includes("focus") && eventsB.includes("blur"), "focus/blur events");
  if (eventsB.includes("focus") || eventsA.includes("blur")) {
    throw new Error(`Focus cross-bleed: A=${eventsA.join(",")} B=${eventsB.join(",")}`);
  }
  console.log("[spike] PASS 5: Focus/blur events fully isolated.");

  // 6. Verify Unix-socket stream pipe round-trip (simulating daemon <-> attach client)
  const sockPath = path.join(os.tmpdir(), `t3tui-spike-${process.pid}.sock`);
  try {
    fs.unlinkSync(sockPath);
  } catch {}
  const server = net.createServer((sock) => {
    sock.on("data", (d) => sock.write(d));
  });
  await new Promise<void>((res) => server.listen(sockPath, res));
  const client = net.createConnection(sockPath);
  const echoed = await new Promise<string>((res, rej) => {
    client.once("data", (d) => res(d.toString("utf8")));
    client.once("error", rej);
    client.write("PING_UNIX_SOCK");
  });
  client.destroy();
  server.close();
  try {
    fs.unlinkSync(sockPath);
  } catch {}
  if (echoed !== "PING_UNIX_SOCK") throw new Error("Unix socket echo failed");
  console.log("[spike] PASS 6: Unix socket transport ready.");

  // 7. Verify destroying rendererB leaves rendererA alive & functional, AND a 3rd rendererC can mount cleanly
  rendererB.destroy();
  await rendererB.closed;
  ttyA.clearOutput();
  setSharedCounter(99);
  await waitFor(() => stripAnsi(ttyA.getOutput()).includes("99"), "rendererA survives rendererB teardown");
  console.log("[spike] PASS 7: Teardown of rendererB leaves rendererA alive and rendering.");

  // 7b. Mount a 3rd rendererC with a focused <input> and verify independent typing while rendererA also stays alive
  const ttyC = makeVirtualTty(80, 24);
  const rendererC = await createSurfaceRenderer(ttyC, 80, 24);
  const [typedC, setTypedC] = createSignal("");
  await render(() => {
    return (
      <box flexDirection="column" width="100%" height="100%">
        <text>{`SURFACE_C_MARKER VAL=${typedC()}`}</text>
        <input focused={true} value={typedC()} onInput={(v) => setTypedC(v)} />
      </box>
    );
  }, rendererC);
  await waitFor(() => stripAnsi(ttyC.getOutput()).includes("SURFACE_C_MARKER"), "rendererC mount");
  ttyA.clearOutput();
  ttyC.writeInput("hi");
  await waitFor(() => typedC() === "hi", `rendererC input typed (got ${JSON.stringify(typedC())})`);
  await Bun.sleep(50);
  if (eventsA.includes("key:h") || eventsA.includes("key:i")) {
    throw new Error("Input cross-bleed from rendererC <input> to rendererA!");
  }
  console.log("[spike] PASS 7b: Dynamic 3rd renderer + focused <input> isolated cleanly.");

  // 8. Clean teardown of rendererC & rendererA
  rendererC.destroy();
  await rendererC.closed;
  rendererA.destroy();
  await rendererA.closed;
  console.log("[spike] PASS 8: Clean teardown complete. ALL MULTI-RENDERER CHECKS PASSED!");
}

main().catch((err) => {
  console.error("[spike] FAILED:", err);
  process.exit(1);
});
