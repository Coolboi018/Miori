// Splash timing — the ONE place these numbers live.
//
// Pure data, like `tokens.ts`: the player, the root layout and
// `scripts/check-splash.ts` all read the same constants, so "the splash feels
// slow" is a one-line change here rather than a hunt through an animation, and
// the invariants are assertable instead of hoped for.
//
// ═══════════════════════════════════════════════════════════════════════════
// THE LAUNCH ANIMATION IS NATIVE NOW (22 Nov)
// ═══════════════════════════════════════════════════════════════════════════
// The icon animation is an Android AnimatedVectorDrawable (`Logo/`), played by
// the OS splash window itself: the outline draws as a thinning pen, the silver
// fill rises under it, the mark unfurls a few degrees and lands — then a thin
// rim light breathes until the app is ready. Nothing on the artwork itself
// moves after it lands (the 25 Nov re-choreography: the old breathing SCALE
// read as jitter on a mark this dense). There is no in-app splash overlay; the
// constants below that describe one are the parked timeline of the overlay
// this replaced (still used by `AnimatedSplash.tsx`, which is not mounted).
//
// `nativeAnimationMs` is the load-bearing new number: it must equal the intro
// the AVD actually finishes at, because it is what the plugin gives Android as
// `windowSplashScreenAnimationDuration`. `scripts/check-splash.ts` reads the
// animator XML and asserts all three agree, so the 22 Nov bug — a 1400ms AVD
// under a system budget of ~1000ms, frozen mid-zoom with the fill half-drawn —
// cannot come back silently.
//
// The ARRIVAL is deliberately under a second (960ms). A splash is not doing work
// at this point — fonts and the persisted cache were already read behind the
// native one — so an arrival that takes longer than that is the app telling the
// user it is slow.
//
// THE MARK IS NOT HOLLOWED AT THE END (2 Dec). 1 Dec added a composed exit: the
// fill receded into the black at 1020ms and only then did the window fade into
// the app, ~1.6s a launch. On a device it looks wrong, for a reason no timing
// fixes — the splash fills the mark out of an outline (the good part) and then
// removes the fill again, leaving a white wireframe breathing on black right
// after the arrival. Once the mark is complete, emptying it is a downgrade, not
// an exit. The fill now stays for the whole splash — it is also the waiting
// state, with the rim halo breathing over a COMPLETE mark — the window's own
// fade is the exit, and a launch is ~1.28s, 340ms shorter than the composed
// version cost every time. See `hideAtMs()`.

export const SPLASH = {
  /** The logo's fade-in. Visible motion on purpose: a still frame reads as a hang. */
  fadeMs: 320,
  /** The logo's scale settling. Runs inside `holdMs`, so it never extends the total. */
  enterMs: 560,
  /** First frame → the fade-out begins. */
  holdMs: 620,
  /** The overlay fading away to reveal the app. */
  exitMs: 260,
  /**
   * Reduce motion: no scale travel, but still a REAL fade-in.
   *
   * ⚠️ THIS PATH IS THE ONE LOW-END PHONES ACTUALLY TAKE, and it used to be a
   * still frame. Its logo started at FULL opacity and was then timed to 1 — an
   * animation from 1 to 1 — so the only motion left was the overlay's fade-out
   * 300ms later, which on black reads as a frozen screen. That is the
   * "it's just a static logo" report, and it is not a corner case:
   * `useReducedMotion()` is TRUE whenever the platform's animator duration
   * scale is 0, which Android sets under battery saver as well as under
   * Settings → Accessibility → Remove animations.
   *
   * A fade is not what reduce-motion exists to suppress — travel and zoom are.
   * So the logo fades in from `fromOpacity` here too, and only the scale is
   * dropped.
   */
  reducedFadeMs: 220,
  reducedHoldMs: 300,
  reducedExitMs: 160,
  /**
   * Where the logo scale starts. A visible-but-tasteful settle — 0.92 was so
   * small that on a phone it read as a static image, which is the report this
   * number answers.
   */
  fromScale: 0.86,
  /** Where the logo's opacity starts. 0 = a real fade-in, not a still frame. */
  fromOpacity: 0,
  /**
   * HOW LONG THE ENTRANCE WAITS FOR THE LOGO ITSELF.
   *
   * The timeline used to start on mount, and the logo is a bundled bitmap that
   * is decoded asynchronously — so on a cold start the animation could be most
   * of the way through before the FIRST frame with a logo in it was painted,
   * and the user saw the final state. `AnimatedSplash` therefore arms the
   * timeline on the image's own `onLoad`, and this is the fallback for a decode
   * that never reports: past this the entrance starts anyway, because a late
   * logo appearing mid-fade still looks alive, while a splash that waits on a
   * hung decode looks broken.
   *
   * A CEILING ON WAITING, NOT A DELAY TO SIT THROUGH: a warm decode fires
   * `onLoad` in the same frame the image arrives, so this costs nothing on the
   * common path.
   */
  decodeFallbackMs: 240,
  /**
   * HOW LONG THE NATIVE ICON ANIMATION'S INTRO LASTS, in milliseconds.
   *
   * The longest intro endpoint in `Logo/miori_*xml` (the unfurl lands at 960;
   * the draw at 620 and the fill at 900 before it). Android advises keeping a
   * splash icon animation at or under ~1000ms; anything longer is cut at an
   * arbitrary frame, which is exactly what the previous 1400ms timeline
   * produced — a logo frozen mid-zoom with its silver fill barely half-opaque.
   *
   * The plugin writes this into `windowSplashScreenAnimationDuration`, the
   * AVD's rim-light loop starts where this ends, and `app/_layout.tsx` REFUSES
   * TO HIDE THE SPLASH UNTIL `hideAtMs()` HAS ELAPSED — so the intro is never
   * truncated by a fast JS start (which is why the draw used to look like a
   * flicker on a quick phone: fonts and settings were ready at ~300ms, and the
   * native exit fade covered a half-drawn mark).
   */
  nativeAnimationMs: 960,
  /**
   * THE WHOLE EXIT NOW, handed to `SplashScreen.setOptions`: the window's own
   * alpha fade over the finished mark and its black background together.
   *
   * It became the only exit on 2 Dec, when the AVD's fill sink was removed (see
   * `hideAtMs()`). Before that, half the exit was a native animation inside the
   * icon and this fade only carried away an already-empty background. The library
   * default is 400ms; 320 is long enough to read as a dissolve rather than a cut
   * and short enough that a launch is not padded. It is opted into explicitly
   * (`fade: true`) because the fade is iOS-only and defaults to OFF there —
   * without it iOS cuts.
   */
  nativeExitMs: 320,
  /**
   * A beat between the native fade finishing and the in-app entrance starting.
   * `hideAsync` resolves when the native fade STARTS, not when it ends, so the
   * hand-off is timed off `nativeExitMs` instead — this is the margin that keeps
   * the entrance from beginning on a frame that is still covered.
   */
  handoffGapMs: 60,
  /**
   * ABSOLUTE BACKSTOP, not artwork. If the animation's completion callback never
   * arrives (stalled UI thread, an interrupted animation on a slow device), the
   * overlay is torn down by the root layout anyway. Without this a cold start on
   * a bad phone can leave a black rectangle sitting over a working app — which
   * is exactly what "it gets stuck on my phone" looks like.
   *
   * Must stay well clear of `splashTotalMs()`, or it would cut a healthy fade.
   */
  watchdogMs: 2500,
} as const;

/** How long the overlay is on screen when everything goes to plan. */
export function splashTotalMs(reduced: boolean): number {
  return reduced
    ? SPLASH.reducedFadeMs + SPLASH.reducedHoldMs + SPLASH.reducedExitMs
    : SPLASH.holdMs + SPLASH.exitMs;
}

/**
 * From the native splash starting to fade out to the in-app entrance being
 * allowed to start — the gap the root layout waits out before mounting the
 * overlay. Deliberately NOT part of `splashTotalMs()`: that measures the overlay
 * the user is watching, and this is time spent behind the native one.
 */
export function handoffMs(): number {
  return SPLASH.nativeExitMs + SPLASH.handoffGapMs;
}

/**
 * THE EARLIEST THE NATIVE WINDOW MAY BE HIDDEN: the end of the intro, and
 * nothing after it.
 *
 * 1–2 Dec had a second phase here. The AVD faded the fill to 0 at
 * `dissolveStartMs` so the logo would leave before its background, and the window
 * could not be hidden until that finished — ~1.6s a launch. It was removed
 * because of what it actually looked like: the splash filled the mark out of an
 * outline and then took the fill away, leaving a hollow white wireframe
 * breathing on black for the rest of the wait. That is not a composed exit, it
 * is the logo coming undone right after it arrived.
 *
 * So the mark stays FILLED for the rest of the splash — which also makes it the
 * waiting state a slow launch gets: the rim halo breathes over a complete logo,
 * not over its outline — and the exit is the window's `nativeExitMs` fade, over
 * the logo and its background together, the way Android draws it by default.
 *
 * The system's `windowSplashScreenAnimationDuration` is the same number: it
 * describes the ICON animation, and Android uses it to time its own exit if the
 * app is ready first. When the app is slower than this the window simply stays
 * up and the halo keeps breathing until it is ready.
 */
export function hideAtMs(): number {
  return SPLASH.nativeAnimationMs;
}
