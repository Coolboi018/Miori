// Which compiled-in tools a manifest asks for.
//
// A manifest never carries code: it names a tool, and the engine calls the
// tool that shipped inside the app. When a manifest names a tool this build
// does not have, every call it makes would throw at runtime. So the check
// happens at LOAD time instead — the source is skipped with a reason, and the
// app keeps working with the sources it does understand.
//
// This is the "needs a newer app" gate. A new source that needs a new tool is
// harmless to old installs: they ignore it until the user updates the APK.

import { hasTool } from '../tools';

/** Every tool name a manifest references, deduped. Never throws. */
export function manifestTools(raw: unknown): string[] {
  const out = new Set<string>();
  if (!raw || typeof raw !== 'object') return [];
  const o = raw as Record<string, any>;

  // Declared up front. Used when a tool is called from inside a step that the
  // engine cannot see (a future multi-step flow), so the declaration is the
  // only hint available.
  if (Array.isArray(o.requiresTools)) {
    for (const name of o.requiresTools) {
      if (typeof name === 'string' && name.trim()) out.add(name.trim());
    }
  }

  // Indirect tool references: the three places a manifest names a tool.
  for (const step of [o.match, o.episodes, o.resolve]) {
    if (step && typeof step === 'object') {
      const t = (step as Record<string, unknown>).transform;
      if (typeof t === 'string' && t.trim()) out.add(t.trim());
    }
  }

  return [...out];
}

/** Tools this build does not have. Empty means "this build can run it". */
export function missingTools(raw: unknown): string[] {
  return manifestTools(raw).filter((name) => !hasTool(name));
}

/** The skip reason shown to the user. Says the source is fine, the app is old. */
export function newerAppReason(missing: string[]): string {
  return `needs a newer app (${missing.join(', ')})`;
}
