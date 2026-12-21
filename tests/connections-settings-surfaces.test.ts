import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { createVirtualTtyHarness, makeKeyEvent } from "./helpers/liveTuiHarness.ts";
import { createStubRuntime } from "./helpers/mockRuntime.ts";

const ROUNDED_CORNERS = ["╭", "╮", "╰", "╯"] as const;

function expectNoRoundedCorners(screen: string) {
  for (const ch of ROUNDED_CORNERS) {
    expect(screen).not.toContain(ch);
  }
}

describe("ConnectionsSurface design compliance (#91)", () => {
  test("renders TabStrip, QuietAction, and RailBlock with zero bracket pills and zero rounded borders across tabs", async () => {
    const envA = EnvironmentId.make("env-macbook");
    const envB = EnvironmentId.make("env-gpu-box");

    const peerLinksAtom = Atom.make(
      AsyncResult.success({
        links: [
          {
            environmentId: envB,
            label: "GPU Worker",
            urls: ["https://gpu-box.ts.net:3773"],
            access: "full-access" as const,
            status: "reachable" as const,
            expiresAt: DateTime.makeUnsafe("2027-06-01T00:00:00.000Z"),
            lastError: null,
          },
        ],
      }),
    );

    const accessAtom = Atom.make(
      AsyncResult.success({
        type: "snapshot" as const,
        payload: {
          clientSessions: [
            {
              sessionId: "sess-12345678",
              subject: "local-tui",
              method: "bearer-access-token" as const,
              current: true,
              connected: true,
              client: { label: "t3pane MacBook" },
            },
          ],
          pairingLinks: [],
        },
      }),
    );

    const runtime = createStubRuntime({
      environments: [
        { environmentId: envA, label: "MacBook Pro" },
        { environmentId: envB, label: "GPU Box" },
      ],
      peerLinks: {
        list: () => peerLinksAtom as any,
      },
      auth: {
        accessChanges: () => accessAtom as any,
      },
    });

    const h = await createVirtualTtyHarness({ runtime });
    try {
      const surface = await h.mountSurface({
        id: "connections",
        kind: "connections",
        cols: 100,
        rows: 26,
        title: "Connections",
      });

      // Tab 1: Environments
      await surface.waitFor(
        () =>
          surface.getScreen().includes("Connected Environments") &&
          surface.getScreen().includes("MacBook Pro") &&
          surface.getScreen().includes("GPU Box"),
        { description: "Connections Environments tab to render" },
      );

      const envScreen = surface.getScreen();
      expect(envScreen).toContain("1:Environments");
      expect(envScreen).toContain("2:Peer Links");
      expect(envScreen).toContain("3:Access & Pairing");
      expect(envScreen).toContain("a + Pair Remote Server");
      expect(envScreen).not.toContain("[1:Environments]");
      expect(envScreen).not.toContain("[2:Peer Links]");
      expect(envScreen).not.toContain("[3:Access & Pairing]");
      expect(envScreen).not.toContain("[a:+ Pair Remote Server]");
      expectNoRoundedCorners(envScreen);

      // Modified chord Ctrl+2 must NOT switch tabs (CODING_STANDARDS §1.2)
      surface.emitKey(makeKeyEvent({ name: "2", ctrl: true }));
      await new Promise((r) => setTimeout(r, 40));
      expect(surface.getScreen()).toContain("Connected Environments");

      // Tab 2: Peer Links
      surface.emitKey(makeKeyEvent({ name: "2", sequence: "2" }));
      await surface.waitFor(
        () =>
          surface.getScreen().includes("Linked Peer Environments") &&
          surface.getScreen().includes("GPU Worker"),
        { description: "Connections Peer Links tab to render" },
      );

      const peerScreen = surface.getScreen();
      expect(peerScreen).toContain("l + Link Peer");
      expect(peerScreen).not.toContain("[l:+ Link Peer]");
      expectNoRoundedCorners(peerScreen);

      // Tab 3: Access & Pairing
      surface.emitKey(makeKeyEvent({ name: "3", sequence: "3" }));
      await surface.waitFor(
        () =>
          surface.getScreen().includes("Authorized Clients & Pairing Links") &&
          surface.getScreen().includes("t3pane MacBook"),
        { description: "Connections Access tab to render" },
      );

      const accessScreen = surface.getScreen();
      expect(accessScreen).toContain("g Generate Pairing Code");
      expect(accessScreen).not.toContain("[g:Generate Pairing Code]");
      expectNoRoundedCorners(accessScreen);
    } finally {
      await h.cleanup();
    }
  });

  test("compacts header tabs cleanly on narrow pane width without bracket pills", async () => {
    const runtime = createStubRuntime();
    const h = await createVirtualTtyHarness({ runtime });
    try {
      const surface = await h.mountSurface({
        id: "connections-narrow",
        kind: "connections",
        cols: 58,
        rows: 22,
        title: "Connections",
      });

      await surface.waitFor(
        () =>
          surface.getScreen().includes("1:Envs") &&
          surface.getScreen().includes("2:Peers") &&
          surface.getScreen().includes("3:Access"),
        { description: "narrow Connections header tabs to render" },
      );

      const screen = surface.getScreen();
      expect(screen).not.toContain("[1:");
      expectNoRoundedCorners(screen);
    } finally {
      await h.cleanup();
    }
  });
});

describe("SettingsSurface design compliance (#91)", () => {
  test("left navigation displays all section labels completely at standard width and truncates with ellipsis when narrow", async () => {
    const runtime = createStubRuntime();
    const h = await createVirtualTtyHarness({ runtime });
    try {
      const wide = await h.mountSurface({
        id: "settings-wide",
        kind: "settings",
        cols: 100,
        rows: 28,
        title: "Settings",
      });

      await wide.waitFor(
        () =>
          wide.getScreen().includes("Appearance & Themes") &&
          wide.getScreen().includes("Connections & Access"),
        { description: "Settings left nav full labels to render" },
      );

      const wideScreen = wide.getScreen();
      expect(wideScreen).toContain("Appearance & Themes");
      expect(wideScreen).toContain("Connections & Access");
      expect(wideScreen).toContain("Projects & Scripts");
      expect(wideScreen).toContain("Providers & Models");
      expect(wideScreen).toContain("Archived Threads");

      const narrow = await h.mountSurface({
        id: "settings-narrow",
        kind: "settings",
        cols: 56,
        rows: 24,
        title: "Settings",
      });

      await narrow.waitFor(
        () => narrow.getScreen().includes("General") && narrow.getScreen().includes("…"),
        { description: "narrow Settings left nav to truncate with ellipsis" },
      );
      expect(narrow.getScreen()).not.toContain("Connections & Acce ");
    } finally {
      await h.cleanup();
    }
  });

  test("Diagnostics renders All T3 Processes with a borderless RailBlock and zero rounded borders", async () => {
    const telemetryAtom = Atom.make(
      AsyncResult.success({
        groups: {
          allT3: {
            processCount: 3,
            currentCpuPercent: 4.2,
            currentRssBytes: 128 * 1024 * 1024,
            peakRssBytes: 256 * 1024 * 1024,
          },
          backend: {
            processCount: 1,
            currentCpuPercent: 1.5,
            currentRssBytes: 64 * 1024 * 1024,
            peakRssBytes: 96 * 1024 * 1024,
          },
        },
      }),
    );

    const runtime = createStubRuntime({
      environments: [{ environmentId: EnvironmentId.make("env-local"), label: "Local" }],
      server: {
        resourceTelemetry: () => telemetryAtom as any,
      },
    });
    const h = await createVirtualTtyHarness({ runtime });
    try {
      h.appState.setSettingsSection("diagnostics");
      const surface = await h.mountSurface({
        id: "settings-diag",
        kind: "settings",
        cols: 100,
        rows: 26,
        title: "Settings",
      });

      await surface.waitFor(
        () =>
          surface.getScreen().includes("All T3 Processes") &&
          surface.getScreen().includes("128.0 MB"),
        {
          description: () =>
            `Diagnostics telemetry to render (top lines:\n${surface.getScreen().split("\n").slice(0, 12).join("\n")}\n)`,
        },
      );

      const screen = surface.getScreen();
      expect(screen).toContain("All T3 Processes");
      expect(screen).toContain("Processes: 3");
      expectNoRoundedCorners(screen);
    } finally {
      await h.cleanup();
    }
  });

  test("Appearance & Themes aligns color swatches vertically and displays ANSI-16 active note", async () => {
    const runtime = createStubRuntime();
    const h = await createVirtualTtyHarness({ runtime });
    try {
      h.appState.setSettingsSection("appearance");
      h.appState.updateTuiSettings({ ansiColors: true });

      const surface = await h.mountSurface({
        id: "settings-appearance",
        kind: "settings",
        cols: 108,
        rows: 34,
        title: "Settings",
      });

      await surface.waitFor(
        () =>
          surface.getScreen().includes("ANSI-16 Terminal Palette is active") &&
          surface.getScreen().includes("██ ██ ██"),
        { description: "Appearance & Themes with ANSI-16 note and swatches to render" },
      );

      const screen = surface.getScreen();
      expect(screen).toContain("ANSI-16 Terminal Palette is active");
      expectNoRoundedCorners(screen);

      // Every visible theme row containing swatches must place `██ ██ ██` at the exact same column
      const swatchColumns = screen
        .split("\n")
        .map((line) => line.indexOf("██ ██ ██"))
        .filter((idx) => idx >= 0);

      expect(swatchColumns.length).toBeGreaterThanOrEqual(3);
      const firstCol = swatchColumns[0]!;
      for (const col of swatchColumns) {
        expect(col).toBe(firstCol);
      }

      // Turning ANSI-16 off hides the override note reactively
      h.appState.updateTuiSettings({ ansiColors: false });
      await surface.waitFor(
        () => !surface.getScreen().includes("ANSI-16 Terminal Palette is active"),
        { description: "ANSI-16 override note to disappear when toggled off" },
      );
    } finally {
      await h.cleanup();
    }
  });

  test("Keybindings renders full/middle-truncated path, readable command labels, and bracket-free key sequences", async () => {
    const runtime = createStubRuntime();
    const h = await createVirtualTtyHarness({ runtime });
    try {
      h.appState.setSettingsSection("keybindings");

      const surface = await h.mountSurface({
        id: "settings-kb",
        kind: "settings",
        cols: 108,
        rows: 36,
        title: "Settings",
      });

      await surface.waitFor(
        () =>
          surface.getScreen().includes("tui-keybindings.json") &&
          surface.getScreen().includes("Leader Key (<leader>)"),
        { description: "Keybindings section to render" },
      );

      const screen = surface.getScreen();
      expect(screen).toContain("tui-keybindings.json");
      expect(screen).not.toContain("tui-keybindings.jso ");
      expect(screen).not.toContain("[<leader>");
      expect(screen).not.toContain("[space]");
      expect(screen).not.toContain("[unbound]");
      expectNoRoundedCorners(screen);

      // Filter to "Search Project" to verify full command label without mid-word clipping
      surface.emitKey(makeKeyEvent({ name: "tab", sequence: "\t" }));
      surface.emitKey(makeKeyEvent({ name: "f", sequence: "f" }));
      for (const ch of "Search Project") {
        surface.emitKey(makeKeyEvent({ name: ch, sequence: ch }));
      }
      surface.emitKey(makeKeyEvent({ name: "return", sequence: "\r" }));

      await surface.waitFor(
        () => surface.getScreen().includes("Search Project Contents"),
        { description: "full Search Project Contents label to render without clipping" },
      );

      const filteredScreen = surface.getScreen();
      expect(filteredScreen).toContain("Search Project Contents");
      expect(filteredScreen).not.toContain("Search Project Cont ");
      expect(filteredScreen).not.toContain("[<leader>");
    } finally {
      await h.cleanup();
    }
  });
});
