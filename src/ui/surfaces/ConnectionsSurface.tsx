import { useKeyboard } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createMemo, createSignal } from "solid-js";
import { useAtom, useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  deriveEnvironmentConnectionStatus,
  derivePeerLinkPresentation,
} from "../../state/secondarySurfaces.ts";
import { toneColor, truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import {
  KeyHintsBar,
  QuietAction,
  RailBlock,
  SurfaceHeader,
  TabStrip,
  TextInput,
  ToastStack,
} from "../components/Primitives.tsx";
import {
  computeConnectionsHeaderLayout,
  truncateToDisplayWidth,
} from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";

type ConnectionsTab = "environments" | "peers" | "access";

function EnvironmentRow(props: {
  readonly envId: import("@t3tools/contracts").EnvironmentId;
  readonly label: string;
  readonly enabled: boolean;
  readonly unsupportedReason?: string | undefined;
  readonly pinned: boolean;
  readonly isPrimary: boolean;
  readonly active: boolean;
  readonly onSelect: () => void;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const connStateRes = useAtom(ui.runtime.registry, ui.runtime.atoms.catalog.stateAtom(props.envId));
  const status = createMemo(() => {
    const res = connStateRes();
    return deriveEnvironmentConnectionStatus(
      AsyncResult.isSuccess(res) ? res.value : null,
      props.enabled,
      props.unsupportedReason,
    );
  });

  return (
    <RailBlock
      railColor={props.active ? c().accent : c().border}
      bg={props.active ? c().sidebarRowActive : c().surfaceRaised}
      onMouseDown={props.onSelect}
    >
      <box flexDirection="row" justifyContent="space-between" gap={1} width="100%">
        <box flexDirection="column" flexShrink={1} overflow="hidden">
          <text fg={c().text} wrapMode="none">
            <strong>
              {`${props.isPrimary ? `${ui.icons().pinned} ` : ""}${ui.icons().server} ${props.label || props.envId}`}
            </strong>
          </text>
          <text fg={c().textMuted} wrapMode="none">
            {props.envId}
          </text>
        </box>
        <box flexDirection="row" gap={2} flexShrink={0}>
          <text fg={toneColor(ui.theme(), status().tone)} wrapMode="none">
            {`${ui.icons()[status().icon]} ${status().label}`}
          </text>
          <text
            fg={props.enabled ? ui.theme().semantic.success : c().textMuted}
            wrapMode="none"
          >
            {`${props.enabled ? ui.icons().done : ui.icons().idle} ${props.enabled ? "enabled" : "disabled"}`}
          </text>
        </box>
      </box>
    </RailBlock>
  );
}

export function ConnectionsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const headerLayout = createMemo(() => computeConnectionsHeaderLayout(paneWidth()));

  const [tab, setTab] = createSignal<ConnectionsTab>("environments");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [pairFormMode, setPairFormMode] = createSignal<"none" | "remote" | "peer">("none");
  const [pairField, setPairField] = createSignal<"url" | "code">("url");
  const [pairUrl, setPairUrl] = createSignal("");
  const [pairCode, setPairCode] = createSignal("");
  const [generatedPairing, setGeneratedPairing] = createSignal<string | null>(null);

  useSurfaceKeyContext("connections", () => ({
    active: isFocused(),
    editableFocus: isFocused() && pairFormMode() !== "none",
  }));

  const envId = () => ui.primaryEnvId();
  const catalog = useAtom(ui.runtime.registry, ui.runtime.atoms.catalog.catalogValueAtom);

  const envEntries = createMemo(() =>
    [...catalog().entries.entries()].map(([id, entry]) => ({ id, entry })),
  );

  const peerLinksRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.peerLinks.list({ environmentId: e, input: {} });
    },
    AsyncResult.initial(),
  );

  const peers = createMemo(() => {
    const r = peerLinksRes();
    return r._tag === "Success" ? r.value.links : [];
  });

  const accessRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.auth.accessChanges({ environmentId: e, input: null });
    },
    AsyncResult.initial(),
  );

  const accessSnapshot = createMemo(() => {
    const r = accessRes();
    if (r._tag !== "Success") return null;
    return r.value.type === "snapshot" ? r.value.payload : null;
  });

  const submitPairForm = async () => {
    const url = pairUrl().trim();
    const code = pairCode().trim();
    const mode = pairFormMode();
    if (!url || !code) {
      ui.appState.pushToast("Enter both URL and pairing code", "warning");
      return;
    }
    setPairFormMode("none");
    setPairUrl("");
    setPairCode("");

    try {
      if (mode === "remote") {
        const res = await runAtomCommand(
          ui.runtime.registry,
          ui.runtime.atoms.pairRemoteEnvironment,
          { host: url, pairingCode: code },
        );
        if (res._tag === "Success") {
          ui.appState.setActiveEnvironmentId(res.value);
          ui.appState.pushToast(`Paired remote environment ${res.value}`, "success");
        } else {
          ui.appState.pushToast("Remote pairing failed", "error");
        }
      } else if (mode === "peer") {
        const e = envId();
        if (!e) return;
        const res = await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.peerLinks.link, {
          environmentId: e,
          input: { url, pairingCode: code, access: "full-access" },
        });
        if (res._tag === "Success") {
          ui.appState.pushToast("Linked peer environment", "success");
        } else {
          ui.appState.pushToast("Peer linking failed", "error");
        }
      }
    } catch (err) {
      ui.appState.pushToast(
        `Pairing failed: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  const generatePairingCode = async () => {
    const e = envId();
    if (!e) return;
    try {
      const res = await runAtomCommand(
        ui.runtime.registry,
        ui.runtime.atoms.auth.createPairingCredential,
        {
          environmentId: e,
          input: { label: "t3pane-paired-client" },
        },
      );
      if (res._tag === "Success") {
        setGeneratedPairing(res.value.credential);
        ui.copyToClipboard(res.value.credential, "pairing credential");
      } else {
        ui.appState.pushToast("Could not mint pairing credential", "error");
      }
    } catch (err) {
      ui.appState.pushToast(
        `Could not mint pairing credential: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (pairFormMode() !== "none") {
      if (key.name === "escape") {
        key.preventDefault();
        setPairFormMode("none");
      } else if (key.name === "tab") {
        key.preventDefault();
        setPairField((f) => (f === "url" ? "code" : "url"));
      } else if (key.name === "return" && pairField() === "code") {
        key.preventDefault();
        void submitPairForm();
      }
      return;
    }

    const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
    if (!noModifiers) return;

    if (key.name === "1") {
      key.preventDefault();
      setTab("environments");
      setSelectedIdx(0);
    } else if (key.name === "2") {
      key.preventDefault();
      setTab("peers");
      setSelectedIdx(0);
    } else if (key.name === "3") {
      key.preventDefault();
      setTab("access");
      setSelectedIdx(0);
    } else if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      const len =
        tab() === "environments"
          ? envEntries().length
          : tab() === "peers"
            ? peers().length
            : (accessSnapshot()?.clientSessions.length ?? 0);
      if (len > 0) setSelectedIdx((i) => Math.min(len - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "a") {
      key.preventDefault();
      setPairField("url");
      setPairFormMode("remote");
    } else if (key.name === "l") {
      key.preventDefault();
      setPairField("url");
      setPairFormMode("peer");
    } else if (key.name === "g") {
      key.preventDefault();
      void generatePairingCode();
    } else if (key.name === "return" && tab() === "environments") {
      key.preventDefault();
      const row = envEntries()[selectedIdx()];
      if (row) {
        ui.appState.setActiveEnvironmentId(row.id);
        ui.appState.pushToast(`Switched active environment to ${row.entry.target.label || row.id}`, "success");
      }
    } else if (key.name === "r" && tab() === "environments") {
      key.preventDefault();
      const row = envEntries()[selectedIdx()];
      if (row) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.catalog.retryNow, row.id);
        ui.appState.pushToast(`Retrying connection to ${row.entry.target.label || row.id}…`, "info");
      }
    } else if (key.name === "e" && tab() === "environments") {
      key.preventDefault();
      const row = envEntries()[selectedIdx()];
      if (row) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.catalog.setEnabled, {
          environmentId: row.id,
          enabled: !row.entry.enabled,
        });
      }
    } else if (key.name === "u" && tab() === "peers") {
      key.preventDefault();
      const peer = peers()[selectedIdx()];
      const e = envId();
      if (peer && e) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.peerLinks.unlink, {
          environmentId: e,
          input: { environmentId: peer.environmentId },
        });
        ui.appState.pushToast(`Unlinked peer ${peer.label}`, "info");
      }
    } else if (key.name === "x" && tab() === "access") {
      key.preventDefault();
      const sess = accessSnapshot()?.clientSessions[selectedIdx()];
      const e = envId();
      if (sess && e && !sess.current) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.auth.revokeClient, {
          environmentId: e,
          input: { sessionId: sess.sessionId },
        });
        ui.appState.pushToast(`Revoked client session ${sess.sessionId.slice(0, 8)}`, "info");
      }
    }
  });

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={headerLayout().title}
        subtitle={
          headerLayout().showSubtitle
            ? `${envEntries().length} env(s) · ${peers().length} peer(s)`
            : undefined
        }
        active={isFocused()}
        right={
          <TabStrip<ConnectionsTab>
            items={[
              {
                id: "environments",
                label: headerLayout().shortTabLabels ? "Envs" : "Environments",
                keyHint: "1",
              },
              {
                id: "peers",
                label: headerLayout().shortTabLabels ? "Peers" : "Peer Links",
                keyHint: "2",
              },
              {
                id: "access",
                label: headerLayout().shortTabLabels ? "Access" : "Access & Pairing",
                keyHint: "3",
              },
            ]}
            active={tab()}
            compact={headerLayout().compactTabs}
            onSelect={(next) => {
              setTab(next);
              setSelectedIdx(0);
            }}
          />
        }
      />

      {/* Inline Pair / Link Form */}
      <Show when={pairFormMode() !== "none"}>
        <box
          flexDirection="column"
          padding={1}
          gap={1}
          backgroundColor={c().surfaceOverlay}
          border={["bottom"]}
          borderColor={c().accent}
        >
          <text fg={c().accent}>
            <strong>
              {pairFormMode() === "remote" ? "Pair Remote T3 Server" : "Link Peer Environment"}
            </strong>
            {" (Tab switches field · Enter on Code submits · Esc cancels)"}
          </text>
          <box flexDirection="row" gap={1}>
            <text fg={pairField() === "url" ? c().accent : c().textMuted}>URL: </text>
            <TextInput
              focused={pairField() === "url"}
              value={pairUrl()}
              onInput={(v) => setPairUrl(v)}
              placeholder="https://my-host.ts.net:3773"
              width="100%"
              backgroundColor={c().surface}
            />
          </box>
          <box flexDirection="row" gap={1}>
            <text fg={pairField() === "code" ? c().accent : c().textMuted}>Code:</text>
            <TextInput
              focused={pairField() === "code"}
              value={pairCode()}
              onInput={(v) => setPairCode(v)}
              placeholder="Paste pairing token from `t3 pair`"
              width="100%"
              backgroundColor={c().surface}
            />
          </box>
        </box>
      </Show>

      <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
        <box flexDirection="column" padding={1} gap={1}>
          {/* ENVIRONMENTS TAB */}
          <Show when={tab() === "environments"}>
            <box
              flexDirection={headerLayout().stackSubheaderActions ? "column" : "row"}
              justifyContent="space-between"
              gap={headerLayout().stackSubheaderActions ? 0 : 1}
            >
              <text fg={c().text} wrapMode="none">
                <strong>
                  {truncateToDisplayWidth("Connected Environments", Math.max(16, paneWidth() - 4))}
                </strong>
              </text>
              <QuietAction
                keyHint="a"
                label="+ Pair Remote Server"
                color={c().accent}
                onPress={() => {
                  setPairField("url");
                  setPairFormMode("remote");
                }}
              />
            </box>
            <For each={envEntries()}>
              {(row, idx) => (
                <EnvironmentRow
                  envId={row.id}
                  label={row.entry.target.label}
                  enabled={row.entry.enabled}
                  unsupportedReason={row.entry.unsupportedReason}
                  pinned={row.entry.pinned === true}
                  isPrimary={envId() === row.id}
                  active={selectedIdx() === idx()}
                  onSelect={() => {
                    setSelectedIdx(idx());
                    ui.appState.setActiveEnvironmentId(row.id);
                  }}
                />
              )}
            </For>
          </Show>

          {/* PEER LINKS TAB */}
          <Show when={tab() === "peers"}>
            <box
              flexDirection={headerLayout().stackSubheaderActions ? "column" : "row"}
              justifyContent="space-between"
              gap={headerLayout().stackSubheaderActions ? 0 : 1}
            >
              <text fg={c().text} wrapMode="none">
                <strong>
                  {truncateToDisplayWidth("Linked Peer Environments", Math.max(16, paneWidth() - 4))}
                </strong>
              </text>
              <QuietAction
                keyHint="l"
                label="+ Link Peer"
                color={c().accent}
                onPress={() => {
                  setPairField("url");
                  setPairFormMode("peer");
                }}
              />
            </box>
            <Show
              when={peers().length > 0}
              fallback={
                <text fg={c().textMuted}>
                  No peer environments linked yet. Press `l` to link another T3 Code machine.
                </text>
              }
            >
              <For each={peers()}>
                {(peer, idx) => {
                  const pres = () => derivePeerLinkPresentation(peer);
                  return (
                    <RailBlock
                      railColor={selectedIdx() === idx() ? c().accent : c().border}
                      bg={selectedIdx() === idx() ? c().sidebarRowActive : c().surfaceRaised}
                      onMouseDown={() => setSelectedIdx(idx())}
                    >
                      <box flexDirection="row" justifyContent="space-between" gap={1} width="100%">
                        <text fg={c().text} wrapMode="none" flexShrink={1}>
                          <strong>{`${ui.icons().link} ${peer.label}`}</strong>
                        </text>
                        <text
                          fg={toneColor(ui.theme(), pres().tone)}
                          wrapMode="none"
                          flexShrink={0}
                        >
                          {`${ui.icons()[pres().icon]} ${pres().label} · ${peer.access}`}
                        </text>
                      </box>
                      <text fg={c().textMuted}>{peer.urls.join(", ")}</text>
                      <Show when={pres().detail}>
                        {(detail) => (
                          <text fg={c().error}>
                            {`${ui.icons().error} ${detail()}`}
                          </text>
                        )}
                      </Show>
                    </RailBlock>
                  );
                }}
              </For>
            </Show>
          </Show>

          {/* ACCESS & PAIRING TAB */}
          <Show when={tab() === "access"}>
            <box
              flexDirection={headerLayout().stackSubheaderActions ? "column" : "row"}
              justifyContent="space-between"
              gap={headerLayout().stackSubheaderActions ? 0 : 1}
            >
              <text fg={c().text} wrapMode="none">
                <strong>
                  {truncateToDisplayWidth(
                    "Authorized Clients & Pairing Links",
                    Math.max(16, paneWidth() - 4),
                  )}
                </strong>
              </text>
              <QuietAction
                keyHint="g"
                label="Generate Pairing Code"
                color={c().accent}
                onPress={() => void generatePairingCode()}
              />
            </box>
            <Show when={generatedPairing()}>
              {(cred) => (
                <RailBlock
                  railColor={ui.theme().semantic.success}
                  bg={c().surfaceRaised}
                >
                  <text fg={ui.theme().semantic.success}>
                    <strong>{`${ui.icons().done} One-Time Pairing Code (copied to clipboard):`}</strong>
                  </text>
                  <text fg={c().text}>{cred()}</text>
                </RailBlock>
              )}
            </Show>

            <text fg={c().textMuted}>
              <strong>{`Client Sessions (${accessSnapshot()?.clientSessions.length ?? 0})`}</strong>
            </text>
            <For each={accessSnapshot()?.clientSessions ?? []}>
              {(sess, idx) => (
                <RailBlock
                  railColor={selectedIdx() === idx() ? c().accent : c().border}
                  bg={selectedIdx() === idx() ? c().sidebarRowActive : c().surfaceRaised}
                  onMouseDown={() => setSelectedIdx(idx())}
                >
                  <box flexDirection="row" justifyContent="space-between" gap={1} width="100%">
                    <text fg={c().text} wrapMode="none" flexShrink={1}>
                      {`${sess.client.label ?? sess.subject} (${sess.method})${sess.current ? " · this session" : ""}`}
                    </text>
                    <text
                      fg={sess.connected ? ui.theme().semantic.success : c().textMuted}
                      wrapMode="none"
                      flexShrink={0}
                    >
                      {sess.connected ? `${ui.icons().unread} online` : `${ui.icons().idle} idle`}
                    </text>
                  </box>
                </RailBlock>
              )}
            </For>

            <Show when={(accessSnapshot()?.pairingLinks.length ?? 0) > 0}>
              <text fg={c().textMuted}>
                <strong>{`Active Pairing Links (${accessSnapshot()!.pairingLinks.length})`}</strong>
              </text>
              <For each={accessSnapshot()!.pairingLinks}>
                {(link) => (
                  <text fg={c().textMuted}>
                    {`• ${truncateText(link.label ?? link.subject, 32)} (${link.id.slice(0, 8)})`}
                  </text>
                )}
              </For>
            </Show>
          </Show>
        </box>
      </scrollbox>

      <KeyHintsBar
        hints={[
          { key: "1/2/3", label: "Tab" },
          { key: "a", label: "Pair Server" },
          { key: "l", label: "Link Peer" },
          { key: "g", label: "Mint Code" },
          { key: "r/e/x", label: "Retry / Toggle / Revoke" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
