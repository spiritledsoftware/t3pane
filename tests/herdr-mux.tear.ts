import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { HerdrMuxProvider } from "../src/mux/providers/herdr.ts";
import type { SplitDirection } from "../src/mux/types.ts";

type HerdrAct =
  | { op: "open-split"; direction: SplitDirection; focus: boolean }
  | { op: "close-last" }
  | { op: "fail-next-move" }
  | { op: "set-layout-only-snapshot"; layoutOnly: boolean }
  | { op: "list-panes" };

interface ListedPane {
  readonly id: string;
  readonly focused: boolean | undefined;
}

interface HerdrReply {
  readonly op: HerdrAct["op"];
  readonly ok: boolean;
  readonly listedPanes?: ReadonlyArray<ListedPane>;
  readonly expectedPanes?: ReadonlyArray<ListedPane>;
}

interface HerdrApp {
  readonly tmpDir: string;
  readonly server: net.Server;
  readonly mux: HerdrMuxProvider;
  readonly livePanes: Set<string>;
  readonly returnedPanes: string[];
  focusedPaneId: string;
  layoutOnlySnapshot: boolean;
  failNextMove: boolean;
  nextSeq: number;
}

interface HerdrSnap {
  readonly serverPaneIds: ReadonlyArray<string>;
  readonly trackedPaneIds: ReadonlyArray<string>;
  readonly layoutOnlySnapshot: boolean;
}

const herdrHost = host<HerdrApp, HerdrAct, HerdrReply, HerdrSnap>({
  async open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-herdr-"));
    const sockPath = path.join(tmpDir, "herdr.sock");
    const app: HerdrApp = {
      tmpDir,
      server: null as unknown as net.Server,
      mux: new HerdrMuxProvider(sockPath, "pane-origin"),
      livePanes: new Set(["pane-origin"]),
      returnedPanes: [],
      focusedPaneId: "pane-origin",
      layoutOnlySnapshot: false,
      failNextMove: false,
      nextSeq: 1,
    };

    const server = net.createServer((sock) => {
      let buf = "";
      sock.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl === -1) return;
        const req = JSON.parse(buf.slice(0, nl)) as {
          id: string;
          method: string;
          params?: Record<string, unknown>;
        };
        const reply = (body: Record<string, unknown>) => {
          sock.end(`${JSON.stringify({ id: req.id, ...body })}\n`);
        };
        switch (req.method) {
          case "session.snapshot": {
            const ids = [...app.livePanes];
            const tabs = app.layoutOnlySnapshot
              ? [{ tab_id: "tab-1", workspace_id: "ws-1" }]
              : [{ tab_id: "tab-1", workspace_id: "ws-1", pane_ids: ids }];
            const layouts = [
              {
                tab_id: "tab-1",
                zoomed: false,
                panes: ids.map((pane_id) => ({ pane_id })),
              },
            ];
            reply({
              result: {
                snapshot: {
                  focused_pane_id: app.focusedPaneId,
                  tabs,
                  layouts,
                },
              },
            });
            break;
          }
          case "layout.apply": {
            const paneId = `pane-${app.nextSeq++}`;
            app.livePanes.add(paneId);
            reply({ result: { layout: { root: { pane_id: paneId } } } });
            break;
          }
          case "pane.move": {
            if (app.failNextMove) {
              app.failNextMove = false;
              reply({ error: { code: "move_failed", message: "simulated move failure" } });
              break;
            }
            const paneId = String(req.params?.pane_id ?? "");
            if (req.params?.focus && app.livePanes.has(paneId)) {
              app.focusedPaneId = paneId;
            }
            reply({ result: {} });
            break;
          }
          case "pane.swap":
            reply({ result: {} });
            break;
          case "pane.focus": {
            const paneId = String(req.params?.pane_id ?? "");
            if (app.livePanes.has(paneId)) app.focusedPaneId = paneId;
            reply({ result: {} });
            break;
          }
          case "pane.close": {
            const paneId = String(req.params?.pane_id ?? "");
            if (!app.livePanes.has(paneId)) {
              reply({ error: { code: "pane_not_found", message: "not found" } });
            } else {
              app.livePanes.delete(paneId);
              if (app.focusedPaneId === paneId) {
                app.focusedPaneId = "pane-origin";
              }
              reply({ result: {} });
            }
            break;
          }
          default:
            reply({ error: { code: "unknown_method", message: req.method } });
            break;
        }
      });
    });

    (app as { server: net.Server }).server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(sockPath, () => resolve());
    });
    return app;
  },
  async act(app, a): Promise<HerdrReply> {
    switch (a.op) {
      case "open-split":
        try {
          const id = await app.mux.openSplit(["/bin/true"], {
            direction: a.direction,
            focus: a.focus,
            ratio: 0.4,
          });
          app.returnedPanes.push(id);
          return { op: a.op, ok: true };
        } catch {
          return { op: a.op, ok: false };
        }
      case "close-last": {
        const id = app.returnedPanes.pop();
        if (!id) return { op: a.op, ok: true };
        await app.mux.closePane(id);
        return { op: a.op, ok: true };
      }
      case "fail-next-move":
        app.failNextMove = true;
        return { op: a.op, ok: true };
      case "set-layout-only-snapshot":
        app.layoutOnlySnapshot = a.layoutOnly;
        return { op: a.op, ok: true };
      case "list-panes": {
        const listed = await app.mux.listPanes();
        const sortById = (a: ListedPane, b: ListedPane) => a.id.localeCompare(b.id);
        return {
          op: a.op,
          ok: true,
          listedPanes: listed.map((p) => ({ id: p.id, focused: p.focused })).sort(sortById),
          expectedPanes: [...app.livePanes]
            .map((id) => ({ id, focused: id === app.focusedPaneId }))
            .sort(sortById),
        };
      }
    }
  },
  observe(app) {
    return {
      serverPaneIds: [...app.livePanes].sort(),
      trackedPaneIds: ["pane-origin", ...app.returnedPanes].sort(),
      layoutOnlySnapshot: app.layoutOnlySnapshot,
    };
  },
  async close(app) {
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

export default test<HerdrAct, undefined, { h: typeof herdrHost }>({
  id: "herdr-mux-provider",
  maxSteps: 10,
  hosts: { h: herdrHost },
  choices(): Choice<HerdrAct>[] {
    return [
      choice<HerdrAct>({ op: "open-split", direction: "right", focus: true }),
      choice<HerdrAct>({ op: "open-split", direction: "left", focus: false }),
      choice<HerdrAct>({ op: "close-last" }),
      choice<HerdrAct>({ op: "fail-next-move" }),
      choice<HerdrAct>({ op: "set-layout-only-snapshot", layoutOnly: true }),
      choice<HerdrAct>({ op: "set-layout-only-snapshot", layoutOnly: false }),
      choice<HerdrAct>({ op: "list-panes" }, 2),
    ];
  },
  act(w, a) {
    w.hosts.h.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as HerdrReply;
    if (r.op === "list-panes") {
      expect(r.listedPanes, "list-panes-matches-server").toEqual(r.expectedPanes);
    }
  },
  check(w) {
    const s = w.snapshots.h;
    expect(s.serverPaneIds, "no-leaked-temp-panes").toEqual(s.trackedPaneIds);
    assert(s.serverPaneIds.includes("pane-origin"), "origin-pane-alive", "origin pane vanished");
  },
});
