import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import type { Atom, AtomRegistry } from "effect/reactivity";

/**
 * Subscribe a reactive SolidJS signal to a static Effect Atom in `registry`.
 * Automatically cleans up the subscription when the owning SolidJS scope/renderer disposes.
 */
export function useAtom<A>(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<A>): Accessor<A> {
  const [value, setValue] = createSignal<A>(registry.get(atom));
  const unsubscribe = registry.subscribe(
    atom,
    (next) => {
      setValue(() => next);
    },
    { immediate: false },
  );
  onCleanup(unsubscribe);
  return value;
}

/**
 * Subscribe a reactive SolidJS signal to a dynamically parameterized Effect Atom
 * (e.g. `() => envId() ? runtime.atoms.shell.stateValueAtom(envId()!) : null`).
 * Automatically tears down the prior subscription whenever the accessor changes.
 */
export function useDynamicAtom<A>(
  registry: AtomRegistry.AtomRegistry,
  atomAccessor: Accessor<Atom.Atom<A> | null | undefined>,
  fallback: A,
): Accessor<A> {
  const [value, setValue] = createSignal<A>(fallback);

  createEffect(() => {
    const atom = atomAccessor();
    if (!atom) {
      setValue(() => fallback);
      return;
    }
    setValue(() => registry.get(atom));
    const unsubscribe = registry.subscribe(
      atom,
      (next) => {
        setValue(() => next);
      },
      { immediate: false },
    );
    onCleanup(unsubscribe);
  });

  return value;
}
