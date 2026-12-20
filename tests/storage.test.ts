import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
import { TokenStore } from "@t3tools/client-runtime/authorization";
import {
  Persistence,
  ThreadTriageOutboxStore,
} from "@t3tools/client-runtime/platform";
import { EnvironmentQueryStore } from "@t3tools/client-runtime/state/query-persistence";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  CredentialStore,
  ProfileStore,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { createTuiStorage } from "../src/runtime/storage.ts";

describe("SQLite TUI storage adapter", () => {
  test("persists connection catalog and cached queries across restarts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-storage-"));
    const dbPath = path.join(tmpDir, "cache.sqlite");
    const envId = EnvironmentId.make("env-test-1");

    try {
      const s1 = createTuiStorage(dbPath);
      await Effect.runPromise(
        Effect.gen(function* () {
          const reg = yield* Persistence.ConnectionRegistrationStore;
          const target = new BearerConnectionTarget({
            environmentId: envId,
            label: "Remote Box",
            connectionId: "conn-1",
          });
          const profile = new BearerConnectionProfile({
            connectionId: "conn-1",
            environmentId: envId,
            label: "Remote Box",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773",
          });
          const credential = new BearerConnectionCredential({ token: "test-token" });
          yield* reg.register(
            new BearerConnectionRegistration({ target, profile, credential }),
            [target],
          );
          const qStore = yield* EnvironmentQueryStore;
          if (qStore) {
            yield* qStore.save(envId, "usage:7d", JSON.stringify({ total: 42 }));
          }
          const triage = yield* ThreadTriageOutboxStore;
          const entries = yield* triage.update((curr) => curr);
          expect(entries).toEqual([]);
        }).pipe(Effect.provide(s1.layer)),
      );
      s1.close();

      // Reopen database from disk and confirm persistence
      const s2 = createTuiStorage(dbPath);
      await Effect.runPromise(
        Effect.gen(function* () {
          const targets = yield* Persistence.ConnectionTargetStore;
          const listed = yield* targets.list;
          expect(listed.length).toBe(1);
          expect(listed[0]!.environmentId).toBe(envId);

          const qStore = yield* EnvironmentQueryStore;
          const cached = qStore ? yield* qStore.load(envId, "usage:7d") : Option.none();
          expect(Option.isSome(cached)).toBe(true);
          expect(Option.getOrNull(cached)).toBe(JSON.stringify({ total: 42 }));
        }).pipe(Effect.provide(s2.layer)),
      );
      s2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("cacheStore.clear escapes SQLite LIKE wildcards (_ and %)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-storage-like-"));
    const dbPath = path.join(tmpDir, "cache.sqlite");
    const envUnderscore = EnvironmentId.make("env_1");
    const envOther = EnvironmentId.make("envX1");
    const envPercent = EnvironmentId.make("env%1");
    const envPercentOther = EnvironmentId.make("envXYZ1");

    try {
      const storage = createTuiStorage(dbPath);
      await Effect.runPromise(
        Effect.gen(function* () {
          const qStore = yield* EnvironmentQueryStore;
          const cache = yield* Persistence.EnvironmentCacheStore;

          if (!qStore) throw new Error("EnvironmentQueryStore missing");

          yield* qStore.save(envUnderscore, "usage:7d", '{"env":"env_1"}');
          yield* qStore.save(envOther, "usage:7d", '{"env":"envX1"}');
          yield* qStore.save(envPercent, "usage:7d", '{"env":"env%1"}');
          yield* qStore.save(envPercentOther, "usage:7d", '{"env":"envXYZ1"}');

          yield* cache.clear(envUnderscore);
          expect(Option.getOrNull(yield* qStore.load(envUnderscore, "usage:7d"))).toBeNull();
          expect(Option.getOrNull(yield* qStore.load(envOther, "usage:7d"))).toBe(
            '{"env":"envX1"}',
          );

          yield* cache.clear(envPercent);
          expect(Option.getOrNull(yield* qStore.load(envPercent, "usage:7d"))).toBeNull();
          expect(Option.getOrNull(yield* qStore.load(envPercentOther, "usage:7d"))).toBe(
            '{"env":"envXYZ1"}',
          );
        }).pipe(Effect.provide(storage.layer)),
      );
      storage.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("registrationStore.remove immediately clears in-memory profile, credential, and remote token", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-storage-remove-"));
    const dbPath = path.join(tmpDir, "cache.sqlite");
    const envId = EnvironmentId.make("env-remove-1");

    try {
      const storage = createTuiStorage(dbPath);
      await Effect.runPromise(
        Effect.gen(function* () {
          const reg = yield* Persistence.ConnectionRegistrationStore;
          const profileStore = yield* ProfileStore.ConnectionProfileStore;
          const credStore = yield* CredentialStore.ConnectionCredentialStore;
          const tokenStore = yield* TokenStore.RemoteDpopAccessTokenStore;

          const target = new BearerConnectionTarget({
            environmentId: envId,
            label: "Remove Me",
            connectionId: "conn-remove-1",
          });
          const profile = new BearerConnectionProfile({
            connectionId: "conn-remove-1",
            environmentId: envId,
            label: "Remove Me",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773",
          });
          const credential = new BearerConnectionCredential({ token: "tok-remove" });
          const dpopToken = new TokenStore.RemoteDpopAccessToken({
            environmentId: envId,
            label: "Remove Me",
            endpoint: {
              httpBaseUrl: "https://remote.example.test",
              wsBaseUrl: "wss://remote.example.test",
              providerKind: "cloudflare_tunnel",
            },
            accessToken: "dpop-remove",
            expiresAtEpochMs: 1_000_000,
            dpopThumbprint: "thumb-remove",
          });

          yield* reg.register(
            new BearerConnectionRegistration({ target, profile, credential }),
            [target],
          );
          yield* tokenStore.put(dpopToken);

          expect(Option.isSome(yield* profileStore.get("conn-remove-1"))).toBe(true);
          expect(Option.isSome(yield* credStore.get("conn-remove-1"))).toBe(true);
          expect(Option.isSome(yield* tokenStore.get(envId))).toBe(true);

          yield* reg.remove(envId);

          // Must be cleared immediately in-memory before any restart
          expect(Option.isNone(yield* profileStore.get("conn-remove-1"))).toBe(true);
          expect(Option.isNone(yield* credStore.get("conn-remove-1"))).toBe(true);
          expect(Option.isNone(yield* tokenStore.get(envId))).toBe(true);
        }).pipe(Effect.provide(storage.layer)),
      );
      storage.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("profileStore, credentialStore, and remoteTokenStore put/remove persist across restarts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-storage-persist-"));
    const dbPath = path.join(tmpDir, "cache.sqlite");
    const envId = EnvironmentId.make("env-persist-1");
    const connId = "conn-persist-1";

    const profile = new BearerConnectionProfile({
      connectionId: connId,
      environmentId: envId,
      label: "Updated Label",
      httpBaseUrl: "http://127.0.0.1:3773",
      wsBaseUrl: "ws://127.0.0.1:3773",
    });
    const credential = new BearerConnectionCredential({ token: "rotated-token" });
    const dpopToken = new TokenStore.RemoteDpopAccessToken({
      environmentId: envId,
      label: "Updated Label",
      endpoint: {
        httpBaseUrl: "https://remote.example.test",
        wsBaseUrl: "wss://remote.example.test",
        providerKind: "cloudflare_tunnel",
      },
      accessToken: "dpop-rotated",
      expiresAtEpochMs: 2_000_000,
      dpopThumbprint: "thumb-rotated",
    });

    try {
      // Put all three and close
      const s1 = createTuiStorage(dbPath);
      await Effect.runPromise(
        Effect.gen(function* () {
          const profileStore = yield* ProfileStore.ConnectionProfileStore;
          const credStore = yield* CredentialStore.ConnectionCredentialStore;
          const tokenStore = yield* TokenStore.RemoteDpopAccessTokenStore;

          yield* profileStore.put(profile);
          yield* credStore.put(connId, credential);
          yield* tokenStore.put(dpopToken);
        }).pipe(Effect.provide(s1.layer)),
      );
      s1.close();

      // Reopen, verify persisted, then remove all three and close
      const s2 = createTuiStorage(dbPath);
      await Effect.runPromise(
        Effect.gen(function* () {
          const profileStore = yield* ProfileStore.ConnectionProfileStore;
          const credStore = yield* CredentialStore.ConnectionCredentialStore;
          const tokenStore = yield* TokenStore.RemoteDpopAccessTokenStore;

          const gotProfile = yield* profileStore.get(connId);
          expect(Option.isSome(gotProfile)).toBe(true);
          expect(Option.getOrNull(gotProfile)?.label).toBe("Updated Label");

          const gotCred = yield* credStore.get(connId);
          expect(Option.isSome(gotCred)).toBe(true);
          expect(
            Option.isSome(gotCred) && "token" in gotCred.value ? gotCred.value.token : null,
          ).toBe("rotated-token");

          const gotToken = yield* tokenStore.get(envId);
          expect(Option.isSome(gotToken)).toBe(true);
          expect(Option.getOrNull(gotToken)?.accessToken).toBe("dpop-rotated");

          yield* profileStore.remove(connId);
          yield* credStore.remove(connId);
          yield* tokenStore.remove(envId);
        }).pipe(Effect.provide(s2.layer)),
      );
      s2.close();

      // Reopen again, verify removals persisted
      const s3 = createTuiStorage(dbPath);
      await Effect.runPromise(
        Effect.gen(function* () {
          const profileStore = yield* ProfileStore.ConnectionProfileStore;
          const credStore = yield* CredentialStore.ConnectionCredentialStore;
          const tokenStore = yield* TokenStore.RemoteDpopAccessTokenStore;

          expect(Option.isNone(yield* profileStore.get(connId))).toBe(true);
          expect(Option.isNone(yield* credStore.get(connId))).toBe(true);
          expect(Option.isNone(yield* tokenStore.get(envId))).toBe(true);
        }).pipe(Effect.provide(s3.layer)),
      );
      s3.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
