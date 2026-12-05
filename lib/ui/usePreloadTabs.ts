// Build the search tab's view tree during idle, so tapping it is a z-index
// change and nothing else.
//
// THE PROBLEM THIS SOLVES. React commits BEFORE the navigator animates. A tab
// screen that has never been rendered has to be rendered first, and that render
// runs to completion before the switch animation gets a frame — so the sequence
// on a cold tab is:
//
//   tap → [React builds the whole screen] → slide starts → done
//
// and the bracket is dead time the user reads as the app hanging. There is no
// way to start the animation earlier: the scene has to exist before there is
// anything to animate. The only fix is for it to already exist.
//
// ONE TAB, NOT THREE, AND THAT IS THE CHANGE (29 Nov). Explore and schedule
// were preloaded here too, and a preload is a MOUNT: a mount is the screen plus
// whatever the screen fetches on it. Explore fetches its curated sections and
// its default grid; schedule fetches its week. So building those trees in the
// idle window spent their AniList requests before the user had opened them —
// exactly the mistake the launch warm-up in `lib/query/prefetch.ts` was deleted
// for, and part of why a cold start could spend three requests on three screens
// nobody had tapped. They mount on tap now and show their own skeleton.
//
// Search is the one tab where a preload is FREE, which is why it is the one
// that stays: it fetches nothing on mount. Its landing state is recent
// searches from disk and a curated set that costs zero AniList requests —
// "nothing is fetched until you actually search" (see `app/(tabs)/search.tsx`).
// Staying free is the whole condition for being in this file.
//
// WHAT `preload` ACTUALLY DOES. `TabRouter` records the route in
// `preloadedRouteKeys`, and `BottomTabView` renders a lazy screen whose key is
// in that list even though it is not focused and has never been visited.
// Nothing more. When the tab is later focused the key moves into `loaded` —
// which only ever accumulates — so the component instance is the same one and
// there is no second mount. Tapping a preloaded tab does not remount anything.
//
// A REAL GAP BEFORE IT, NOT JUST AN IDLE SLOT. `whenIdle` returns the moment
// the event loop drains, and after the home screen mounts the loop drains
// almost immediately — the React render is the synchronous part and it is
// already finished. But it is not the only part: mounting a screen asks the UI
// thread to create, measure and first-paint a whole tree, and none of that is
// on the JS thread, so none of it holds the event loop. Without the gap this
// would mount under a home screen that is still laying out and stack its native
// work on top — a launch that paints cleanly and then stutters, which reads
// worse than one slow frame. See `settleMs` in `whenIdle.ts`.
//
// NOT `freezeOnBlur`. Suspending an unfocused tab's renders makes it cheaper
// in the background and much more expensive at the moment it is tapped, which
// is backwards.
//
// WHY A HOOK CALLED FROM THE HOME SCREEN, RATHER THAN A CHILD OF `<Tabs>`. A
// navigator accepts only `Screen`, `Group` and `Fragment` as direct children
// and throws on anything else, so there is nowhere inside `<Tabs>` to hang a
// component that could reach its navigation object. Home is the initial route,
// so it is mounted before anyone can tap anything.

import { useEffect } from 'react';
import { useNavigation } from 'expo-router';
// Deep import for the same reason `app/(tabs)/_layout.tsx` reaches into the
// package for `BottomTabNavigationOptions`: it is not re-exported from the
// package index, and `useNavigation`'s default generic cannot be relied on to
// name these routes — see the note on `preload` below.
import type { NavigationProp } from 'expo-router/build/react-navigation/core/types';

import { whenIdle } from './whenIdle';

/**
 * QUIET REQUIRED BEFORE THE MOUNT.
 *
 * HALF A SECOND is a judgement, and both sides of it are real. Too short and
 * this lands on top of home's own first paint, which is the one frame the
 * launch is measured by; too long and the tab is still cold for someone who
 * went straight for search — a trade of a stutter for a delay on the tab they
 * asked for. 500ms puts the mount inside the window where the user is still
 * deciding which tab they want.
 */
const SETTLE_MS = 500;

/**
 * The same name as a ParamList, which is the only thing that makes
 * `navigation.preload` callable at all.
 *
 * `useNavigation()` without a generic resolves to
 * `NavigationProp<ReactNavigation.RootParamList>`, and expo-router declares
 * that as `{}` for any project without generated route types — this one has no
 * `.expo/types/router.d.ts`. `keyof {}` is `never`, so `preload`'s
 * `RouteName extends keyof ParamList` resolves to `never` and its rest
 * parameter collapses to `never`, which accepts nothing.
 *
 * The alternative is turning on `experiments.typedRoutes` and letting
 * expo-router generate a real `RootParamList`. That is the better fix and it is
 * not taken here because it re-types the whole app's navigation surface, which
 * is a review of its own and not something to smuggle into a performance
 * change.
 */
type TabsParamList = { search: undefined };

/**
 * `navigation.preload(name)`, with the one thing that stops that expression
 * from compiling spent here instead.
 *
 * `preload`'s rest parameter is a conditional over `RouteName`, so a union of
 * route names distributes into a union of tuple types — and a rest parameter
 * typed as a union of tuples cannot be applied to arguments at all. The cast
 * narrows the parameter back to a single name.
 *
 * Module scope so it is the same function object every render, which keeps it
 * out of the effect's dependency list.
 */
function preloadTab(
  navigation: NavigationProp<TabsParamList>,
  screen: keyof TabsParamList
): void {
  (navigation.preload as (name: keyof TabsParamList) => void)(screen);
}

/**
 * HAS THE USER ALREADY BEEN TO SEARCH?
 *
 * Because they quite possibly got there first, and this cannot know that. Even
 * a single name is fixed when the effect runs, so a user who taps search 150ms
 * after launch — which is exactly what someone who opened this app to look
 * something up does — would otherwise have the one slot spent on a tab that is
 * already mounted and already paid for. Re-reading the navigator costs one
 * array walk.
 *
 * WHY `state.routes` CANNOT ANSWER THIS. `TabRouter` builds one entry per
 * DECLARED route from boot (`getRehydratedState` maps over `routeNames`), so
 * every tab is in `state.routes` before the user has looked at any of them.
 * That list answers "does this tab exist", not "has it been visited".
 *
 * WHY `state.history` CAN. `changeIndex` unshifts a `{type: 'route', key}`
 * entry every time a tab takes focus, so history is the visited set and grows
 * only on real navigation. The comparison is by KEY rather than by name
 * because history stores keys, and a name would first need resolving against
 * the route that owns it.
 *
 * THE `unknown[]` IS DELIBERATE on react-navigation's side — history is
 * declared as "alternative entries", because a drawer puts non-route things in
 * it — so the narrowing below is the honest way to read it rather than a guess
 * about the shape. Anything unrecognised is treated as "not visited", which
 * fails towards mounting a tab we did not need to, the cheap direction.
 */
function alreadyVisited(
  navigation: NavigationProp<TabsParamList>,
  name: keyof TabsParamList
): boolean {
  const state = navigation.getState();
  const route = state.routes.find((r) => r.name === name);
  if (route == null) return false;
  // `history` is optional on the type and genuinely absent before the first
  // focus change is recorded, which is the same answer as "nothing visited".
  return (state.history ?? []).some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { type?: unknown }).type === 'route' &&
      (entry as { key?: unknown }).key === route.key
  );
}

/**
 * Preload the search tab, once, after the launch has settled.
 *
 * Idempotent in effect if not in type: `preload` on an already-preloaded route
 * is a no-op in `TabRouter` — it filters the key out of `preloadedRouteKeys`
 * before re-adding it — and a tab that has since been visited is caught by
 * `alreadyVisited` before the dispatch. The effect is keyed on `navigation`
 * alone, which is stable for the life of the screen, so it does not re-run on a
 * re-render.
 *
 * The cancellation flag is not about `preload` racing anything. A timer left
 * pending by an unmount still fires, and dispatching into a navigator that is
 * going away is what the flag prevents.
 */
export function usePreloadTabs(): void {
  const navigation = useNavigation<NavigationProp<TabsParamList>>();

  useEffect(() => {
    let cancelled = false;

    whenIdle(
      () => {
        if (cancelled) return;
        if (alreadyVisited(navigation, 'search')) return;
        preloadTab(navigation, 'search');
      },
      { settleMs: SETTLE_MS }
    );

    return () => {
      cancelled = true;
    };
  }, [navigation]);
}
