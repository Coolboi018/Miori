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
// THE LAUNCH IS NOT 960ms ANY MORE (1 Dec). The mark recedes into the black and
// the window dissolves into the app: ~1.6s end to end, +0.44s over the 1.16s it
// used to take. That is a composed EXIT, not a longer stall — the arrival still
// lands inside the budget, and what follows it is the splash leaving. The +0.44s
// is the whole price of the effect and it is deliberately no larger: it is paid
// on every launch, including the warm ones. See `dissolveStartMs` and `hideAtMs()`.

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
   * WHERE THE MARK SINKS INTO THE BLACK — the first half of the exit.
   *
   * The exit used to be one motion: `expo-splash-screen` animates the WHOLE
   * splash window's alpha (`SplashScreenManager.kt`), so the logo and the black
   * background left together and the app appeared underneath. What reads better —
   * and what the native API cannot express on its own — is the logo going FIRST,
   * into its own background, and the black going second, into the app:
   *
   *     draw → fill → land → the silver recedes into black → black dissolves into home
   *
   * The AVD does the first half (`fillAlpha` 1 → 0 in `Logo/miori_fill.xml`) and
   * the window's own fade does the second. So this is a NATIVE number with a
   * native poster, not a scripted JS fade — there is still no in-app splash.
   *
   * NO HELD BEAT, AND THAT IS A CORRECTION. The first cut of this held the landed
   * mark for 320ms (960 → 1280) before the sink. It read well and it charged every
   * launch — including the warm ones where the app was ready three times over — an
   * extra third of a second of nothing but animation. The cost is certain and paid
   * by everyone; the benefit is cosmetic, so the pause is gone. The intro's own
   * rim settle (760–960) is the beat: the mark is complete from ~900 and still at
   * full strength when the sink starts 60ms after the intro's last animator ends.
   *
   * THE TOTAL IS ~1.6s (1300 + the 320ms window fade), against ~1.16s before this
   * change. That is the size of the trade: +0.44s of launch, on every launch, to
   * replace a fade over a lit logo with a composed exit.
   *
   * AND THE RIM STAYS. Only the silver fill recedes; the outline's halo keeps
   * breathing (`miori_stroke.xml`), so a device that takes five seconds waits on
   * a thin glowing mark instead of an empty black screen. That halo is the
   * loading state — there is nothing else to show it, and nothing else needs to.
   */
  dissolveStartMs: 1020,
  /** How long the mark takes to sink into the background. */
  dissolveMs: 280,
  /**
   * The native splash's OWN exit fade, handed to `SplashScreen.setOptions` — the
   * SECOND half of the exit.
   *
   * By the time it runs the artwork has already gone (see `dissolveStartMs`), so
   * what fades is the black, into the app. The library default is 400ms; 320 is
   * long enough to read as a dissolve rather than a cut and short enough that a
   * launch is not padded. It is also opted into explicitly (`fade: true`), because
   * the fade is iOS-only and defaults to OFF there — without it iOS cuts.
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
 * THE EARLIEST THE NATIVE WINDOW MAY BE HIDDEN: the intro, then the dissolve.
 *
 * This is the splash's animated life, not a stall. Hiding at
 * `nativeAnimationMs` (what the app did until 1 Dec) fires `hideAsync` exactly as
 * the dissolve is meant to start, so the window's own fade takes over a mark that
 * is still fully lit — the logo and the black leave together and the whole point
 * of the dissolve is lost. Hiding later is not a decision any more: when the app
 * is slower than this, the window simply stays up and the rim keeps breathing
 * until it is ready, which is the loading state.
 *
 * The system's `windowSplashScreenAnimationDuration` stays at
 * `nativeAnimationMs` — that number describes the ICON animation the AVD plays
 * as its intro, and Android uses it to time its own exit if the app is ready
 * first. The dissolve is after it, on the AVD's own timeline, under a window we
 * keep on screen ourselves.
 */
export function hideAtMs(): number {
  return SPLASH.dissolveStartMs + SPLASH.dissolveMs;
}
