import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TokenStore } from "@t3tools/client-runtime/authorization";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  CredentialStore,
  ProfileStore,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import { EnvironmentQueryStore } from "@t3tools/client-runtime/state/query-persistence";
import { EnvironmentId } from "@t3tools/contracts";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { createTuiStorage } from "../src/runtime/storage.ts";

const ENV_A = EnvironmentId.make("env_1");
const ENV_B = EnvironmentId.make("envX1");
const ENV_C = EnvironmentId.make("env%1");

type EnvKey = "env_1" | "envX1" | "env%1";
const ALL_ENVS: ReadonlyArray<EnvKey> = ["env_1", "envX1", "env%1"];

function toEnvId(k: EnvKey): EnvironmentId {
  switch (k) {
    case "env_1":
      return ENV_A;
    case "envX1":
      return ENV_B;
    case "env%1":
      return ENV_C;
  }
}

function toConnId(k: EnvKey): string {
  switch (k) {
    case "env_1":
      return "conn-a";
    case "envX1":
      return "conn-b";
    case "env%1":
      return "conn-c";
  }
}

interface StorageStateView {
  readonly targetEnvIds: ReadonlyArray<string>;
  readonly profiles: Record<string, string | null>;
  readonly tokens: Record<string, string | null>;
  readonly dpopTokens: Record<EnvKey, string | null>;
  readonly queries: Record<EnvKey, string | null>;
}

async function readView(storage: ReturnType<typeof createTuiStorage>): Promise<StorageStateView> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const targetStore = yield* Persistence.ConnectionTargetStore;
      const profileStore = yield* ProfileStore.ConnectionProfileStore;
      const credStore = yield* CredentialStore.ConnectionCredentialStore;
      const tokenStore = yield* TokenStore.RemoteDpopAccessTokenStore;
      const qStore = yield* EnvironmentQueryStore;

      const targets = yield* targetStore.list;
      const profA = yield* profileStore.get("conn-a");
      const profB = yield* profileStore.get("conn-b");
      const profC = yield* profileStore.get("conn-c");
      const credA = yield* credStore.get("conn-a");
      const credB = yield* credStore.get("conn-b");
      const credC = yield* credStore.get("conn-c");
      const dpopA = yield* tokenStore.get(ENV_A);
      const dpopB = yield* tokenStore.get(ENV_B);
      const dpopC = yield* tokenStore.get(ENV_C);
      const qA = qStore ? yield* qStore.load(ENV_A, "usage:7d") : Option.none<string>();
      const qB = qStore ? yield* qStore.load(ENV_B, "usage:7d") : Option.none<string>();
      const qC = qStore ? yield* qStore.load(ENV_C, "usage:7d") : Option.none<string>();

      return {
        targetEnvIds: Array.from(new Set(targets.map((t) => String(t.environmentId)))).sort(),
        profiles: {
          "conn-a": Option.isSome(profA) ? profA.value.label : null,
          "conn-b": Option.isSome(profB) ? profB.value.label : null,
          "conn-c": Option.isSome(profC) ? profC.value.label : null,
        },
        tokens: {
          "conn-a": Option.isSome(credA) && "token" in credA.value ? credA.value.token : null,
          "conn-b": Option.isSome(credB) && "token" in credB.value ? credB.value.token : null,
          "conn-c": Option.isSome(credC) && "token" in credC.value ? credC.value.token : null,
        },
        dpopTokens: {
          env_1: Option.isSome(dpopA) ? dpopA.value.accessToken : null,
          envX1: Option.isSome(dpopB) ? dpopB.value.accessToken : null,
          "env%1": Option.isSome(dpopC) ? dpopC.value.accessToken : null,
        },
        queries: {
          env_1: Option.getOrNull(qA),
          envX1: Option.getOrNull(qB),
          "env%1": Option.getOrNull(qC),
        },
      };
    }).pipe(Effect.provide(storage.layer)),
  );
}

type StorageAct =
  | { op: "register"; env: EnvKey }
  | { op: "remove"; env: EnvKey }
  | { op: "update-credential"; env: EnvKey; token: string }
  | { op: "remove-credential"; env: EnvKey }
  | { op: "update-profile"; env: EnvKey; label: string }
  | { op: "remove-profile"; env: EnvKey }
  | { op: "put-dpop-token"; env: EnvKey; accessToken: string }
  | { op: "remove-dpop-token"; env: EnvKey }
  | { op: "save-query"; env: EnvKey; value: string }
  | { op: "clear-cache"; env: EnvKey }
  | { op: "restart" };

type StorageReply =
  | { readonly op: "restart"; readonly before: StorageStateView; readonly after: StorageStateView }
  | {
      readonly op: "remove";
      readonly env: EnvKey;
      readonly connId: string;
      readonly wasRegistered: boolean;
      readonly after: StorageStateView;
    }
  | {
      readonly op: "clear-cache";
      readonly clearedEnv: EnvKey;
      readonly clearedAfter: string | null;
      readonly othersBefore: Record<string, string | null>;
      readonly othersAfter: Record<string, string | null>;
    }
  | { readonly op: "ok" };

interface StorageApp {
  readonly tmpDir: string;
  readonly dbPath: string;
  storage: ReturnType<typeof createTuiStorage>;
}

const storageHost = host<StorageApp, StorageAct, StorageReply, StorageStateView>({
  open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-storage-"));
    const dbPath = path.join(tmpDir, "cache.sqlite");
    return {
      tmpDir,
      dbPath,
      storage: createTuiStorage(dbPath),
    };
  },
  async act(app, a): Promise<StorageReply> {
    switch (a.op) {
      case "register": {
        const envId = toEnvId(a.env);
        const connId = toConnId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const reg = yield* Persistence.ConnectionRegistrationStore;
            const bearerTarget = new BearerConnectionTarget({
              environmentId: envId,
              label: `Host ${a.env}`,
              connectionId: connId,
            });
            const relayTarget = new RelayConnectionTarget({
              environmentId: envId,
              label: `Host ${a.env}`,
            });
            const profile = new BearerConnectionProfile({
              connectionId: connId,
              environmentId: envId,
              label: `Host ${a.env}`,
              httpBaseUrl: "http://127.0.0.1:3773",
              wsBaseUrl: "ws://127.0.0.1:3773",
            });
            const credential = new BearerConnectionCredential({ token: "tok-init" });
            yield* reg.register(
              new BearerConnectionRegistration({ target: bearerTarget, profile, credential }),
              [bearerTarget, relayTarget],
            );
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "remove": {
        const envId = toEnvId(a.env);
        const before = await readView(app.storage);
        await Effect.runPromise(
          Effect.gen(function* () {
            const reg = yield* Persistence.ConnectionRegistrationStore;
            yield* reg.remove(envId);
          }).pipe(Effect.provide(app.storage.layer)),
        );
        const after = await readView(app.storage);
        return {
          op: "remove",
          env: a.env,
          connId: toConnId(a.env),
          wasRegistered: before.targetEnvIds.includes(a.env),
          after,
        };
      }
      case "update-credential": {
        const connId = toConnId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const credStore = yield* CredentialStore.ConnectionCredentialStore;
            yield* credStore.put(connId, new BearerConnectionCredential({ token: a.token }));
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "remove-credential": {
        const connId = toConnId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const credStore = yield* CredentialStore.ConnectionCredentialStore;
            yield* credStore.remove(connId);
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "update-profile": {
        const envId = toEnvId(a.env);
        const connId = toConnId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const profStore = yield* ProfileStore.ConnectionProfileStore;
            yield* profStore.put(
              new BearerConnectionProfile({
                connectionId: connId,
                environmentId: envId,
                label: a.label,
                httpBaseUrl: "http://127.0.0.1:3773",
                wsBaseUrl: "ws://127.0.0.1:3773",
              }),
            );
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "remove-profile": {
        const connId = toConnId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const profStore = yield* ProfileStore.ConnectionProfileStore;
            yield* profStore.remove(connId);
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "put-dpop-token": {
        const envId = toEnvId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const tokenStore = yield* TokenStore.RemoteDpopAccessTokenStore;
            yield* tokenStore.put(
              new TokenStore.RemoteDpopAccessToken({
                environmentId: envId,
                label: `Host ${a.env}`,
                endpoint: {
                  httpBaseUrl: "https://remote.example.test",
                  wsBaseUrl: "wss://remote.example.test",
                  providerKind: "cloudflare_tunnel",
                },
                accessToken: a.accessToken,
                expiresAtEpochMs: 1_000_000,
                dpopThumbprint: "thumb-tear",
              }),
            );
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "remove-dpop-token": {
        const envId = toEnvId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const tokenStore = yield* TokenStore.RemoteDpopAccessTokenStore;
            yield* tokenStore.remove(envId);
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "save-query": {
        const envId = toEnvId(a.env);
        await Effect.runPromise(
          Effect.gen(function* () {
            const qStore = yield* EnvironmentQueryStore;
            if (qStore) yield* qStore.save(envId, "usage:7d", a.value);
          }).pipe(Effect.provide(app.storage.layer)),
        );
        return { op: "ok" };
      }
      case "clear-cache": {
        const before = await readView(app.storage);
        await Effect.runPromise(
          Effect.gen(function* () {
            const cache = yield* Persistence.EnvironmentCacheStore;
            yield* cache.clear(toEnvId(a.env));
          }).pipe(Effect.provide(app.storage.layer)),
        );
        const after = await readView(app.storage);
        const othersBefore: Record<string, string | null> = {};
        const othersAfter: Record<string, string | null> = {};
        for (const k of ALL_ENVS) {
          if (k !== a.env) {
            othersBefore[k] = before.queries[k];
            othersAfter[k] = after.queries[k];
          }
        }
        return {
          op: "clear-cache",
          clearedEnv: a.env,
          clearedAfter: after.queries[a.env],
          othersBefore,
          othersAfter,
        };
      }
      case "restart": {
        const before = await readView(app.storage);
        app.storage.close();
        app.storage = createTuiStorage(app.dbPath);
        const after = await readView(app.storage);
        return { op: "restart", before, after };
      }
    }
  },
  observe(app) {
    return readView(app.storage);
  },
  close(app) {
    app.storage.close();
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

export const storagePersistenceTest = test<StorageAct, undefined, { st: typeof storageHost }>({
  id: "storage-persistence",
  maxSteps: 10,
  hosts: { st: storageHost },
  choices(): Choice<StorageAct>[] {
    return [
      choice<StorageAct>({ op: "register", env: "env_1" }),
      choice<StorageAct>({ op: "register", env: "envX1" }),
      choice<StorageAct>({ op: "remove", env: "env_1" }),
      choice<StorageAct>({ op: "update-credential", env: "env_1", token: "tok-rotated" }),
      choice<StorageAct>({ op: "remove-credential", env: "env_1" }),
      choice<StorageAct>({ op: "update-profile", env: "env_1", label: "Renamed" }),
      choice<StorageAct>({ op: "remove-profile", env: "env_1" }),
      choice<StorageAct>({ op: "put-dpop-token", env: "env_1", accessToken: "dpop-v1" }),
      choice<StorageAct>({ op: "remove-dpop-token", env: "env_1" }),
      choice<StorageAct>({ op: "save-query", env: "env_1", value: '{"a":1}' }),
      choice<StorageAct>({ op: "save-query", env: "envX1", value: '{"b":2}' }),
      choice<StorageAct>({ op: "clear-cache", env: "env_1" }),
      choice<StorageAct>({ op: "clear-cache", env: "envX1" }),
      choice<StorageAct>({ op: "restart" }, 2),
    ];
  },
  act(w, a) {
    w.hosts.st.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as StorageReply;
    if (r.op === "clear-cache") {
      expect(r.clearedAfter, "clear-cache-removes-target-env").toEqual(null);
      expect(r.othersAfter, "clear-cache-isolates-other-env").toEqual(r.othersBefore);
    } else if (r.op === "remove") {
      assert(
        !r.after.targetEnvIds.includes(r.env),
        "remove-clears-target",
        `removed env ${r.env} still in targetEnvIds`,
      );
      expect(r.after.dpopTokens[r.env], "remove-clears-dpop-token").toEqual(null);
      if (r.wasRegistered) {
        expect(r.after.profiles[r.connId], "remove-clears-profile").toEqual(null);
        expect(r.after.tokens[r.connId], "remove-clears-credential").toEqual(null);
      }
    } else if (r.op === "restart") {
      expect(r.after.targetEnvIds, "targets-survive-restart").toEqual(r.before.targetEnvIds);
      expect(r.after.profiles, "profiles-survive-restart").toEqual(r.before.profiles);
      expect(r.after.tokens, "credentials-survive-restart").toEqual(r.before.tokens);
      expect(r.after.dpopTokens, "dpop-tokens-survive-restart").toEqual(r.before.dpopTokens);
      expect(r.after.queries, "queries-survive-restart").toEqual(r.before.queries);
    }
  },
  check(w) {
    const s = w.snapshots.st;
    assert(s.targetEnvIds.length <= 3, "target-count-bounded", "unexpected target count");
  },
});

export const storageCacheIsolationTest = test<StorageAct, undefined, { st: typeof storageHost }>({
  id: "storage-cache-isolation",
  maxSteps: 8,
  hosts: { st: storageHost },
  choices(): Choice<StorageAct>[] {
    return [
      choice<StorageAct>({ op: "save-query", env: "env_1", value: '{"a":1}' }),
      choice<StorageAct>({ op: "save-query", env: "envX1", value: '{"b":2}' }),
      choice<StorageAct>({ op: "save-query", env: "env%1", value: '{"c":3}' }),
      choice<StorageAct>({ op: "clear-cache", env: "env_1" }),
      choice<StorageAct>({ op: "clear-cache", env: "envX1" }),
      choice<StorageAct>({ op: "clear-cache", env: "env%1" }),
    ];
  },
  act(w, a) {
    w.hosts.st.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as StorageReply;
    if (r.op === "clear-cache") {
      expect(r.clearedAfter, "clear-cache-removes-target-env").toEqual(null);
      expect(r.othersAfter, "clear-cache-isolates-other-env").toEqual(r.othersBefore);
    }
  },
});
