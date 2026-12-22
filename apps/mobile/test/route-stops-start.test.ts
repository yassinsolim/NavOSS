import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { RouteStopsEditor } from '../src/features/navigation/route-stops-editor.js';

// Vitest does not know the `@/` alias, so its modules are named here as the source names them.
const parts = vi.hoisted(() => ({
  hidden: () => null,
  shown: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  Text: parts.shown,
  TextInput: parts.hidden,
  View: parts.shown,
}));
vi.mock('expo-symbols', () => ({ SymbolView: parts.hidden }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: 0 }),
}));
vi.mock(
  '@/features/map/latest-request-gate',
  () => import('../src/features/map/latest-request-gate.js'),
);
vi.mock('@/features/map/overlay-layout', () => ({ fullSheetHeight: () => 700 }));
vi.mock('@/features/map/search-proximity', () => ({}));
vi.mock(
  '@/features/navigation/route-stops',
  () => import('../src/features/navigation/route-stops.js'),
);
vi.mock('@/lib/api', () => ({}));
vi.mock('@/theme', () => ({
  createThemedStyles: () => () => ({}),
  radius: {},
  space: {},
  typography: {},
  useTheme: () => ({ colors: {} }),
}));
vi.mock('@/theme/haptics', () => ({}));
vi.mock('@/ui/button', () => ({ Button: parts.hidden }));
vi.mock('@/ui/icon-button', () => ({ IconButton: parts.hidden }));
vi.mock('@/ui/list-row', () => ({ ListRow: parts.hidden }));
vi.mock('@/ui/sheet/bottom-sheet', () => ({ BottomSheetScrollView: parts.shown }));
vi.mock('@/ui/sheet/modal-sheet', () => ({ ModalSheet: parts.shown }));
vi.mock('@/ui/sheet/sheet-header', () => ({
  SectionTitle: parts.shown,
  SheetHeader: parts.hidden,
}));
vi.mock('@/ui/state-view', () => ({ StateView: parts.hidden }));

function editorText(originLabel?: string): string {
  return renderToStaticMarkup(
    createElement(RouteStopsEditor, {
      destinations: [],
      metrics: { bottomInset: 0, topInset: 0, windowHeight: 800 },
      onApply: () => undefined,
      onClose: () => undefined,
      originLabel,
      visible: true,
    }),
  );
}

it('names the chosen start the preview was planned from, not the driver’s location', () => {
  const text = editorText('Calgary Tower');
  expect(text).toContain('StartCalgary Tower');
  expect(text).not.toContain('My location');
});

it('starts at the driver when no start was chosen', () => {
  expect(editorText()).toContain('StartMy location');
});
