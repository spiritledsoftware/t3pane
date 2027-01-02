export interface SpawnedGitProcess {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  kill(): void;
}

export type SpawnGitProcessFn = (args: readonly string[]) => SpawnedGitProcess;

export function defaultSpawnGitProcess(args: readonly string[]): SpawnedGitProcess {
  return Bun.spawn([...args], { stdout: "pipe", stderr: "pipe" });
}

export interface AsyncGitCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs a `git -C <dir> ...args` subprocess asynchronously, draining stdout and stderr
 * concurrently so slow/network git commands never block the TUI event loop or fill pipe buffers.
 */
export async function execGitAsync(
  dir: string,
  args: readonly string[],
  spawnProcess: SpawnGitProcessFn = defaultSpawnGitProcess,
): Promise<AsyncGitCommandResult> {
  const proc = spawnProcess(["git", "-C", dir, ...args]);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

export interface LocalGitDiffCallbacks {
  readonly onLoading: (loading: boolean) => void;
  readonly onDiff: (diffText: string) => void;
  readonly onError?: (message: string) => void;
}

/**
 * Manages cancelable local `git diff` runs with a generation guard so overlapping spawns
 * kill stale subprocesses, drain stderr alongside stdout, verify exit codes, and never
 * overwrite newer diff output or clear loading prematurely.
 */
export function createLocalGitDiffController(
  callbacks: LocalGitDiffCallbacks,
  spawnProcess: SpawnGitProcessFn = defaultSpawnGitProcess,
) {
  let generation = 0;
  let activeProc: SpawnedGitProcess | null = null;

  const cancelActive = () => {
    generation += 1;
    const proc = activeProc;
    activeProc = null;
    if (proc) {
      try {
        proc.kill();
      } catch {}
    }
  };

  const run = (args: readonly string[]): (() => void) => {
    cancelActive();
    const gen = generation;
    let cancelled = false;
    callbacks.onLoading(true);

    let proc: SpawnedGitProcess;
    try {
      proc = spawnProcess(args);
    } catch (err) {
      if (!cancelled && gen === generation) {
        callbacks.onDiff("");
        callbacks.onLoading(false);
        const detail = err instanceof Error ? err.message : String(err);
        callbacks.onError?.(`git diff failed: ${detail}`.slice(0, 120));
      }
      return () => {
        cancelled = true;
      };
    }

    activeProc = proc;

    void Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
      .then(([stdout, stderr, exitCode]) => {
        if (activeProc === proc) activeProc = null;
        if (cancelled || gen !== generation) return;
        if (exitCode !== 0) {
          callbacks.onDiff("");
          callbacks.onLoading(false);
          const detail = stderr.trim().slice(0, 120);
          callbacks.onError?.(
            detail ? `git diff failed: ${detail}` : `git diff failed (exit ${exitCode})`,
          );
          return;
        }
        callbacks.onDiff(stdout);
        callbacks.onLoading(false);
      })
      .catch((err) => {
        if (activeProc === proc) activeProc = null;
        if (cancelled || gen !== generation) return;
        callbacks.onDiff("");
        callbacks.onLoading(false);
        const detail = err instanceof Error ? err.message : String(err);
        callbacks.onError?.(`git diff failed: ${detail}`.slice(0, 120));
      });

    return () => {
      cancelled = true;
      if (activeProc === proc) {
        activeProc = null;
      }
      try {
        proc.kill();
      } catch {}
    };
  };

  const reset = () => {
    cancelActive();
    callbacks.onLoading(false);
  };

  return { run, reset };
}
