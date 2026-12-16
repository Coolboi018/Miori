// Multi-step manifest flows.
//
// Until now a manifest could make ONE request per job: `episodes.url` fetched a
// page and `resolve.url` fetched the stream. Every real site that needs a
// search, a page scrape, then an API call had to become compiled code — which
// meant a new APK for a source that is only data.
//
// A `steps` list is that chain in the manifest: each step fetches one URL, takes
// one value out of the answer (a JSON path, a regex group, or the whole body),
// and can save it under a name. Later steps and the final `stream` spec use that
// name with `{name}`. Nothing here runs remote code: the tools are the same
// compiled-in `json-path` and regex helpers the single-request path already
// uses, so a steps-only source needs no new build.

import { fetchText } from '../fetch';
import { base64UrlToBytes, jsonPath, regexExtract, renderTemplate, utf8Decode } from '../tools';

export interface ManifestStep {
  url: string;
  headers?: Record<string, string>;
  /** JSON path into this step's body; the value is saved under `save`. */
  jsonPath?: string;
  /** Regex over this step's body. `$1` in the pattern is the value. */
  regex?: string;
  /** Name later steps and the final `stream` use as `{name}`. */
  save?: string;
  /** This body is a JSON string with escaped HTML (`\"`, `\/`). Undo that
   *  before `regex`/`html` read it. The JSON itself is still parsed first. */
  unescape?: boolean;
  /** Pick one row out of many by name similarity. `regex` is then the ROW
   *  pattern (all matches), searched in the extracted body / jsonPath value. */
  closest?: ManifestClosest;
  /**
   * Keep only one part of this step's body before extracting. The pattern is
   * rendered with the same vars ({audio}, {ep}, saved names); its first capture
   * group (or the whole match) replaces the body for this step's extraction and
   * for the final `stream` read.
   *
   * This is how a server list with `data-type="sub"` / `data-type="dub"`
   * buckets serves ONE language: the manifest slices its own bucket instead of
   * taking the first link in the mixed list. A pattern that does not match ends
   * the run with `emptySection: true`, which the engine treats as "nothing in
   * this language" for a dub request (never as a network failure).
   */
  section?: string;
}

/**
 * Choose the search result that is closest to the title we came for.
 *
 * `name` is the row's shown title (a group like `$2`, or a mix: `$2 $3`), and
 * `value` is what gets saved (`$1` = the link). A site's keyword search returns
 * every season of a show, in its own order — picking the first row gave season
 * V for a season 1 request.
 */
export interface ManifestClosest {
  name: string;
  value: string;
}

export interface ManifestHtml {
  /** One match per row (an episode link or a whole table row). */
  item: string;
  /** Number inside the matched row: a `$1` group, or its own regex. */
  number?: string;
  /** Title inside the matched row. */
  title?: string;
}

export interface StepOutcome {
  /** Body of the LAST step (or its `section`, when it declares one). */
  text: string;
  /** Parsed JSON of the last step, or null when it was not JSON. */
  json: unknown;
  /** Variables after the run, including every `save`. */
  vars: Record<string, string | number>;
  /** A step declared `section` and the requested section was absent. */
  emptySection?: boolean;
}

/**
 * `"pattern"`, `"/pattern/i"` and `"/pattern/g"` all work.
 *
 * A manifest author who writes a slash form means flags; the old code passed the
 * slashes to `RegExp` and got a pattern that matched literal slashes.
 */
export function parseRegexSpec(spec: string): { pattern: string; flags: string } {
  const s = spec.trim();
  if (s.startsWith('/')) {
    const end = s.lastIndexOf('/');
    if (end > 0) return { pattern: s.slice(1, end), flags: s.slice(end + 1).replace(/[^gimsuy]/g, '') };
  }
  return { pattern: spec, flags: '' };
}

/**
 * Standard base64 -> UTF-8 text.
 *
 * HiAnime hides the player URL in `data-hash="aHR0cHM6Ly9tZWdhcGxheS5idXp6…"`:
 * the whole embed page, base64, so a regex can find it but cannot read it.
 */
export function base64ToText(input: string): string {
  try {
    return utf8Decode(base64UrlToBytes(input.trim()));
  } catch {
    return '';
  }
}

/** First capture group (or whole match) of `spec` in `text`. Never throws. */
export function regexMatch(text: string, spec: string): string | null {
  const { pattern, flags } = parseRegexSpec(spec);
  try {
    const m = new RegExp(pattern, flags.replace('g', '')).exec(text);
    return m ? (m[1] ?? m[0]) : null;
  } catch {
    return null;
  }
}

/** Every match of `spec` in `text`, as full match groups. Never throws. */
export function regexMatches(text: string, spec: string): RegExpMatchArray[] {
  const { pattern, flags } = parseRegexSpec(spec);
  const out: RegExpMatchArray[] = [];
  try {
    const re = new RegExp(pattern, flags.includes('g') ? flags : `${flags}g`);
    let m: RegExpExecArray | null;
    let guard = 0;
    while ((m = re.exec(text)) !== null) {
      out.push(m as unknown as RegExpMatchArray);
      if (m[0] === '') re.lastIndex += 1; // zero-length match: never spin
      if (++guard > 2000) break;
    }
  } catch {
    return out;
  }
  return out;
}

/** `$1` … `$9` read a capture of the row match; anything else is its own regex. */
function groupOrMatch(match: RegExpMatchArray, spec: string): string | null {
  const group = /^\$(\d)$/.exec(spec.trim());
  if (group) return match[Number(group[1])] ?? null;
  // A mix of groups (`$2 $3`) is a template over the row.
  if (/\$\d/.test(spec)) {
    return spec.replace(/\$(\d)/g, (_, n: string) => match[Number(n)] ?? '');
  }
  return regexMatch(match[0], spec);
}

/**
 * Undo the escaping of an HTML payload that sits inside a JSON string.
 *
 * Sites that answer `{"result": "<a href=\"…\">"}` hand the renderer bytes,
 * not DOM; a regex written against real HTML never matches them.
 */
export function unescapeJsonText(s: string): string {
  return s.replace(/\\(["\\/bfnrt])/g, (_, c: string) => {
    switch (c) {
      case 'b': return '\b';
      case 'f': return '\f';
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      default: return c;
    }
  });
}

const TITLE_STOP = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'and', 'or', 'is', 'it', 'no', 'wa',
  'wo', 'ga', 'ni', 'de', 'ka', 'da', 'desu', 'movie', 'tv', 'special', 'season',
]);

/** Lowercase word tokens, punctuation and filler words dropped. */
export function titleTokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((t) => t && !TITLE_STOP.has(t));
}

/** Season / part markers: `II`, `V`, `3`, `2nd`. */
const SEASON_TOKEN = /^(ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|2nd|3rd|4th|5th|\d+)$/;

/**
 * How well `candidate` matches `hint`. Higher is better; recall dominates and
 * precision only breaks ties.
 *
 * The case this exists for: a keyword search answers every season of a show.
 * `… Darou ka` and `… Darou ka V` both contain every hint word, so plain word
 * overlap ranks season V first (fewer words, same match). A row that adds a
 * season marker the hint does not have is demoted, which is what makes a
 * season 1 request land on season 1.
 */
export function titleScore(hint: string, candidate: string): number {
  const h = new Set(titleTokens(hint));
  const c = new Set(titleTokens(candidate));
  if (!h.size || !c.size) return 0;
  let both = 0;
  for (const t of h) if (c.has(t)) both += 1;
  const recall = both / h.size;
  const precision = both / c.size;
  const hintHasSeason = [...h].some((t) => SEASON_TOKEN.test(t));
  const extraSeasons = hintHasSeason
    ? 0
    : [...c].filter((t) => SEASON_TOKEN.test(t) && !h.has(t)).length;
  const rank = Math.max(0, recall - Math.min(0.5, extraSeasons * 0.25));
  return rank * 1000 + precision;
}

/**
 * Index of the row whose `closest.name` is nearest `hint` (best score), or -1.
 *
 * An equal score goes to the SHORTER name. That matters when the hint is an
 * alias the site never prints (`DanMachi`): every row then scores 0, and the
 * shortest title is the base season rather than a movie or a later season that
 * added words.
 */
export function closestRow(
  rows: RegExpMatchArray[],
  closest: ManifestClosest,
  hint: string | string[]
): number {
  const hints = (Array.isArray(hint) ? hint : [hint]).filter((h) => !!h && !!h.trim());
  let best = -1;
  let bestScore = -1;
  let bestLen = Infinity;
  rows.forEach((m, i) => {
    const name = groupOrMatch(m, closest.name) ?? '';
    // Best of every known name: a site can list an anime under the English
    // title while a mini-anime carries the romaji.
    const score = hints.reduce((acc, h) => Math.max(acc, titleScore(h, name)), 0);
    if (score > bestScore || (score === bestScore && name.length < bestLen)) {
      bestScore = score;
      bestLen = name.length;
      best = i;
    }
  });
  return best;
}

/**
 * A title read out of an HTML attribute is ENTITY-ESCAPED.
 *
 * `<li title="That&#39;s How Love Starts">` is what derived sites really serve,
 * so a row title reached the episode list as `That&#39;s`. Only the handful of
 * entities a title can carry is handled; anything unknown is left alone rather
 * than mangled.
 */
function decodeEntities(s: string): string {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, key: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    if (named[key] !== undefined) return named[key];
    if (key[0] === '#') {
      const code = key[1] === 'x' || key[1] === 'X'
        ? parseInt(key.slice(2), 16)
        : parseInt(key.slice(1), 10);
      if (Number.isFinite(code) && code > 0) return String.fromCharCode(code);
    }
    return m;
  });
}

/**
 * Episode rows out of a scraped page.
 *
 * One `item` regex finds the rows, then `number` and `title` read inside each
 * row. This is the HTML case: a site that has no JSON API at all.
 */
export function htmlEpisodes(
  text: string,
  html: ManifestHtml
): Array<{ number: number; title: string }> {
  const out: Array<{ number: number; title: string }> = [];
  const seen = new Set<number>();
  for (const m of regexMatches(text, html.item)) {
    const rawNumber = html.number ? groupOrMatch(m, html.number) : (m[1] ?? m[0]);
    const num = Number(String(rawNumber ?? '').replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(num) || num <= 0) continue;
    if (seen.has(num)) continue;
    seen.add(num);
    const title = html.title ? groupOrMatch(m, html.title) : null;
    out.push({ number: num, title: decodeEntities(title ?? `Episode ${num}`) });
  }
  return out;
}

function toVar(value: unknown): string | number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function renderHeaders(
  h: Record<string, string> | undefined,
  vars: Record<string, string | number>
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  for (const [k, v] of Object.entries(h)) out[k] = renderTemplate(v, vars);
  return out;
}

/**
 * Run a steps list.
 *
 * Throws on a network failure or a non-2xx, exactly like the single-request
 * path — the caller treats that as "this page failed", not as a half-filled
 * result. A step whose extraction finds nothing saves an empty string, so a
 * missing value shows up as a broken URL in the next step rather than as a
 * silent wrong answer.
 */
export async function runSteps(
  steps: ManifestStep[],
  vars: Record<string, string | number>,
  label: string,
  timeoutMs = 20000
): Promise<StepOutcome> {
  let scope: Record<string, string | number> = { ...vars };
  let text = '';
  let json: unknown = null;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const url = renderTemplate(step.url, scope);
    const headers = renderHeaders(step.headers, scope);
    text = await fetchText(url, timeoutMs, { headers }, `${label} step ${i + 1}`);
    json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    // Parsed first, then unescaped: a JSON body keeps its object, and the text
    // the row patterns read is real HTML.
    if (step.unescape) text = unescapeJsonText(text);
    // One language bucket only. A missing section is an answer about the
    // language, not a broken page.
    if (step.section) {
      const sliced = regexMatch(text, renderTemplate(step.section, scope));
      if (sliced == null || sliced === '') {
        return { text: '', json: null, vars: scope, emptySection: true };
      }
      text = sliced;
      json = null;
    }
    // `{ep}` inside a pattern: pick this episode's row out of the list.
    const pattern = step.regex ? renderTemplate(step.regex, scope) : undefined;
    let value: unknown;
    if (step.closest && pattern) {
      const base = step.jsonPath ? String(jsonPath(json ?? text, step.jsonPath) ?? '') : text;
      const rows = regexMatches(base, pattern);
      const listed = String(scope.titleList ?? '').split('\u0001').filter((t) => !!t);
      const best = closestRow(
        rows,
        step.closest,
        listed.length ? listed : String(scope.titleRaw ?? '')
      );
      value = best >= 0 ? groupOrMatch(rows[best], step.closest.value) : null;
    } else if (pattern) value = regexMatch(text, pattern);
    else if (step.jsonPath) value = jsonPath(json ?? text, step.jsonPath);
    else value = json ?? text;
    if (step.save) scope = { ...scope, [step.save]: toVar(value) };
  }

  return { text, json, vars: scope };
}

/** `regexExtract` with flag support, for the single-request `map` fields. */
export function extract(text: string, spec: string): string | null {
  return regexMatch(text, spec) ?? regexExtract(text, spec);
}
