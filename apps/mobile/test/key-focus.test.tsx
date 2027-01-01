import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// `key-focus.ts` reaches `react-native` (the platform decides whether keys matter) and the
// optional `NavOSSInput` module, whose dev machinery needs a `__DEV__` global only Metro defines;
// both are mocked, and the hooks run inside React's server renderer, which provides every hook.
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, findNodeHandle: () => null }));
vi.mock('expo', () => ({ NativeModule: {}, requireOptionalNativeModule: () => ({}) }));
vi.mock('../../modules/navoss-input/index.js', () => ({
  NavOSSInput: { focusForKeys: () => Promise.resolve(true) },
}));

import { createElement, Fragment, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ModalLayerContext,
  openModalSheets,
  useKeyFocus,
  useRingVisible,
} from '../src/ui/key-focus.js';

/** Renders one component under the sheet count's current value and returns its text. */
function asText(children: ReactNode): string {
  return renderToStaticMarkup(createElement(Fragment, null, children)).trim();
}

function RingOf(focused: boolean): PropsWithChildren {
  return { children: String(useRingVisible(focused)) } as PropsWithChildren;
}

afterEach(() => {
  openModalSheets.set(0);
});

describe('useKeyFocus', () => {
  it('returns a ref that is not attached: iOS has no key navigation, so nothing focuses', () => {
    const mounted = renderToStaticMarkup(
      createElement(() => {
        const ref = useKeyFocus('results:1');
        return String(ref.current === null);
      }),
    );
    expect(mounted).toBe('true');
  });
});

describe('useRingVisible', () => {
  it('shows the ring on a focused control on the screen itself', () => {
    const Ring = () => String(useRingVisible(true));
    expect(asText(createElement(Ring))).toBe('true');
  });

  it('hides the ring under a modal sheet: the sheet has the keys', () => {
    openModalSheets.set(1);
    const Ring = () => String(useRingVisible(true));
    expect(asText(createElement(Ring))).toBe('false');
  });

  it('draws a ring on a control inside one sheet: its layer equals the sheets open', () => {
    openModalSheets.set(1);
    const Ring = () => String(useRingVisible(true));
    const html = renderToStaticMarkup(
      createElement(ModalLayerContext.Provider, { value: 1 }, createElement(Ring)),
    );
    expect(html).toBe('true');
  });

  it('leaves an unfocused control alone', () => {
    const Ring = () => String(useRingVisible(false));
    expect(asText(createElement(Ring))).toBe('false');
  });
});

describe('the modal-sheet count', () => {
  it('starts at zero and moves for every sheet opened', () => {
    expect(openModalSheets.get()).toBe(0);
    expect(openModalSheets.set(1)).toBe(true);
    expect(openModalSheets.get()).toBe(1);
  });

  it('ignores an equal write', () => {
    expect(openModalSheets.set(0)).toBe(false);
  });
});
