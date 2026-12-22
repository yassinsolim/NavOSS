import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, type Mock, vi } from 'vitest';

import { BottomSheet, type BottomSheetRef } from '../src/ui/sheet/bottom-sheet.js';

interface PanEvent {
  translationY: number;
  velocityY: number;
}
interface PanHandlers {
  onBegin: () => void;
  onChange: (event: PanEvent) => void;
  onEnd: (event: PanEvent) => void;
  onFinalize: (event: PanEvent, success: boolean) => void;
  onStart: () => void;
}
interface Spring {
  callback?: (finished: boolean) => void;
  to: number;
}

const harness = vi.hoisted(() => ({
  pan: {} as Record<string, unknown>,
  running: [] as { cancel: () => void; finish: () => void }[],
}));

// Server rendering calls no effects; run them in place, which is enough for one mounted render.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useEffect: (effect: () => unknown) => {
    effect();
  },
  useEffectEvent: (callback: unknown) => callback,
  useImperativeHandle: (ref: { current: unknown } | undefined, create: () => unknown) => {
    if (ref !== undefined) ref.current = create();
  },
}));

vi.mock('react-native', () => ({
  Keyboard: { addListener: () => ({ remove: () => undefined }) },
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles },
  View: ({ children }: { children?: unknown }) => children ?? null,
  useWindowDimensions: () => ({ fontScale: 1, height: 800, width: 400 }),
}));
vi.mock('expo-status-bar', () => ({ StatusBar: () => null }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: 0 }),
}));
vi.mock('react-native-worklets', () => ({
  scheduleOnRN: (callback: (...values: unknown[]) => void, ...values: unknown[]) => {
    callback(...values);
  },
}));
// Vitest does not know the `@/` alias, so its modules are named here as the source names them.
vi.mock('@/theme', () => ({
  createThemedStyles: () => () => ({}),
  elevation: {},
  motion: { duration: { base: 1, fast: 1 }, spring: { sheet: {} } },
  radius: {},
  space: { sm: 8 },
}));
vi.mock('@/theme/haptics', () => ({ haptics: { impact: () => undefined } }));
vi.mock('@/ui/sheet/sheet-detents', () => import('../src/ui/sheet/sheet-detents.js'));
vi.mock('@/ui/sheet/use-keyboard-crowded', () => ({ useKeyboardCrowded: () => false }));

vi.mock('react-native-gesture-handler', () => {
  const pan: unknown = new Proxy(
    {},
    {
      get: (_target, name: string) => (value: unknown) => {
        harness.pan[name] = value;
        return pan;
      },
    },
  );
  return {
    Gesture: { Native: () => ({}), Pan: () => pan },
    GestureDetector: ({ children }: { children?: unknown }) => children ?? null,
  };
});

// A shared value as Reanimated runs it: a new write or `cancelAnimation` ends the running
// spring, and its callback hears `finished === false`.
vi.mock('react-native-reanimated', () => {
  class FakeSharedValue {
    private current: unknown;
    private running: { cancel: () => void; finish: () => void } | undefined;
    constructor(initial: unknown) {
      this.current = initial;
    }
    get value(): unknown {
      return this.current;
    }
    set value(next: unknown) {
      this.stop();
      if (typeof next !== 'object' || next === null || !('to' in next)) {
        this.current = next;
        return;
      }
      const spring = next as Spring;
      const end = (finished: boolean) => {
        harness.running.splice(harness.running.indexOf(running), 1);
        this.running = undefined;
        if (finished) this.current = spring.to;
        spring.callback?.(finished);
      };
      const running = {
        cancel: () => {
          end(false);
        },
        finish: () => {
          end(true);
        },
      };
      this.running = running;
      harness.running.push(running);
    }
    stop(): void {
      this.running?.cancel();
    }
  }
  const FadeOut = { duration: () => FadeOut, reduceMotion: () => FadeOut };
  return {
    cancelAnimation: (value: FakeSharedValue) => {
      value.stop();
    },
    default: { View: ({ children }: { children?: unknown }) => children ?? null },
    Extrapolation: {},
    FadeOut,
    interpolate: () => 0,
    ReduceMotion: {},
    useAnimatedProps: () => ({}),
    useAnimatedReaction: () => undefined,
    useAnimatedRef: () => ({ current: null }),
    useAnimatedScrollHandler: () => undefined,
    useAnimatedStyle: () => ({}),
    useSharedValue: (initial: unknown) => new FakeSharedValue(initial),
    withSpring: (to: number, _config: unknown, callback?: Spring['callback']) => ({ callback, to }),
    withTiming: (to: number) => ({ to }),
  };
});

const STILL: PanEvent = { translationY: 0, velocityY: 0 };
const pan = () => harness.pan as unknown as PanHandlers;

function finishAnimations(): void {
  for (const spring of [...harness.running]) spring.finish();
}

function openSheet(): { onDismiss: Mock; ref: { current: BottomSheetRef } } {
  const onDismiss = vi.fn();
  const ref = { current: null } as unknown as { current: BottomSheetRef };
  renderToStaticMarkup(
    createElement(BottomSheet, { children: null, detents: [400], onDismiss, ref }),
  );
  finishAnimations();
  return { onDismiss, ref };
}

beforeEach(() => {
  harness.pan = {};
  harness.running = [];
});

it('finishes closing when a finger taps the sheet on its way out', () => {
  const { onDismiss, ref } = openSheet();
  ref.current.close();
  pan().onBegin();
  pan().onFinalize(STILL, false);
  finishAnimations();
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it('finishes closing when the sheet is closed under a finger that is dragging it', () => {
  const { onDismiss, ref } = openSheet();
  pan().onBegin();
  pan().onStart();
  pan().onChange({ translationY: 10, velocityY: 0 });
  ref.current.close();
  pan().onChange({ translationY: 12, velocityY: 0 });
  finishAnimations();
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it('does not reopen a closing sheet when that drag is released', () => {
  const { onDismiss, ref } = openSheet();
  pan().onBegin();
  pan().onStart();
  ref.current.close();
  pan().onEnd(STILL);
  pan().onFinalize(STILL, true);
  finishAnimations();
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it('still catches an open sheet, and closes it when it is flung down', () => {
  const { onDismiss } = openSheet();
  pan().onBegin();
  pan().onFinalize(STILL, false);
  finishAnimations();
  expect(onDismiss).not.toHaveBeenCalled();
  pan().onBegin();
  pan().onStart();
  pan().onChange({ translationY: 250, velocityY: 1_500 });
  pan().onEnd({ translationY: 250, velocityY: 1_500 });
  pan().onFinalize(STILL, true);
  finishAnimations();
  expect(onDismiss).toHaveBeenCalledTimes(1);
});
