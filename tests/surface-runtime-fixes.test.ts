import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import {
  createLocalGitDiffController,
  execGitAsync,
  type SpawnedGitProcess,
} from "../src/ui/diff/gitLocal.ts";
import { displayWidth } from "../src/ui/paneLayout.ts";
import { parsePreviewExternalUrl } from "../src/ui/surfaces/PreviewSurface.tsx";
import { PendingTerminalCommandQueue } from "../src/ui/terminal/initialCommandQueue.ts";
import { createVirtualTtyHarness } from "./helpers/liveTuiHarness.ts";
import {
  createStubRuntime,
  makeProjectShell,
  makeShellSnapshot,
  makeThreadShell,
} from "./helpers/mockRuntime.ts";

function createControlledProcess() {
  let stdoutController!: ReadableStreamDefaultController<Uint8Array>;
  let stderrController!: ReadableStreamDefaultController<Uint8Array>;
  let resolveExited!: (code: number) => void;
  let killed = false;
  const encoder = new TextEncoder();

  const proc: SpawnedGitProcess = {
    stdout: new ReadableStream<Uint8Array>({
      start(c) {
        stdoutController = c;
      },
    }),
    stderr: new ReadableStream<Uint8Array>({
      start(c) {
        stderrController = c;
      },
    }),
    exited: new Promise<number>((resolve) => {
      resolveExited = resolve;
    }),
    kill() {
      killed = true;
    },
  };

  return {
    proc,
    get killed() {
      return killed;
    },
    finish(stdout: string, stderr: string, exitCode: number) {
      if (stdout) stdoutController.enqueue(encoder.encode(stdout));
      stdoutController.close();
      if (stderr) stderrController.enqueue(encoder.encode(stderr));
      stderrController.close();
      resolveExited(exitCode);
    },
  };
}

describe("DiffSurface local git diff controller and async git runner", () => {
  test("cancels stale overlapping git diff spawns, ignores late output, and reports non-zero exit codes", async () => {
    const procs: Array<ReturnType<typeof createControlledProcess>> = [];
    const diffs: string[] = [];
    const loadingStates: boolean[] = [];
    const errors: string[] = [];

    const controller = createLocalGitDiffController(
      {
        onLoading: (v) => loadingStates.push(v),
        onDiff: (text) => diffs.push(text),
        onError: (msg) => errors.push(msg),
      },
      () => {
        const p = createControlledProcess();
        procs.push(p);
        return p.proc;
      },
    );

    // Start first slow diff, then overlap with a second diff
    const cleanup1 = controller.run(["git", "-C", "/repo", "diff"]);
    const cleanup2 = controller.run(["git", "-C", "/repo", "diff", "main"]);
    expect(procs).toHaveLength(2);
    expect(procs[0]!.killed).toBe(true);
    expect(procs[1]!.killed).toBe(false);

    // Even if the stale first process finishes later, it must NOT overwrite diff or clear loading
    procs[0]!.finish("stale-diff-output", "", 0);
    await Bun.sleep(10);
    expect(diffs).toEqual([]);
    expect(loadingStates.at(-1)).toBe(true);

    // Second (latest) process completes -> updates diff and clears loading
    procs[1]!.finish("fresh-diff-output", "", 0);
    await Bun.sleep(10);
    expect(diffs).toEqual(["fresh-diff-output"]);
    expect(loadingStates.at(-1)).toBe(false);

    // Non-zero exit code clears diff and surfaces stderr
    const cleanup3 = controller.run(["git", "-C", "/repo", "diff", "bad-ref"]);
    procs[2]!.finish("", "fatal: bad revision 'bad-ref'\n", 128);
    await Bun.sleep(10);
    expect(diffs.at(-1)).toBe("");
    expect(loadingStates.at(-1)).toBe(false);
    expect(errors).toEqual(["git diff failed: fatal: bad revision 'bad-ref'"]);

    // Cleanup kills an in-flight process and blocks its late resolution
    const cleanup4 = controller.run(["git", "-C", "/repo", "diff"]);
    cleanup4();
    expect(procs[3]!.killed).toBe(true);
    procs[3]!.finish("post-cleanup-diff", "", 0);
    await Bun.sleep(10);
    expect(diffs.at(-1)).toBe("");

    cleanup1();
    cleanup2();
    cleanup3();
  });

  test("execGitAsync runs without blocking the event loop and drains stdout + stderr concurrently", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-git-async-"));
    try {
      let timerTicks = 0;
      const interval = setInterval(() => {
        timerTicks += 1;
      }, 5);

      const res = await execGitAsync(tmpDir, ["rev-parse", "--is-inside-work-tree"], (args) => {
        expect(args).toEqual(["git", "-C", tmpDir, "rev-parse", "--is-inside-work-tree"]);
        return Bun.spawn(
          [
            "sh",
            "-c",
            "sleep 0.04; printf 'out-ok'; printf 'err-warn' >&2; exit 0",
          ],
          { stdout: "pipe", stderr: "pipe" },
        );
      });
      clearInterval(interval);

      expect(res).toEqual({ exitCode: 0, stdout: "out-ok", stderr: "err-warn" });
      expect(timerTicks).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("PreviewSurface URL validation and thread media reset", () => {
  test("parsePreviewExternalUrl rejects explicit non-http(s) schemes instead of prepending https://", () => {
    expect(parsePreviewExternalUrl("http://localhost:3000")).toEqual({
      ok: true,
      url: "http://localhost:3000/",
    });
    expect(parsePreviewExternalUrl("https://example.com/path?a=1")).toEqual({
      ok: true,
      url: "https://example.com/path?a=1",
    });
    expect(parsePreviewExternalUrl("localhost:3000")).toEqual({
      ok: true,
      url: "https://localhost:3000/",
    });
    expect(parsePreviewExternalUrl("example.com:8080/app")).toEqual({
      ok: true,
      url: "https://example.com:8080/app",
    });
    expect(parsePreviewExternalUrl("127.0.0.1:5173")).toEqual({
      ok: true,
      url: "https://127.0.0.1:5173/",
    });
    expect(parsePreviewExternalUrl("example.com")).toEqual({
      ok: true,
      url: "https://example.com/",
    });

    for (const badScheme of [
      "ftp://example.com/file",
      "file:///etc/passwd",
      "file:/etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "mailto:user@example.com",
      "ws://localhost:8080",
      "tel:12345",
    ]) {
      expect(parsePreviewExternalUrl(badScheme)).toEqual({
        ok: false,
        reason: "unsupported-scheme",
      });
    }

    expect(parsePreviewExternalUrl("")).toEqual({ ok: false, reason: "invalid" });
    expect(parsePreviewExternalUrl("not a valid url")).toEqual({ ok: false, reason: "invalid" });
    expect(parsePreviewExternalUrl("http:missing-slashes")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  test("PreviewSurface resets selectedImagePath when switching active threads", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-preview-reset-"));
    const imgA1 = path.join(tmpDir, "alpha-one.png");
    const imgA2 = path.join(tmpDir, "alpha-two.png");
    const imgB1 = path.join(tmpDir, "beta-one.png");
    // Minimal 1x1 PNG bytes so fs.existsSync is true
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    fs.writeFileSync(imgA1, pngBytes);
    fs.writeFileSync(imgA2, pngBytes);
    fs.writeFileSync(imgB1, pngBytes);

    const envId = EnvironmentId.make("env-local");
    const projId = ProjectId.make("proj-1");
    const threadA = ThreadId.make("thread-a");
    const threadB = ThreadId.make("thread-b");
    const runId = RunId.make("run-1");
    const now = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");

    const mkImgItem = (id: string, imgPath: string) => ({
      position: 0,
      visibility: "local" as const,
      sourceThreadId: threadA,
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        runId,
        type: "dynamic_tool",
        toolName: "read_file",
        viewedImagePath: imgPath,
        status: "completed",
        createdAt: now,
        updatedAt: now,
      } as unknown as OrchestrationV2TurnItem,
    });

    const itemsByThread = new Map<string, ReturnType<typeof mkImgItem>[]>([
      [threadA, [mkImgItem("i-a1", imgA1), mkImgItem("i-a2", imgA2)]],
      [threadB, [mkImgItem("i-b1", imgB1)]],
    ]);

    const runtime = createStubRuntime({
      environments: [
        {
          environmentId: envId,
          label: "Local",
          snapshot: makeShellSnapshot({
            projects: [makeProjectShell({ id: projId, title: "t3pane", workspaceRoot: tmpDir })],
            threads: [
              makeThreadShell({ id: threadA, projectId: projId, title: "Thread A" }),
              makeThreadShell({ id: threadB, projectId: projId, title: "Thread B" }),
            ],
          }),
        },
      ],
      threadDetails: {
        isolatedTimelineVisibleTurnItemsAtom: (key) =>
          Atom.make(itemsByThread.get(key.threadId) ?? []),
      },
    });

    const h = await createVirtualTtyHarness({
      runtime,
      configureAppState: (appState) => {
        appState.selectThread(envId, threadA);
      },
    });

    try {
      const surface = await h.mountSurface({
        id: "preview",
        kind: "preview",
        cols: 100,
        rows: 30,
        title: "Preview",
      });
      await surface.waitForText("alpha-two.png");
      // Initially activeImg is the first image (alpha-one.png -> appears in the active path block)
      expect(surface.getScreen()).toContain(path.basename(tmpDir));

      // Click "alpha-two.png" in the chip strip to set selectedImagePath = imgA2
      const lines = surface.getScreen().split("\n");
      const chipRowIdx = lines.findIndex((line) => line.includes("alpha-two.png"));
      expect(chipRowIdx).toBeGreaterThanOrEqual(0);
      const chipLine = lines[chipRowIdx]!;
      const chipIdx = chipLine.indexOf("alpha-two.png");
      expect(chipIdx).toBeGreaterThanOrEqual(0);
      const chipCol = displayWidth(chipLine.slice(0, chipIdx)) + 2;
      const chipRow = chipRowIdx + 1;
      surface.sendKeys(`\x1b[<0;${chipCol};${chipRow}M\x1b[<0;${chipCol};${chipRow}m`);
      await surface.waitFor(() =>
        surface.getScreen().includes(`${path.basename(tmpDir)}/alpha-two.png`),
      );

      // Switch to Thread B: selectedImagePath must reset so beta-one.png is shown (not alpha-two.png)
      h.appState.selectThread(envId, threadB);
      await surface.waitForText("beta-one.png");
      expect(surface.getScreen()).toContain("beta-one.png");
      expect(surface.getScreen()).not.toContain("alpha-two.png");

      // Switch back to Thread A: selectedImagePath was reset to null, so alpha-one.png is active again
      h.appState.selectThread(envId, threadA);
      await surface.waitFor(() =>
        surface.getScreen().includes(`${path.basename(tmpDir)}/alpha-one.png`),
      );
      expect(surface.getScreen()).not.toContain(`${path.basename(tmpDir)}/alpha-two.png`);
    } finally {
      await h.cleanup();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("PendingTerminalCommandQueue lifecycle and attach coordination", () => {
  test("does not send early before PTY attach completes on a slow/remote server, then delivers once on attach Success", async () => {
    const writes: Array<{ environmentId: string; threadId: string; terminalId: string; data: string }> = [];
    const queue = new PendingTerminalCommandQueue((entry) => writes.push(entry));

    queue.schedule({
      environmentId: "env-remote",
      threadId: "thread-a",
      terminalId: "term-2",
      data: "bun run dev\r",
    });
    expect(queue.pendingCount).toBe(1);

    // Waiting well past 250ms while PTY attach is still in flight must NOT send prematurely
    await Bun.sleep(300);
    expect(writes).toEqual([]);
    expect(queue.pendingCount).toBe(1);

    // Attach completes for a different thread -> does NOT flush thread-a's command
    expect(queue.notifyAttached("env-remote", "thread-b", "term-2")).toBe(false);
    expect(writes).toHaveLength(0);

    // Slow attach finally reaches Success for exact (env-remote, thread-a, term-2) -> delivers once
    expect(queue.notifyAttached("env-remote", "thread-a", "term-2")).toBe(true);
    expect(writes).toEqual([
      {
        environmentId: "env-remote",
        threadId: "thread-a",
        terminalId: "term-2",
        data: "bun run dev\r",
      },
    ]);
    expect(queue.pendingCount).toBe(0);

    // Subsequent attach notifications do NOT double-deliver
    expect(queue.notifyAttached("env-remote", "thread-a", "term-2")).toBe(false);
    expect(writes).toHaveLength(1);
    queue.dispose();
  });

  test("cancels pending entries and post-attach timers on dispose so commands never fire post-unmount", async () => {
    const writes: Array<{ environmentId: string; threadId: string; terminalId: string; data: string }> = [];
    const queue = new PendingTerminalCommandQueue((entry) => writes.push(entry), 30);

    queue.schedule({
      environmentId: "env-1",
      threadId: "thread-1",
      terminalId: "term-2",
      data: "bun test\r",
    });
    expect(queue.notifyAttached("env-1", "thread-1", "term-2")).toBe(true);
    expect(queue.pendingCount).toBe(1);

    // Unmount before post-attach settle timer fires -> clears timer and prevents write
    queue.dispose();
    expect(queue.pendingCount).toBe(0);

    await Bun.sleep(60);
    expect(writes).toEqual([]);

    // Post-dispose schedule/notifyAttached calls are ignored
    queue.schedule({
      environmentId: "env-1",
      threadId: "thread-1",
      terminalId: "term-3",
      data: "echo nope\r",
    });
    expect(queue.notifyAttached("env-1", "thread-1", "term-3")).toBe(false);
    expect(writes).toEqual([]);
  });

  test("cancel drops queued command on attach failure or tab close", async () => {
    const writes: unknown[] = [];
    const queue = new PendingTerminalCommandQueue((entry) => writes.push(entry), 25);

    queue.schedule({
      environmentId: "env-1",
      threadId: "thread-1",
      terminalId: "term-2",
      data: "bun run build\r",
    });
    queue.cancel("env-1", "thread-1", "term-2");
    expect(queue.pendingCount).toBe(0);
    expect(queue.notifyAttached("env-1", "thread-1", "term-2")).toBe(false);

    await Bun.sleep(50);
    expect(writes).toEqual([]);
    queue.dispose();
  });
});
