// Mouse behaviours a touchscreen never shows, fixed in the shell.
//
// WHY THIS LIVES HERE AND NOT IN THE APP. Nothing in this file is a Miori
// behaviour — it is what a browser does with a mouse. Dragging a poster starts
// Chromium's NATIVE image drag (the ghost thumbnail that follows the cursor),
// and that drag swallows the pointer stream the app's own gestures need, so a
// rail cannot be swiped at all; dragging across a label starts a text
// selection, which does the same thing. The app is untouched: the page simply
// stops fighting the mouse.
//
// The second half is the gesture the phone got for free. A horizontal FlatList
// is an `overflow-x: auto` box on web, which a mouse can only scroll with a
// wheel — so "slide to see more" did nothing. A pointer drag now scrolls the
// nearest scrollable ancestor directly. It never calls `preventDefault` on the
// pointer events themselves, because the app's own pan handlers (the hero
// carousel, the player's scrubber) are listening to the same stream.

/** Nothing on this page is meant to be dragged out of it. */
const DRAG_CSS = `
  img, a, [draggable='true'] {
    -webkit-user-drag: none;
    -webkit-user-select: none;
    user-select: none;
  }
  body { -webkit-user-select: none; user-select: none; }
  /* A text field is the one place a selection is legitimate — but Chromium's
     default blue highlight on a dark, monochrome UI is loud, so it is toned to
     the app's own grey. The field also draws its OWN focus state (a border
     colour step), and Chromium's ring sat on top of it as a second, brighter
     outline: that is the "highlight" this removes. */
  input, textarea, [contenteditable='true'] {
    -webkit-user-select: text;
    user-select: text;
    outline: none !important;
    box-shadow: none !important;
    -webkit-tap-highlight-color: transparent;
  }
  input::-webkit-search-cancel-button,
  input::-webkit-search-decoration,
  input::-webkit-search-results-button { display: none; }
  ::selection { background: rgba(255, 255, 255, 0.22); color: #ffffff; }
  input::selection, textarea::selection { background: rgba(255, 255, 255, 0.22); color: #ffffff; }
  /* ARTWORK MUST BE VISIBLE, WHICH IT WAS NOT.
     expo-image fades a poster in with a CSS opacity transition, and the fade
     only starts from its onLoad. For an image that was already decoded when
     the element mounted — every cached tile on a second visit, and the whole
     first paint on this shell — that event never arrives, so the image stays at
     its initial opacity 0: correctly sized, correctly positioned, invisible.
     Measured on a rendered home screen: 163 of 164 images at 0.
     A poster that never appears is a far worse bug than one that does not fade,
     so the shell cancels the fade. Scoped to expo-image's transitioned <img>
     so nothing else on the page is affected. */
  img[style*='transition-duration'] { opacity: 1 !important; }
  /* Every pressable in the app compiles to role="button"; the hand cursor is
     what tells a mouse user it is a control at all. */
  [role='button'], button, a, [tabindex]:not([tabindex='-1']) { cursor: pointer; }
  [role='button'][aria-disabled='true'], button:disabled { cursor: default; }
  /* A phone hides its scrollbars because a finger does not need one. A mouse
     does, and Chromium's default 15px overlay is far too loud on this dark UI. */
  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.16);
    border-radius: 8px;
    border: 2px solid transparent;
    background-clip: content-box;
  }
  ::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.3); background-clip: content-box; }
  ::-webkit-scrollbar-corner { background: transparent; }
`;

/** Past this many pixels a press is a drag, not a slightly shaky click. */
const DRAG_THRESHOLD_PX = 5;

interface ScrollTarget {
  el: HTMLElement;
  axis: 'x' | 'y';
}

/**
 * The nearest ancestor that can actually scroll in one direction.
 *
 * The document itself is deliberately excluded: a page-level vertical drag
 * would hijack ordinary mouse use, and the rails — the thing that needs this —
 * always have their own scroll box.
 */
function scrollerFor(node: EventTarget | null): ScrollTarget | null {
  let el = node instanceof Element ? (node as HTMLElement) : null;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = getComputedStyle(el);
    const scrollsX = style.overflowX === 'auto' || style.overflowX === 'scroll';
    const scrollsY = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (scrollsX && el.scrollWidth - el.clientWidth > 4) return { el, axis: 'x' };
    if (scrollsY && el.scrollHeight - el.clientHeight > 4) return { el, axis: 'y' };
    el = el.parentElement;
  }
  return null;
}

export function installDesktopPointer(): void {
  const inject = (): void => {
    const style = document.createElement('style');
    style.textContent = DRAG_CSS;
    document.head.appendChild(style);
  };
  if (document.head) inject();
  else document.addEventListener('DOMContentLoaded', inject, { once: true });

  // The ghost thumbnail and the "drag this link" cursor, both at the source.
  document.addEventListener('dragstart', (event) => event.preventDefault(), true);

  let drag: {
    target: ScrollTarget;
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
    moved: boolean;
  } | null = null;

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || event.pointerType === 'touch') return;
      const origin = event.target;
      // Text fields own their drags, and the video owns every gesture inside
      // the player (its scrubber is a pan target, not a scroller).
      if (origin instanceof Element && origin.closest('input, textarea, [contenteditable="true"], video')) {
        return;
      }
      const target = scrollerFor(origin);
      if (!target) return;
      drag = {
        target,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: target.el.scrollLeft,
        startTop: target.el.scrollTop,
        moved: false,
      };
    },
    true
  );

  document.addEventListener(
    'pointermove',
    (event) => {
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) {
        return;
      }
      drag.moved = true;
      if (drag.target.axis === 'x') drag.target.el.scrollLeft = drag.startLeft - dx;
      else drag.target.el.scrollTop = drag.startTop - dy;
    },
    true
  );

  const finish = (): boolean => {
    const moved = drag?.moved === true;
    drag = null;
    return moved;
  };

  document.addEventListener(
    'pointerup',
    () => {
      if (!drag) return;
      if (!finish()) return;
      /**
       * A DRAG IS NOT A TAP. Releasing over a poster after scrolling the rail
       * would otherwise open that show, which is the one way this feature could
       * be actively annoying. Swallowed once, in the capture phase, so the
       * pressable never sees it.
       */
      const swallow = (click: Event): void => {
        click.preventDefault();
        click.stopPropagation();
      };
      document.addEventListener('click', swallow, { capture: true, once: true });
      // If no click follows (released outside the element), do not leave the
      // listener armed to eat the viewer's NEXT real tap.
      setTimeout(() => document.removeEventListener('click', swallow, true), 300);
    },
    true
  );

  document.addEventListener('pointercancel', () => finish(), true);
}
