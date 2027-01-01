/**
 * Runs one hook outside a component, for hooks whose behaviour is timers and state. It stands in
 * for the few React hooks these use (`vi.mock('react', () => hookRunner.react)`): state updates
 * re-run the hook, effects run after it when their dependencies changed, and clean up first.
 */
type Cleanup = (() => void) | undefined;
interface Slot {
  cleanup?: Cleanup;
  deps?: readonly unknown[] | undefined;
  value?: unknown;
}

let slots: Slot[] = [];
let cursor = 0;
let pending: (() => void)[] = [];
let dirty = false;

function slot(): { fresh: boolean; slot: Slot } {
  const index = cursor;
  cursor += 1;
  const existing = slots[index];
  if (existing !== undefined) return { fresh: false, slot: existing };
  const created: Slot = {};
  slots[index] = created;
  return { fresh: true, slot: created };
}
function changed(current: Slot, deps: readonly unknown[] | undefined): boolean {
  return (
    deps === undefined ||
    current.deps === undefined ||
    deps.some((value, index) => !Object.is(value, current.deps?.[index]))
  );
}
function useEffect(effect: () => Cleanup, deps?: readonly unknown[]) {
  const { slot: current } = slot();
  if (!changed(current, deps)) return;
  current.deps = deps;
  pending.push(() => {
    current.cleanup?.();
    current.cleanup = effect();
  });
}

export const react = {
  useCallback: (callback: unknown) => callback,
  useEffect,
  useLayoutEffect: useEffect,
  // `useMemo` keeps a slot so its value recomputes only when its dependencies change, the way
  // React treats it: a fresh mount computes, later passes reuse until the deps differ.
  useMemo: (compute: () => unknown, deps: readonly unknown[] | undefined) => {
    const { fresh, slot: current } = slot();
    if (fresh || changed(current, deps)) {
      current.deps = deps;
      current.value = compute();
    }
    return current.value;
  },
  // Transitions are synchronous here: the hook re-renders through `dirty` either way.
  startTransition: (update: () => void) => {
    update();
  },
  useRef: (initial: unknown) => {
    const { fresh, slot: current } = slot();
    if (fresh) current.value = { current: initial };
    return current.value;
  },
  useState: (initial?: unknown) => {
    const { fresh, slot: current } = slot();
    if (fresh)
      current.value = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    const set = (next: unknown) => {
      // `setState` accepts an updater function; resolve it against the current value.
      const value =
        typeof next === 'function' ? (next as (previous: unknown) => unknown)(current.value) : next;
      if (Object.is(value, current.value)) return;
      current.value = value;
      dirty = true;
    };
    return [current.value, set];
  },
};

/** Mounts `hook`; `render` re-runs it with new props, `result` first applies pending state. */
export function runHook<Props, Result>(hook: (props: Props) => Result, initialProps: Props) {
  slots = [];
  let props = initialProps;
  let latest: Result;
  const pass = () => {
    do {
      dirty = false;
      cursor = 0;
      latest = hook(props);
      const effects = pending;
      pending = [];
      for (const effect of effects) effect();
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- set by an effect
    } while (dirty);
  };
  pass();
  return {
    render(next: Props) {
      props = next;
      pass();
    },
    result(): Result {
      if (dirty) pass();
      return latest;
    },
    unmount() {
      for (const current of slots) current.cleanup?.();
    },
  };
}
