import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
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
});
