// DESKTOP LAYOUT — one breakpoint, read once, everywhere.
//
// The app is a phone app that also runs in an Electron window (and, later, in a
// wide browser). Nothing in the mobile design is wrong; it is simply sized for a
// hand. On a 1400px window a 124px poster rail and a 216px banner read as a phone
// screenshot stretched across a monitor, so the desktop shell gets its own
// measurements:
//
//   • a hero that uses the 16:9 BANNER art instead of the portrait poster,
//   • bigger tiles and type in every rail,
//   • a real column count in the browse/search grids instead of three giant
//     posters, and
//   • a side-by-side details header instead of the centred phone stack.
//
// WHY A WIDTH TEST AND NOT `Platform.OS === 'web'`. The export is also opened in
// a plain browser, where a 1400px window wants exactly the same treatment. The
// gate is therefore "web AND wide enough", which can never fire on a phone: a
// handset is under 500dp even in landscape.
//
// `useWindowDimensions` is the hook React Native already re-renders on resize,
// so a maximised window and a snapped one both land on the right layout without
// a second resize listener.

import { Platform, useWindowDimensions } from 'react-native';

/** Below this the phone layout is correct — 900 leaves tablets on the phone UI. */
export const DESKTOP_MIN_WIDTH = 900;

/** The widest the page content is allowed to get; beyond this it centre-aligns. */
export const DESKTOP_MAX_WIDTH = 1600;

export interface DesktopLayout {
  /** True on the web/desktop shell at a window wide enough for the PC layout. */
  isDesktop: boolean;
  /** A second, roomier tier for very wide windows (1650px+). */
  isWide: boolean;
  width: number;
  height: number;
}

export function useDesktop(): DesktopLayout {
  const { width, height } = useWindowDimensions();
  const web = Platform.OS === 'web';
  return {
    isDesktop: web && width >= DESKTOP_MIN_WIDTH,
    isWide: web && width >= 1650,
    width,
    height,
  };
}
