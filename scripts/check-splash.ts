/**
 * The launch animation is an Android AnimatedVectorDrawable. Every rule it has
 * to obey is invisible in code review and expensive to see on a device — you
 * need an installed APK, an Android 12+ phone and a cold start to notice — so
 * they are asserted here instead.
 *
 * THE FOUR REPORTS THIS PINS
 *
 *   1. "THE CIRCLE CUTS PART OF THE LOGO." Android masks the splash icon to a
 *      centred circle 2/3 the width of the drawable; everything outside it is
 *      not drawn. The artwork's furthest ink was 321 units from centre against
 *      a 233-unit radius — 51.5% of the sampled outline outside the mask — so
 *      the M's tips were missing. The fix is `logo_fit` (scale 0.68); the
 *      check SAMPLES THE ACTUAL CUBIC PATHS and applies that scale, and also
 *      proves the old geometry fails it.
 *
 *   2. "IT'S ZOOMED IN." The AVD ran 1400ms under `windowSplashScreenAnimation
 *      Duration="1500"`, past Android's ~1000ms budget, so it was stopped at an
 *      arbitrary frame in the middle of the settle. The intro must FINISH
 *      inside the budget.
 *
 *   3. "THE LOGO IS CUT" ALSO MEANT HALF-DRAWN. The drawable's static values
 *      were the FIRST frame (`fillAlpha=0`, `trimPathEnd=0`), and Android may
 *      skip the animation entirely when the app is ready early — showing a
 *      blank icon area or a bare sliver of outline. The static state must be
 *      the FINISHED logo, and the outline's visibility during the intro has to
 *      be restored by a hold animator rather than by its static value.
 *
 *   4. "IT SITS STILL FOR 4-5 SECONDS." The intro is one-shot, so a slow cold
 *      start froze it on its last frame until JS hid the splash. The AVD must
 *      carry an infinitely repeating idle animation that begins exactly where
 *      the intro ends — the native loading indicator, with no in-app overlay and
 *      no second hand-off. (25 Nov: it is a rim-light halo, not a scale/fill
 *      pulse — see rule 5. 5 Dec: that halo now LAPS the contour, and the hide
 *      waits `SPLASH.idleMs` past the intro so the lap is actually seen.)
 *
 *   5. "THE STROKE ANIMATION IS A BLINK, AND THE BREATHING LOOKS WRONG." Two
 *      separate faults, both pinned below. The draw was 680ms and then a 2.5%
 *      SCALE pulse took over, which on a mark this dense reads as jitter; the
 *      idle is a thin rim light now and the artwork never moves at rest. And the
 *      splash was hidden the moment fonts+settings were ready, so on a fast
 *      phone the native exit fade covered a half-drawn mark — the intro is
 *      960ms now, and nothing may hide the splash before it has elapsed.
 *
 *   6. "THE LOADING LIGHT IS TOO THIN AND TOO FAST." The idle rim was a
 *      4.5-unit comet — under one pixel on a 168 dp icon — doing a circuit of
 *      the contour every 1600 ms, which reads as a racing car. The idle is two
 *      layers on one contour now (a sharp 8-unit rim over a 24-unit halo) and a
 *      circuit takes 2600 ms. Pinned: the halo must be at least 2.5x the rim,
 *      its spill must stay inside the mask, and the lap must not be faster than
 *      2200 ms.
 *
 * Offline: reads the XML/TS/JS files, samples the vector paths, no device.
 * Run with:  npx tsx scripts/check-splash.ts
 */

import { SPLASH } from '../lib/ui/splash';

// Declared rather than imported from 'node:*': this project carries no
// @types/node, and the other source-reading checks do exactly this.
declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');

declare const process: { cwd(): string; exit(code: number): never };

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(`${ROOT}/${rel}`, 'utf8');

let failures = 0;
function check(name: string, pass: boolean, detail = '') {
  if (pass) {
    console.log(`  pass  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` \u2014 ${detail}` : ''}`);
  }
}

const attr = (src: string, name: string): string | undefined =>
  new RegExp(`android:${name}="([^"]*)"`).exec(src)?.[1];

/** Every `<objectAnimator …/>` block in an animator file. */
function animators(rel: string): string[] {
  const src = read(rel);
  const out: string[] = [];
  const re = /<objectAnimator\b([\s\S]*?)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

const numeric = (src: string, name: string, fallback = 0): number => {
  const v = attr(src, name);
  if (v == null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const DRAWABLE = 'Logo/ic_miori_logo.xml';
const AVD = 'Logo/avd_miori_logo.xml';
// Order matters: the stroke file comes first, so the lap rules below read the
// rim's own trims rather than the halo's copy of them. The glow file is last on
// purpose — it must travel with the rim, never instead of it.
const ANIMATOR_FILES = [
  'Logo/miori_stroke.xml',
  'Logo/miori_fill.xml',
  'Logo/miori_scale.xml',
  'Logo/miori_glow.xml',
];

const drawable = read(DRAWABLE);
const avd = read(AVD);

// ===========================================================================
// 1. The drawing is the artwork, inside the mask, grown from its own centre
// ===========================================================================
console.log('\n[native splash geometry]');

/** Sample every cubic in the path and return the ink's bounding box. */
function sampleInk(pathData: string) {
  const toks = pathData.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const points: [number, number][] = [];
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  const num = () => Number(toks[i++]);
  const step = 0.02;
  const cubic = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    for (let t = 0; t <= 1; t += step) {
      const u = 1 - t;
      points.push([
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
      ]);
    }
  };
  while (i < toks.length) {
    const tok = toks[i];
    if (/[A-Za-z]/.test(tok)) {
      cmd = tok;
      i++;
      continue;
    }
    if (cmd === 'M') {
      cx = num();
      cy = num();
      points.push([cx, cy]);
      cmd = 'L';
    } else if (cmd === 'L') {
      cx = num();
      cy = num();
      points.push([cx, cy]);
    } else if (cmd === 'C') {
      const x1 = num();
      const y1 = num();
      const x2 = num();
      const y2 = num();
      const x3 = num();
      const y3 = num();
      cubic(cx, cy, x1, y1, x2, y2, x3, y3);
      cx = x3;
      cy = y3;
    } else {
      i++;
    }
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxR = 0;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    maxR = Math.max(maxR, Math.hypot(x - 350, y - 350));
  }
  return { points: points.length, minX, maxX, minY, maxY, maxR };
}

const pathData = /android:pathData="([^"]+)"/.exec(drawable)?.[1] ?? '';
const ink = sampleInk(pathData);

/** Android's visible circle: 2/3 of the icon area, i.e. radius = 1/3 of 700. */
const MASK_RADIUS = 700 / 3;
/**
 * The largest scale any animator asks the group for, READ FROM THE ANIMATORS.
 *
 * This used to be a constant (1.025, the old breathing pulse), which meant the
 * mask rule was checked against a number written in this file rather than
 * against what the drawable actually does — and when the pulse was removed the
 * constant would have kept the rule green for an animation that no longer
 * existed. Deriving it makes the rule follow the artwork: re-introduce a bigger
 * idle zoom and this fails with it.
 */
const PEAK_SCALE = Math.max(
  1,
  ...ANIMATOR_FILES.flatMap((file) =>
    animators(file)
      .filter((block) => /^scale[XY]$/.test(attr(block, 'propertyName') ?? ''))
      .map((block) => numeric(block, 'valueTo', 1))
  )
);

const fitBlock = /android:name="logo_fit"[\s\S]{0,500}?android:scaleX="([\d.]+)"/.exec(drawable);
const fit = fitBlock ? Number(fitBlock[1]) : NaN;

check('the drawable has a fit group around the artwork', Number.isFinite(fit), `fit=${fit}`);
check(
  'the artwork fits inside the 2/3 circle at the animators’ own peak scale',
  ink.maxR * fit * PEAK_SCALE <= MASK_RADIUS,
  `furthest ink ${(ink.maxR * fit * PEAK_SCALE).toFixed(1)} vs mask radius ${MASK_RADIUS.toFixed(
    1
  )} at peak ${PEAK_SCALE}`
);
check(
  'the fit is not needlessly small — it fills at least 80% of the circle',
  ink.maxR * fit >= MASK_RADIUS * 0.8,
  `${((ink.maxR * fit) / MASK_RADIUS * 100).toFixed(0)}% of the radius`
);
// MUTATION: the shipped geometry, with no fit group at all. This is what the
// device saw, and it must fail the rule above — otherwise that rule is vacuous.
check(
  'the mutation (no fit group) puts over half the ink outside the mask — so this check can fail',
  ink.maxR > MASK_RADIUS && ink.maxR / MASK_RADIUS > 1.3,
  `unscaled ink ${ink.maxR.toFixed(1)} vs ${MASK_RADIUS.toFixed(1)}`
);

{
  // The zoom must grow from the logo's own centre, or the settle drifts the
  // artwork sideways and the fit margin is spent on one side only.
  const group = /android:name="logo_group"[\s\S]{0,600}?android:pivotX="([\d.]+)"[\s\S]{0,200}?android:pivotY="([\d.]+)"/.exec(drawable);
  const pivotX = group ? Number(group[1]) : NaN;
  const pivotY = group ? Number(group[2]) : NaN;
  const bboxCx = (ink.minX + ink.maxX) / 2;
  const bboxCy = (ink.minY + ink.maxY) / 2;
  check(
    'the animated group pivots on the artwork’s own centre',
    Number.isFinite(pivotX) && Math.abs(pivotX - bboxCx) < 3 && Math.abs(pivotY - bboxCy) < 3,
    `pivot ${pivotX},${pivotY} vs bbox centre ${bboxCx.toFixed(1)},${bboxCy.toFixed(1)}`
  );
  check(
    'the fit group also pivots on the centre, so scaling cannot shift the mark',
    /android:name="logo_fit"[\s\S]{0,300}?android:pivotX="350"[\s\S]{0,120}?android:pivotY="350"/.test(drawable)
  );
}

// ===========================================================================
// 2. The static state is the FINISHED logo
// ===========================================================================
// Android can skip the animation when the app is ready early; it can also stop
// it at any frame. Whatever is not animated away must therefore be correct.
console.log('\n[native splash static state]');

/**
 * The attributes of ONE named path.
 *
 * The drawable carries the contour TWICE now — the sharp rim (`logo_stroke`) and
 * the wide faint halo (`logo_glow`) — so "the first strokeAlpha in the file" is
 * no longer the outline's. Every rule about the finished mark must name its path.
 */
const pathAttrs = (name: string) => {
  const start = drawable.indexOf(`android:name="${name}"`);
  const end = start < 0 ? start : drawable.indexOf('/>', start);
  return start < 0 || end < 0 ? '' : drawable.slice(start, end);
};
const strokeAttrs = pathAttrs('logo_stroke');
const fillAttrs = pathAttrs('logo_fill');

check('the fill is visible without animation', attr(fillAttrs, 'fillAlpha') === '1', attr(fillAttrs, 'fillAlpha'));
check(
  'the outline is GONE without animation (the finished logo has no outline)',
  attr(strokeAttrs, 'strokeAlpha') === '0',
  attr(strokeAttrs, 'strokeAlpha')
);
check(
  'the outline path is fully trimmed without animation',
  attr(strokeAttrs, 'trimPathEnd') === '1',
  attr(strokeAttrs, 'trimPathEnd')
);
check(
  'the group sits at its final scale without animation',
  /android:scaleX="1"/.test(drawable) && /android:scaleY="1"/.test(drawable)
);
check(
  'the mutation (first-frame statics) is gone — it rendered a blank icon when the animation was skipped',
  !/android:fillAlpha="0"/.test(drawable) && !/android:trimPathEnd="0"/.test(drawable)
);

// ===========================================================================
// 3. The intro finishes inside Android's budget, and the metadata agrees
// ===========================================================================
console.log('\n[native splash timing]');

const all = ANIMATOR_FILES.flatMap((file) => animators(file).map((block) => ({ file, block })));
const looping = all.filter(({ block }) => attr(block, 'repeatCount') === '-1');
const intro = all.filter(({ block }) => attr(block, 'repeatCount') !== '-1');
const introEnd = Math.max(
  ...intro.map(({ block }) => numeric(block, 'startOffset') + numeric(block, 'duration'))
);

check('the intro has real animators', intro.length >= 4, `${intro.length} one-shot animators`);
check(
  'the intro ends inside Android’s ~1000ms splash-animation budget',
  introEnd <= 1000,
  `${introEnd}ms`
);
check(
  'the intro length matches SPLASH.nativeAnimationMs',
  introEnd === SPLASH.nativeAnimationMs,
  `AVD ${introEnd}ms vs SPLASH ${SPLASH.nativeAnimationMs}ms`
);

// ⚠️ THE SHAPE OF THE INTRO, NOT ONLY ITS LENGTH. A splash can be 900ms and
// still look like a slideshow: the old one drew the outline to completion and
// only then faded the fill in. The choreography is one move — the silver rises
// under a pen that is still travelling, and the stroke thins as it goes.
{
  const oneShot = (file: string, property: string) =>
    animators(file).filter(
      (block) => attr(block, 'propertyName') === property && attr(block, 'repeatCount') !== '-1'
    );
  const span = (block: string) => numeric(block, 'startOffset') + numeric(block, 'duration');

  // THE DRAW, not the later retract: both are one-shot `trimPathEnd` animators
  // now (the retract turns the finished outline into the lap's stub), and only
  // the one that ends at 1 is the pen.
  const drawEnd = Math.max(
    ...oneShot('Logo/miori_stroke.xml', 'trimPathEnd')
      .filter((block) => attr(block, 'valueTo') === '1')
      .map(span)
  );
  const fillBlocks = oneShot('Logo/miori_fill.xml', 'fillAlpha');
  const fillStart = Math.min(...fillBlocks.map((block) => numeric(block, 'startOffset')));

  check(
    'the silver starts rising while the outline is still drawing',
    fillStart < drawEnd,
    `fill @${fillStart}ms vs draw ends @${drawEnd}ms — two sequential moves read as a slideshow`
  );
  check(
    '…and finishes after the draw, so the fill is not a flash under the pen',
    Math.max(...fillBlocks.map(span)) >= drawEnd
  );

  const taper = oneShot('Logo/miori_stroke.xml', 'strokeWidth')[0] ?? '';
  check(
    'the stroke thins as it draws: a pen lifting, not a bar filling',
    numeric(taper, 'valueFrom') > numeric(taper, 'valueTo'),
    `width ${attr(taper, 'valueFrom')} -> ${attr(taper, 'valueTo')}`
  );

  const spin = oneShot('Logo/miori_scale.xml', 'rotation')[0] ?? '';
  check(
    'the mark lands level: the unfurl ends at rotation 0',
    attr(spin, 'valueTo') === '0' && Math.abs(numeric(spin, 'valueFrom')) > 0,
    'a rotation that does not settle at 0 leaves the logo crooked'
  );
  check(
    'the settle ends at exactly 1:1, so nothing is left scaled or tilted',
    oneShot('Logo/miori_scale.xml', 'scaleX').every((block) => numeric(block, 'valueTo', 0) === 1) &&
      oneShot('Logo/miori_scale.xml', 'scaleY').every((block) => numeric(block, 'valueTo', 0) === 1)
  );
}
{
  const plugin = read('plugins/withSplashAnimation.js');
  const declared = /ANIMATION_DURATION_MS\s*=\s*'(\d+)'/.exec(plugin)?.[1];
  check(
    'the plugin hands Android the intro’s real length as windowSplashScreenAnimationDuration',
    declared === String(SPLASH.nativeAnimationMs),
    `plugin ${declared} vs ${SPLASH.nativeAnimationMs}`
  );
  check(
    'the plugin copies every file the AVD references into the generated project',
    ['ic_miori_logo.xml', 'miori_fill.xml', 'miori_scale.xml', 'miori_stroke.xml', 'miori_glow.xml'].every(
      (f) =>
      plugin.includes(f)
    )
  );
}
check(
  'the AVD plays every animator it was built for',
  /@drawable\/ic_miori_logo/.test(avd) &&
    ['logo_stroke', 'logo_fill', 'logo_group'].every((name) =>
      new RegExp(`android:name="${name}"`).test(avd)
    ) &&
    ['miori_stroke', 'miori_fill', 'miori_scale'].every((file) =>
      avd.includes(`@animator/${file}`)
    )
);
// The outline must be visible while it draws. Its static alpha is 0 (finished
// state), so without a hold animator the draw happens on an invisible stroke.
{
  const holds = animators('Logo/miori_stroke.xml').filter(
    (b) =>
      attr(b, 'propertyName') === 'strokeAlpha' &&
      attr(b, 'valueFrom') === '1' &&
      attr(b, 'valueTo') === '1'
  );
  check('a hold animator restores the outline’s visibility during the intro', holds.length === 1);
}

// ===========================================================================
// 4. It never freezes: an idle loop starts exactly where the intro ends
// ===========================================================================
console.log('\n[native splash idle loop]');

// THE IDLE IS A RIM LIGHT, NOT A PULSE OF THE ARTWORK. The reported fault was
// the old breathing: a 2.5% scale bump on a mark this dense reads as jitter, and
// dimming the fill to 78% made the logo itself look like it was flickering. Both
// are gone. What loops is the OUTLINE's alpha — a thin halo around a mark that
// never changes brightness and never moves.
/**
 * Properties that belong to the ARTWORK: its fill brightness, and the group's
 * position/scale. Every other property a loop can reach here is the rim's own
 * (its alpha, its trim) — the outline is a light over the mark, not the mark.
 */
const ARTWORK_PROPERTIES = new Set([
  'fillAlpha',
  'scaleX',
  'scaleY',
  'rotation',
  'translateX',
  'translateY',
]);
const loopTargetsArtwork = ({ block }: { file: string; block: string }) =>
  ARTWORK_PROPERTIES.has(attr(block, 'propertyName') ?? '');

check(
  'there is an infinitely repeating idle animation',
  looping.length >= 1,
  `${looping.length} looping animators`
);
check(
  'the idle loop begins exactly where the intro ends — no jump at the seam',
  looping.every(({ block }) => numeric(block, 'startOffset') === introEnd),
  looping.map(({ file, block }) => `${file}@${numeric(block, 'startOffset')}`).join(' ')
);
// ⚠️ THE REPEAT MODE IS PER PROPERTY, NOT PER FILE (5 Dec). The brightness
// breath is a reverse loop (a restart would snap from 0.7 back to 0.35 every
// cycle). The lap MUST restart: a reversed lap travels backwards every other
// pass, which reads as a stutter rather than as progress.
const isLap = (block: string) => /^trimPath(Start|End)$/.test(attr(block, 'propertyName') ?? '');
check(
  'each idle loop repeats the way its property needs (breath reverses, lap restarts)',
  looping.every(({ block }) => attr(block, 'repeatMode') === (isLap(block) ? 'restart' : 'reverse')),
  looping.map(({ block }) => `${attr(block, 'propertyName')}:${attr(block, 'repeatMode')}`).join(' ')
);
check(
  'the artwork itself never moves at rest: no loop targets the fill or the group (the rim may lap)',
  looping.every((entry) => !loopTargetsArtwork(entry)),
  looping.map(({ file, block }) => `${file}:${attr(block, 'propertyName')}`).join(' ')
);
check(
  'MUTATION: the old fill-dim / scale pulse would FAIL that rule',
  loopTargetsArtwork({
    file: 'Logo/miori_fill.xml',
    block: 'android:propertyName="fillAlpha" android:repeatCount="-1"',
  }) &&
    loopTargetsArtwork({
      file: 'Logo/miori_scale.xml',
      block: 'android:propertyName="scaleX" android:repeatCount="-1"',
    })
);
check(
  'the halo stays a halo: a shallow band, never off and never a flash',
  looping
    .filter(({ block }) => attr(block, 'propertyName') === 'strokeAlpha')
    .every(({ block }) => {
      const from = numeric(block, 'valueFrom', 0);
      const to = numeric(block, 'valueTo', 1);
      return Math.min(from, to) >= 0.2 && Math.max(from, to) <= 0.75;
    }),
  looping
    .filter(({ block }) => attr(block, 'propertyName') === 'strokeAlpha')
    .map(({ block }) => `${attr(block, 'valueFrom')}->${attr(block, 'valueTo')}`)
    .join(' ')
);

// ═══ 5 DEC: THE IDLE IS A LAP, NOT A GLOW ═══
//
// "After the fill there is no animation on the logo, it just sits there." The
// halo alone was true but too quiet to read as work. The rim now tightens into
// a short bright segment that travels the (closed) contour forever, which is
// cheap, seamless at the path's own seam, and — the load-bearing part — does not
// touch the artwork's position, scale or fill, so the 25 Nov "breathing looks
// wrong" verdict still holds.
{
  const laps = looping.filter(({ block }) => isLap(block));
  const lapStart = laps.find(({ block }) => attr(block, 'propertyName') === 'trimPathStart');
  const lapEnd = laps.find(({ block }) => attr(block, 'propertyName') === 'trimPathEnd');
  const lapMs = lapStart ? numeric(lapStart.block, 'duration') : 0;
  const head = lapEnd ? numeric(lapEnd.block, 'valueFrom', 0) : 0;
  const tail = lapStart ? numeric(lapStart.block, 'valueFrom', 0) : 0;
  check(
    'the idle is a LAP: both trims travel together, so a segment moves instead of the whole rim glowing',
    !!lapStart &&
      !!lapEnd &&
      lapStart.file === lapEnd.file &&
      numeric(lapEnd.block, 'duration') === lapMs,
    'one trim alone is either a static glow or a line that erases itself'
  );
  check(
    '…the comet is a visible segment, not a hairline (5-30% of the contour)',
    head - tail >= 0.05 && head - tail <= 0.3,
    `${((head - tail) * 100).toFixed(0)}% of the path`
  );
  check(
    '…both trims restart together, so the seam cannot drift',
    !!lapStart &&
      !!lapEnd &&
      attr(lapStart.block, 'repeatMode') === 'restart' &&
      attr(lapEnd.block, 'repeatMode') === 'restart' &&
      numeric(lapStart.block, 'startOffset') === numeric(lapEnd.block, 'startOffset')
  );
  // The retract hands the intro's full outline over to the lap's stub. Without
  // it the rim snaps from the finished contour to a short arc on one frame.
  const retracts = animators('Logo/miori_stroke.xml')
    .filter((b) => attr(b, 'propertyName') === 'trimPathEnd' && attr(b, 'repeatCount') !== '-1')
    .sort((a, b) => numeric(a, 'startOffset') - numeric(b, 'startOffset'));
  const lastRetract = retracts[retracts.length - 1] ?? '';
  check(
    'the rim RETRACTS into the lap: the last trim settles exactly where the lap begins',
    !!lapEnd && attr(lastRetract, 'valueTo') === attr(lapEnd.block, 'valueFrom'),
    `${attr(lastRetract, 'valueTo')} vs ${lapEnd ? attr(lapEnd.block, 'valueFrom') : '-'}`
  );
}
// ═══ 9 DEC: THE IDLE IS A BEAM, NOT A RACING HAIRLINE ═══
//
// "The stroke fill looks good, but the loading one is too thin and so fast it is
// a racing car around the border." Weight and speed are two separate rules: a
// light with body reads as calm, and no light reads as calm while a hairline
// finishes a circuit of a dense contour in a second and a half.
console.log('\n[native splash idle weight]');
{
  const strokeWidthOf = (name: string) =>
    Number(
      new RegExp(`android:name="${name}"[\\s\\S]{0,400}?android:strokeWidth="([\\d.]+)"`).exec(
        drawable
      )?.[1]
    );
  const core = strokeWidthOf('logo_stroke');
  const glow = strokeWidthOf('logo_glow');
  check(
    'the idle light carries a soft halo layer on the same contour',
    Number.isFinite(glow),
    `glow=${glow}`
  );
  check(
    '…the halo is much wider than the sharp rim, so the travelling light has body',
    glow >= core * 2.5,
    `glow ${glow} vs rim ${core}`
  );
  check(
    '…the halo’s own spill still fits inside the circular mask',
    ink.maxR * fit + (glow * fit) / 2 <= MASK_RADIUS,
    `${(ink.maxR * fit + (glow * fit) / 2).toFixed(1)} vs mask radius ${MASK_RADIUS.toFixed(1)}`
  );
  check(
    '…and it is invisible without animation, so a skipped run shows the plain mark',
    /android:name="logo_glow"[\s\S]{0,400}?android:strokeAlpha="0"/.test(drawable)
  );
  const glowLoops = animators('Logo/miori_glow.xml').filter((b) => attr(b, 'repeatCount') === '-1');
  const lapMs = Math.max(...glowLoops.map((b) => numeric(b, 'duration')));
  const rimEnd = animators('Logo/miori_stroke.xml').find(
    (b) => attr(b, 'propertyName') === 'trimPathEnd' && attr(b, 'repeatCount') === '-1'
  );
  check(
    'the halo travels the SAME window as the rim, starting on the intro’s last frame',
    ['trimPathStart', 'trimPathEnd'].every((prop) =>
      glowLoops.some(
        (b) =>
          attr(b, 'propertyName') === prop &&
          numeric(b, 'startOffset') === SPLASH.nativeAnimationMs &&
          numeric(b, 'duration') === lapMs
      )
    )
  );
  check(
    '…same segment length as the rim, or the halo would trail behind the head',
    !!rimEnd &&
      glowLoops
        .filter((b) => attr(b, 'propertyName') === 'trimPathEnd')
        .every(
          (b) =>
            numeric(b, 'valueFrom') === numeric(rimEnd, 'valueFrom') &&
            numeric(b, 'valueTo') === numeric(rimEnd, 'valueTo')
        )
  );
  check(
    '…and the lap is SLOW: a light that circles the border faster than 2.2s reads as a racing car',
    lapMs >= 2200,
    `${lapMs}ms per circuit`
  );
  check(
    'the AVD plays the halo it was built for',
    /android:name="logo_glow"/.test(avd) && avd.includes('@animator/miori_glow')
  );
}
{
  // The seam, not just its position: the loop's first frame must be the value
  // the settle left behind, or the halo snaps brighter/darker as it starts.
  const settles = animators('Logo/miori_stroke.xml')
    .filter((b) => attr(b, 'propertyName') === 'strokeAlpha' && attr(b, 'repeatCount') !== '-1')
    .sort((a, b) => numeric(a, 'startOffset') - numeric(b, 'startOffset'));
  const lastSettle = settles[settles.length - 1] ?? '';
  // THE ALPHA LOOP, specifically: the first looping animator in the file is the
  // lap's `trimPathStart` now, and its `valueFrom` is a trim fraction, not an
  // opacity.
  const halo =
    animators('Logo/miori_stroke.xml').find(
      (b) => attr(b, 'repeatCount') === '-1' && attr(b, 'propertyName') === 'strokeAlpha'
    ) ?? '';
  check(
    'the halo begins on the value the intro ended at — no brightness jump',
    attr(lastSettle, 'valueTo') === attr(halo, 'valueFrom'),
    `${attr(lastSettle, 'valueTo')} vs ${attr(halo, 'valueFrom')}`
  );
}

// ===========================================================================
// 5. Expo Go has no say in any of this — and must not have to print a warning
// ===========================================================================
//
// `expo-splash-screen`'s own `setOptions` is a hard no-op in Expo Go and warns on
// every launch ("'Splashscreen.setOptions' cannot be used in Expo Go. To
// customize the splash screen, you can use development builds."). Expo Go draws
// its own splash regardless, so the call is guarded instead — the AVD and the
// exit duration only mean anything in a real build, where the call still runs.
console.log('\n[Expo Go guard]');
{
  const layout = read('app/_layout.tsx');
  const GUARD = /if \(!isRunningInExpoGo\(\)\)\s*\{[\s\S]{0,160}?SplashScreen\.setOptions/;
  check('the splash options call is guarded against Expo Go', GUARD.test(layout));
  check(
    '…and the guard uses the SDK predicate, not a platform guess',
    /import \{[^}]*isRunningInExpoGo[^}]*\} from 'expo'/.test(layout)
  );
  // The predicate must be able to tell the old shape from the new one, or the
  // check above is decoration.
  const UNGUARDED = '\nSplashScreen.setOptions({ duration: SPLASH.nativeExitMs });';
  check('MUTATION: the old unguarded call would FAIL the guard check', !GUARD.test(UNGUARDED));
}

// ===========================================================================
// 6. A FAST JS START MUST NOT CUT THE INTRO
// ===========================================================================
// The system never truncated this animation — WE did. `hideAsync` ran the moment
// fonts and settings were ready (~300ms on a fast phone), and the native exit
// fade covered a mark that was a third drawn. The intro is 960ms, so the hide
// has to wait out whatever is left of it.
console.log('\n[the intro cannot be truncated]');
{
  const layout = read('app/_layout.tsx');
  check(
    'the splash is not hidden before the intro has finished',
    /SPLASH\.nativeAnimationMs\s*\+\s*SPLASH\.idleMs\s*-\s*\(Date\.now\(\)\s*-\s*LAUNCH_AT\)/.test(
      layout
    ),
    'hiding on readiness alone started the exit fade over a half-drawn mark, and hiding exactly at the intro\'s end never showed the idle at all'
  );
  check(
    '…and the idle it waits for is a real beat, not a frame',
    SPLASH.idleMs >= 400 && SPLASH.idleMs < SPLASH.nativeAnimationMs,
    `${SPLASH.idleMs}ms`
  );
  check(
    '…measured from a timestamp captured at module scope, not a re-render',
    /const LAUNCH_AT = Date\.now\(\);/.test(layout)
  );
  check(
    '…and only on Android, where the animated icon exists',
    /Platform\.OS !== 'android'/.test(layout) && /isRunningInExpoGo\(\)/.test(layout),
    'Expo Go plays no AVD and iOS has no animated icon — holding those is a bare delay'
  );
  // The rule has to be able to fail: the old effect, verbatim.
  const OLD = "useEffect(() => {\n  if (!fontsReady || !settingsReady) return;\n  if (Platform.OS === 'web') return;\n  void SplashScreen.hideAsync();\n}, [fontsReady, settingsReady]);";
  check(
    'MUTATION: the old hide-on-ready effect would FAIL the rule',
    !/SPLASH\.nativeAnimationMs\s*\+\s*SPLASH\.idleMs\s*-\s*\(Date\.now\(\)\s*-\s*LAUNCH_AT\)/.test(
      OLD
    )
  );
}

console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed — the splash logo is complete inside Android’s circular mask, finishes inside the animation budget, shows the finished mark when the animation is skipped, draws and fills as one move, breathes with a rim light instead of pulsing the artwork, is never cut by a fast JS start, its idle is a slow beam with body instead of a racing hairline, and Expo Go is not asked to customise a screen it cannot\n'
);
process.exit(failures ? 1 : 0);
