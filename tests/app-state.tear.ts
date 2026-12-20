import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  createAppState,
  type ActiveThreadSelection,
  type AppState,
  type SurfaceKind,
} from "../src/state/appState.ts";

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-appstate-"));
process.env.XDG_CONFIG_HOME = path.join(isolatedRoot, "config");
process.env.XDG_STATE_HOME = path.join(isolatedRoot, "state");
process.env.T3_HOME = path.join(isolatedRoot, "t3home");

const ENV1 = EnvironmentId.make("env-1");
const ENV2 = EnvironmentId.make("env-2");
const PROJ1 = ProjectId.make("proj-1");
const T1 = ThreadId.make("thread-1");
const T2 = ThreadId.make("thread-2");
const T3 = ThreadId.make("thread-3");

type AppStateAct =
  | { op: "select-thread"; env: "env-1" | "env-2"; thread: "thread-1" | "thread-2" | "thread-3" }
  | { op: "start-draft"; env: "env-1" | "env-2" }
  | { op: "go-back" }
  | { op: "go-forward" }
  | { op: "step-recent"; delta: 1 | -1 }
  | { op: "record-closed"; kind: "diff" | "files" | "terminal" }
  | { op: "pop-closed" };

interface AppStateSnap {
  readonly activeThread: ActiveThreadSelection | null;
  readonly hasActiveDraft: boolean;
  readonly activeDraftMatchesHistory: boolean;
  readonly singleMainView: SurfaceKind;
  readonly history: ReadonlyArray<{
    readonly kind: "thread" | "draft" | "view";
    readonly environmentId?: EnvironmentId;
    readonly threadId?: ThreadId;
    readonly view?: SurfaceKind;
  }>;
  readonly historyIndex: number;
  readonly recentThreads: ReadonlyArray<ActiveThreadSelection>;
}

const appStateHost = host<AppState, AppStateAct, SurfaceKind | null, AppStateSnap>({
  open() {
    return createAppState();
  },
  act(app, a) {
    switch (a.op) {
      case "select-thread":
        app.selectThread(
          a.env === "env-1" ? ENV1 : ENV2,
          a.thread === "thread-1" ? T1 : a.thread === "thread-2" ? T2 : T3,
        );
        return null;
      case "start-draft":
        app.startNewDraft(a.env === "env-1" ? ENV1 : ENV2, PROJ1);
        return null;
      case "go-back":
        app.goBack();
        return null;
      case "go-forward":
        app.goForward();
        return null;
      case "step-recent":
        app.stepRecentThread(a.delta);
        return null;
      case "record-closed":
        app.recordClosedView(a.kind);
        return null;
      case "pop-closed":
        return app.popClosedView();
    }
  },
  observe(app) {
    const history = app.history();
    const historyIndex = app.historyIndex();
    const activeDraft = app.activeDraft();
    const cur = historyIndex >= 0 ? history[historyIndex] : undefined;
    return {
      activeThread: app.activeThread(),
      hasActiveDraft: activeDraft !== null,
      activeDraftMatchesHistory:
        cur?.kind === "draft" ? activeDraft !== null && activeDraft.draftId === cur.draftId : true,
      singleMainView: app.singleMainView(),
      history: history.map((h) => ({
        kind: h.kind,
        environmentId: h.environmentId,
        threadId: h.threadId,
        view: h.view,
      })),
      historyIndex,
      recentThreads: app.recentThreads(),
    };
  },
});

export default test<AppStateAct, undefined, { app: typeof appStateHost }>({
  id: "app-state-navigation",
  maxSteps: 14,
  hosts: { app: appStateHost },
  choices(): Choice<AppStateAct>[] {
    return [
      choice<AppStateAct>({ op: "select-thread", env: "env-1", thread: "thread-1" }, 2),
      choice<AppStateAct>({ op: "select-thread", env: "env-1", thread: "thread-2" }, 2),
      choice<AppStateAct>({ op: "select-thread", env: "env-2", thread: "thread-3" }),
      choice<AppStateAct>({ op: "start-draft", env: "env-1" }, 2),
      choice<AppStateAct>({ op: "go-back" }, 2),
      choice<AppStateAct>({ op: "go-forward" }, 2),
      choice<AppStateAct>({ op: "step-recent", delta: 1 }),
      choice<AppStateAct>({ op: "step-recent", delta: -1 }),
      choice<AppStateAct>({ op: "record-closed", kind: "diff" }),
      choice<AppStateAct>({ op: "pop-closed" }),
    ];
  },
  act(w, a) {
    w.hosts.app.send(a);
  },
  check(w) {
    const s = w.snapshots.app;
    assert(
      !(s.activeThread !== null && s.hasActiveDraft),
      "active-thread-xor-draft",
      "both activeThread and activeDraft are set",
    );

    if (s.history.length === 0) {
      assert(s.historyIndex === -1, "empty-history-index", `expected -1, got ${s.historyIndex}`);
    } else {
      assert(
        s.historyIndex >= 0 && s.historyIndex < s.history.length,
        "history-index-in-bounds",
        `historyIndex ${s.historyIndex} out of bounds for length ${s.history.length}`,
      );
      const cur = s.history[s.historyIndex]!;
      if (cur.kind === "thread") {
        assert(
          !s.hasActiveDraft &&
            s.activeThread?.environmentId === cur.environmentId &&
            s.activeThread?.threadId === cur.threadId,
          "history-thread-matches-active",
          `history[${s.historyIndex}] is thread ${cur.environmentId}:${cur.threadId}, but active is ${JSON.stringify(s.activeThread)} / hasActiveDraft=${s.hasActiveDraft}`,
        );
      } else if (cur.kind === "draft") {
        assert(
          s.activeThread === null && s.activeDraftMatchesHistory,
          "history-draft-matches-active",
          `history[${s.historyIndex}] is draft, but activeThread=${JSON.stringify(s.activeThread)} hasActiveDraft=${s.hasActiveDraft}`,
        );
      }
    }

    const seen = new Set<string>();
    for (const r of s.recentThreads) {
      const k = `${r.environmentId}:${r.threadId}`;
      assert(!seen.has(k), "recent-threads-unique", `duplicate recent thread ${k}`);
      seen.add(k);
    }
  },
});
