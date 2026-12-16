// Manifest validation for the extension loader (Phase 2).
//
// Hand-rolled on purpose: no zod/ajv dependency, and the rules here are small.
// A manifest that fails validation is skipped with a logged reason — never
// crashes the app, and never partially applies.

export interface ManifestV1 {
  contractVersion: number;
  id: string;
  label: string;
  version: string;
  capabilities?: Record<string, boolean>;
  /** Tool names this manifest needs. Checked at load time against this build
   *  — see `loader/tools.ts`. Optional: indirect `transform` names are found
   *  automatically, so a manifest only needs it for tools the engine cannot
   *  see. */
  requiresTools?: string[];
  match?: unknown;
  episodes?: unknown;
  resolve?: unknown;
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
  manifest?: ManifestV1;
}

const MAX_CONTRACT = 1;

export function validateManifest(raw: unknown): ValidationResult {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'not an object' };
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id.trim()) return { ok: false, reason: 'missing id' };
  if (typeof o.label !== 'string' || !o.label.trim()) return { ok: false, reason: 'missing label' };
  if (typeof o.version !== 'string' || !o.version.trim()) return { ok: false, reason: 'missing version' };
  const cv = o.contractVersion;
  if (typeof cv !== 'number' || !Number.isInteger(cv) || cv < 1) {
    return { ok: false, reason: 'bad contractVersion' };
  }
  if (cv > MAX_CONTRACT) {
    return { ok: false, reason: `contractVersion ${cv} > supported ${MAX_CONTRACT}` };
  }
  // Optional, but a non-list is a broken manifest, not a list to guess at.
  if (o.requiresTools !== undefined) {
    if (!Array.isArray(o.requiresTools)) return { ok: false, reason: 'bad requiresTools' };
    if (!o.requiresTools.every((t) => typeof t === 'string' && t.trim())) {
      return { ok: false, reason: 'bad requiresTools' };
    }
  }
  // `steps` and `html` are additive (contractVersion stays 1: an old build that
  // ignores them fails the same way a missing URL does). A step with no URL is a
  // broken manifest, so it is rejected here instead of throwing mid-chain.
  for (const key of ['episodes', 'resolve'] as const) {
    const block = o[key];
    if (block === undefined) continue;
    if (!block || typeof block !== 'object') return { ok: false, reason: `bad ${key}` };
    const steps = (block as Record<string, unknown>).steps;
    if (steps !== undefined) {
      if (!Array.isArray(steps)) return { ok: false, reason: `bad ${key}.steps` };
      for (const s of steps) {
        if (!s || typeof s !== 'object') return { ok: false, reason: `bad ${key}.steps` };
        const url = (s as Record<string, unknown>).url;
        if (typeof url !== 'string' || !url.trim()) return { ok: false, reason: `bad ${key}.steps url` };
        const step = s as Record<string, unknown>;
        if (step.unescape !== undefined && typeof step.unescape !== 'boolean') {
          return { ok: false, reason: `bad ${key}.steps unescape` };
        }
        if (step.section !== undefined && typeof step.section !== 'string') {
          return { ok: false, reason: `bad ${key}.steps section` };
        }
        // `closest` picks a row, so it needs the row pattern to pick from.
        if (step.closest !== undefined) {
          if (typeof step.regex !== 'string' || !step.regex.trim()) {
            return { ok: false, reason: `bad ${key}.steps closest` };
          }
          const c = step.closest as Record<string, unknown>;
          if (!c || typeof c !== 'object') return { ok: false, reason: `bad ${key}.steps closest` };
          if (typeof c.name !== 'string' || !c.name.trim()) return { ok: false, reason: `bad ${key}.steps closest` };
          if (typeof c.value !== 'string' || !c.value.trim()) return { ok: false, reason: `bad ${key}.steps closest` };
        }
      }
    }
  }
  // `embed` names a tool that expands an embed page into a real source. A
  // manifest that names it is useless without the tool, so a bad value is
  // rejected here instead of failing once per episode.
  const embed = (o.resolve as Record<string, unknown> | undefined)?.embed;
  if (embed !== undefined && (typeof embed !== 'string' || !embed.trim())) {
    return { ok: false, reason: 'bad resolve.embed' };
  }
  const audioFromRequest = (o.resolve as Record<string, unknown> | undefined)?.audioFromRequest;
  if (audioFromRequest !== undefined && typeof audioFromRequest !== 'boolean') {
    return { ok: false, reason: 'bad resolve.audioFromRequest' };
  }
  // `stream.decode` names a transform of the extracted value. Only 'base64'
  // exists, so anything else is a typo, not a feature of a newer build.
  const stream = (o.resolve as Record<string, unknown> | undefined)?.stream;
  if (stream !== undefined) {
    if (!stream || typeof stream !== 'object') return { ok: false, reason: 'bad resolve.stream' };
    const decode = (stream as Record<string, unknown>).decode;
    if (decode !== undefined && decode !== 'base64') {
      return { ok: false, reason: 'bad resolve.stream decode' };
    }
  }
  const html = (o.episodes as Record<string, unknown> | undefined)?.html;
  if (html !== undefined) {
    if (!html || typeof html !== 'object') return { ok: false, reason: 'bad episodes.html' };
    const item = (html as Record<string, unknown>).item;
    if (typeof item !== 'string' || !item.trim()) return { ok: false, reason: 'bad episodes.html.item' };
  }
  return { ok: true, manifest: o as unknown as ManifestV1 };
}

export function validateIndex(
  raw: unknown
): { version: number; manifests: string[]; changelog?: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== 'number') return null;
  if (!Array.isArray(o.manifests)) return null;
  if (!o.manifests.every((m) => typeof m === 'string')) return null;
  // `changelog` is display-only (the repo card's subtitle) — optional, and a
  // non-string value is dropped rather than failing the whole index.
  return {
    version: o.version as number,
    manifests: o.manifests as string[],
    changelog: typeof o.changelog === 'string' ? o.changelog : undefined,
  };
}