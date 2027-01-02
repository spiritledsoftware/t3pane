import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { createEffect, createRoot } from "solid-js";
import { createAppState } from "../src/state/appState.ts";

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-appstate-test-"));
const prevXdgConfig = process.env.XDG_CONFIG_HOME;
const prevXdgState = process.env.XDG_STATE_HOME;
const prevT3Home = process.env.T3_HOME;

process.env.XDG_CONFIG_HOME = path.join(isolatedRoot, "config");
process.env.XDG_STATE_HOME = path.join(isolatedRoot, "state");
process.env.T3_HOME = path.join(isolatedRoot, "t3home");

afterAll(() => {
  if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = prevXdgConfig;
  if (prevXdgState === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = prevXdgState;
  if (prevT3Home === undefined) delete process.env.T3_HOME;
  else process.env.T3_HOME = prevT3Home;
  fs.rmSync(isolatedRoot, { recursive: true, force: true });
});

const ENV1 = EnvironmentId.make("env-1");
const ENV2 = EnvironmentId.make("env-2");
const PROJ1 = ProjectId.make("proj-1");
const PROJ2 = ProjectId.make("proj-2");
const T1 = ThreadId.make("thread-1");
const T2 = ThreadId.make("thread-2");

describe("appState navigation history with drafts", () => {
  test("goForward restores draft entries and round-trips cleanly across multiple drafts and threads", () => {
    const app = createAppState();

    app.selectThread(ENV1, T1);
    app.startNewDraft(ENV1, PROJ1, {
      workspaceMode: "local",
      baseBranch: "dev",
      worktreePath: null,
    });
    const draft1 = app.activeDraft()!;
    app.startNewDraft(ENV2, PROJ2, {
      workspaceMode: "worktree",
      baseBranch: "release",
      worktreePath: "/tmp/wt-draft-2",
    });
    const draft2 = app.activeDraft()!;
    app.selectThread(ENV2, T2);

    expect(draft1.draftId).not.toBe(draft2.draftId);
    expect(app.history().map((h) => h.kind)).toEqual(["thread", "draft", "draft", "thread"]);
    expect(app.historyIndex()).toBe(3);

    // Step all the way back: T2 -> draft2 -> draft1 -> T1
    app.goBack();
    expect(app.historyIndex()).toBe(2);
    expect(app.activeThread()).toBeNull();
    expect(app.activeEnvironmentId()).toBe(ENV2);
    expect(app.activeDraft()).toEqual(draft2);
    expect(app.singleMainView()).toBe("thread");

    app.goBack();
    expect(app.historyIndex()).toBe(1);
    expect(app.activeThread()).toBeNull();
    expect(app.activeEnvironmentId()).toBe(ENV1);
    expect(app.activeDraft()).toEqual(draft1);
    expect(app.singleMainView()).toBe("thread");

    app.goBack();
    expect(app.historyIndex()).toBe(0);
    expect(app.activeDraft()).toBeNull();
    expect(app.activeEnvironmentId()).toBe(ENV1);
    expect(app.activeThread()).toEqual({ environmentId: ENV1, threadId: T1 });

    // Step all the way forward: T1 -> draft1 -> draft2 -> T2
    app.setSingleMainView("files");
    app.goForward();
    expect(app.historyIndex()).toBe(1);
    expect(app.activeThread()).toBeNull();
    expect(app.activeEnvironmentId()).toBe(ENV1);
    expect(app.activeDraft()).toEqual(draft1);
    expect(app.singleMainView()).toBe("thread");

    app.goForward();
    expect(app.historyIndex()).toBe(2);
    expect(app.activeThread()).toBeNull();
    expect(app.activeEnvironmentId()).toBe(ENV2);
    expect(app.activeDraft()).toEqual(draft2);
    expect(app.singleMainView()).toBe("thread");

    app.goForward();
    expect(app.historyIndex()).toBe(3);
    expect(app.activeDraft()).toBeNull();
    expect(app.activeEnvironmentId()).toBe(ENV2);
    expect(app.activeThread()).toEqual({ environmentId: ENV2, threadId: T2 });
    expect(app.singleMainView()).toBe("thread");
  });

  test("consecutive drafts in the same environment get distinct draftIds and history entries", () => {
    const app = createAppState();

    app.startNewDraft(ENV1, PROJ1);
    const first = app.activeDraft()!;
    app.startNewDraft(ENV1, PROJ1);
    const second = app.activeDraft()!;

    expect(first.draftId).not.toBe(second.draftId);
    expect(app.history().length).toBe(2);
    expect(app.history()[0]?.draftId).toBe(first.draftId);
    expect(app.history()[1]?.draftId).toBe(second.draftId);
    expect(app.historyIndex()).toBe(1);

    app.goBack();
    expect(app.activeThread()).toBeNull();
    expect(app.activeDraft()?.draftId).toBe(first.draftId);

    app.goForward();
    expect(app.activeThread()).toBeNull();
    expect(app.activeDraft()?.draftId).toBe(second.draftId);
  });

  test("batches thread/draft transitions so SolidJS effects never observe (null, null) or (non-null, non-null)", () => {
    const app = createAppState();
    app.selectThread(ENV1, T1);

    let fallbackTriggers = 0;
    let bothNonNullObserved = 0;

    const dispose = createRoot((disposeFn) => {
      createEffect(() => {
        const thread = app.activeThread();
        const draft = app.activeDraft();
        if (thread !== null && draft !== null) {
          bothNonNullObserved += 1;
        }
        if (!thread && !draft) {
          fallbackTriggers += 1;
          app.selectThread(ENV1, T1);
        }
      });
      return disposeFn;
    });

    try {
      app.startNewDraft(ENV2, PROJ2, {
        workspaceMode: "worktree",
        baseBranch: "main",
        worktreePath: "/tmp/wt-batched",
      });
      const draft = app.activeDraft();
      expect(draft).not.toBeNull();
      expect(app.activeThread()).toBeNull();

      app.selectThread(ENV2, T2);
      expect(app.activeDraft()).toBeNull();
      expect(app.activeThread()).toEqual({ environmentId: ENV2, threadId: T2 });

      app.goBack();
      expect(app.activeThread()).toBeNull();
      expect(app.activeDraft()).toEqual(draft);

      app.goBack();
      expect(app.activeDraft()).toBeNull();
      expect(app.activeThread()).toEqual({ environmentId: ENV1, threadId: T1 });

      app.goForward();
      expect(app.activeThread()).toBeNull();
      expect(app.activeDraft()).toEqual(draft);

      app.goForward();
      expect(app.activeDraft()).toBeNull();
      expect(app.activeThread()).toEqual({ environmentId: ENV2, threadId: T2 });

      expect(fallbackTriggers).toBe(0);
      expect(bothNonNullObserved).toBe(0);
    } finally {
      dispose();
    }
  });

  test("gates watchTuiKeybindings on persistTuiSettings=false and disposes retained watchers cleanly", () => {
    const freshRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-appstate-watch-"));
    const savedT3Home = process.env.T3_HOME;
    const savedXdgConfig = process.env.XDG_CONFIG_HOME;
    process.env.T3_HOME = path.join(freshRoot, "t3home");
    process.env.XDG_CONFIG_HOME = path.join(freshRoot, "config");

    try {
      const userdataDir = path.join(process.env.T3_HOME, "userdata");
      expect(fs.existsSync(userdataDir)).toBe(false);

      // When persistTuiSettings is false, watchTuiKeybindings must NOT run (so userdataDir is not created)
      const isolated = createAppState({ persistTuiSettings: false });
      try {
        expect(fs.existsSync(userdataDir)).toBe(false);
        expect(typeof isolated.dispose).toBe("function");
      } finally {
        isolated.dispose();
        // Calling dispose twice is idempotent
        isolated.dispose();
      }

      // When persistTuiSettings is true, watchers attach and dispose() tears them down cleanly;
      // malformed tui-settings.json on disk is not overwritten by updateTuiSettings.
      fs.mkdirSync(userdataDir, { recursive: true });
      const settingsPath = path.join(userdataDir, "tui-settings.json");
      const broken = '{"nerdFontIcons": true';
      fs.writeFileSync(settingsPath, broken, "utf8");

      const persisted = createAppState({ persistTuiSettings: true });
      try {
        persisted.updateTuiSettings({ ansiColors: true });
        expect(fs.readFileSync(settingsPath, "utf8")).toBe(broken);
        expect(persisted.toasts().some((t) => t.level === "error")).toBe(true);
      } finally {
        persisted.dispose();
      }
    } finally {
      if (savedT3Home === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = savedT3Home;
      if (savedXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = savedXdgConfig;
      fs.rmSync(freshRoot, { recursive: true, force: true });
    }
  });
});
