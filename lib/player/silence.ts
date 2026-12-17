// The no-audio guard: how long a playing picture may stay silent before the
// source is written off, and how many silent hops one episode may spend.
//
// Moved here from `PlayerScreen.tsx` so the rules and their reasons live next
// to each other in `lib/player/` and the screen only wires them. No imports —
// same rule as `health.ts`, `recovery.ts` and `failover.ts`.

/**
 * 🎧 HOW LONG A MOVING PICTURE MAY STAY SILENT.
 *
 * An HLS master with a separate audio rendition, played as a bare variant URL,
 * renders video forever and never makes a sound — and no error is raised, so
 * every existing guard (watchdog, health, budgets) calls it healthy. A frame is
 * proof of a picture, never of an audio track, so the two are checked apart.
 *
 * Two windows, 3s then 5s: some decoders enumerate tracks a beat after the
 * first frame, and walking away from a good source over a slow enumeration
 * would be worse than the bug. Eight seconds of confirmed silence is not a
 * timing accident.
 */
export const NO_AUDIO_GRACE_MS = 3000;
export const NO_AUDIO_RECHECK_MS = 5000;
export const NO_AUDIO_MESSAGE =
  'This server is sending video with no audio track. Trying another source…';

/**
 * ⚠️ THE SILENCE VERDICT IS BOUNDED, AND ONLY TRUSTED AT AN ITEM'S START.
 *
 * `availableAudioTracks` is a synchronous native read of a list the decoder is
 * still populating, and a stream that has been playing for ten minutes with
 * sound is not evidence that a zero-length list right now means anything. So
 * the verdict is only taken:
 *
 *   • inside the first `SILENCE_MAX_POSITION_S` of an item — a genuinely
 *     video-only rendition is silent from its first seconds, which is the bug
 *     this guard exists for; a reading taken mid-episode is far more likely to
 *     be a transient enumeration state than a silent source;
 *   • ONCE per source URL, so one misread cannot become a hop every eight
 *     seconds; and
 *   • at most `MAX_SILENT_HOPS` times per episode, so an all-silent provider
 *     matrix costs two hops and the episode keeps playing (a picture with no
 *     sound beats a stream that never settles).
 *
 * Every hop re-opens the native media source, and `expo-video` prepares that on
 * the Android main thread — so an unbounded silence walk is not a cosmetic
 * annoyance, it is the UI-thread stall this pass exists to remove.
 */
export const SILENCE_MAX_POSITION_S = 45;
export const MAX_SILENT_HOPS = 2;
