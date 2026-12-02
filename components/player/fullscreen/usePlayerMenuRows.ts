// The player sheet's rows, built in one place.
//
// Split out of `PlayerScreen.tsx` (24 Nov): the rows are pure derivations of
// existing state — no effects, no player writes — and they were a third of the
// screen's render body. Keeping them here means the reasoning that decides what
// a row says (why a faded source is still tappable, why the quality sheet must
// never be blank, why "Playing at 720p" exists) sits next to the row it decides,
// and the screen keeps only the state they read.
//
// `menuTitle` and `heightOf` moved with them: the title is the sheet's, and the
// height parser is what orders the quality rows from best to worst.

import { useMemo } from 'react';

import type { HlsVariant } from '@/lib/extensions/hls';
import type { SubtitleTrack, WatchSource } from '@/lib/extensions/types';
import { effectiveRate, formatRate, SPEED_STEPS, type SpeedState } from '@/lib/player/speed';
import { readSourceTrip, sourceSkipHint } from '@/lib/player/sourceLedger';

import type { MenuId } from './Chrome';
import type { MenuRow } from './Menu';

/** The cross-source quality gather's phase. */
export type QualityPhase = 'idle' | 'loading' | 'ready' | 'empty' | 'failed';

export interface PlayerMenuRowsInput {
  speed: SpeedState;
  sources: WatchSource[];
  srcIndex: number;
  failedSources: { id: string; reason: string }[];
  /** Bumped when the session ledger changes; read so the memo re-runs. */
  ledgerTick: number;
  resolving: boolean;
  qualitySel: { src: number; v: number } | null;
  qualityPhase: QualityPhase;
  liveHeight: number | null;
  variantsBySource: Record<number, HlsVariant[]>;
  /** A pick that could not be applied — shown instead of silently doing nothing. */
  qualityNotice?: string | null;
  /** The rung the viewer asked for that NO source offers (read ladders only). */
  missingQuality?: string | null;
  tracks: SubtitleTrack[];
  trackIndex: number;
}

export function usePlayerMenuRows({
  speed,
  sources,
  srcIndex,
  failedSources,
  ledgerTick,
  resolving,
  qualitySel,
  qualityPhase,
  liveHeight,
  variantsBySource,
  qualityNotice = null,
  missingQuality = null,
  tracks,
  trackIndex,
}: PlayerMenuRowsInput) {
  /**
   * One entry per DISTINCT quality across every source, preferring the variant
   * owned by the active source so picking it needs no source switch.
   */
  const mergedQualities = useMemo(() => {
    const byLabel = new Map<string, { label: string; src: number; v: number; own: boolean }>();
    for (let si = 0; si < sources.length; si++) {
      const list = variantsBySource[si];
      if (!list?.length) continue;
      list.forEach((v, vi) => {
        const own = si === srcIndex;
        const cur = byLabel.get(v.label);
        if (!cur || (own && !cur.own)) {
          byLabel.set(v.label, { label: v.label, src: si, v: vi, own });
        }
      });
    }
    return [...byLabel.values()].sort((a, b) => {
      const ah = heightOf(a.label);
      const bh = heightOf(b.label);
      if (ah !== bh) return bh - ah;
      // A variant this source owns sorts first, so the common case is the
      // top row rather than buried by an equal height from another server.
      return Number(b.own) - Number(a.own);
    });
  }, [sources, variantsBySource, srcIndex]);
  const speedRows: MenuRow[] = useMemo(() => {
    const rows: MenuRow[] = SPEED_STEPS.map((s) => ({
      key: String(s),
      label: s === 1 ? 'Normal' : `${formatRate(s)}×`,
      selected: Math.abs(speed.committed - s) < 0.001,
    }));
    // A value the presets do not cover — show it as its own highlighted row so
    // the viewer can see (and re-open) what they set, rather than having the
    // selection silently fall through to the nearest preset.
    const isPreset = SPEED_STEPS.some((s) => Math.abs(s - speed.committed) < 0.001);
    rows.push({
      key: '__custom',
      label: 'Custom speed…',
      hint: isPreset ? undefined : `${formatRate(speed.committed)}× now`,
      selected: !isPreset,
    });
    return rows;
  }, [speed.committed]);

  const qualityRows: MenuRow[] = useMemo(() => {
    const rows: MenuRow[] = [];
    /**
     * A FAILED PICK SAYS SO IN THE SHEET.
     *
     * `onPickQuality` runs inside a try/catch now, and the sheet is the only
     * surface that was on screen when the tap happened — the player must not
     * answer a failed quality change with an error card over a stream that is
     * still playing. One row, dismissed by the next successful pick.
     */
    if (qualityNotice) {
      rows.push({
        key: '__qnotice',
        label: qualityNotice,
        hint: 'Tap a quality to try again',
        disabled: true,
      });
    }
    rows.push({
      key: 'auto',
      label: 'Auto',
      hint:
        // ONLY AUTO CARRIES THE LIVE HEIGHT. "720p (now 360p)" was read as the
        // app not honouring the pick — see `lib/player/qualityPlan.ts` for why
        // that could even happen. A rung is opened as itself now, so the two
        // can only disagree on a video-only master, where the chip (not a
        // checked row) is what reports the real height.
        qualitySel !== null
          ? undefined
          : qualityPhase === 'loading'
            ? 'Loading…'
            : qualityPhase === 'failed'
              ? 'Could not read the list'
              : liveHeight != null
                ? // Auto IS a decision, and this says what it decided. Without
                  // it the sheet reads "Auto ✓" next to a chip that says 720p,
                  // which looks like the picker disagreeing with the picture.
                  `now ${liveHeight}p`
                : undefined,
      selected: qualitySel === null,
    });

    const isBusy = qualityPhase === 'loading' || qualityPhase === 'idle';

    if (isBusy && mergedQualities.length === 0) {
      rows.push({ key: '__loading', label: 'Loading qualities…', disabled: true });
      return rows;
    }

    if (qualityPhase === 'failed' && mergedQualities.length === 0) {
      rows.push({
        key: '__failed',
        label: 'Could not read qualities',
        hint: 'Tap Refresh below',
        disabled: true,
      });
    }

    /**
     * NEVER A BLANK SHEET WHILE SOMETHING IS PLAYING.
     *
     * The 24 Nov report — "the sheet got stuck" — was the sheet opened on a
     * stalled connection: the gather had failed, so the list held no rungs at
     * all, every row was a disabled placeholder, and the tap that was meant to
     * restore 720p had nothing to hit. The picture was still at a known height,
     * so say it: the viewer can see what is playing even when the LIST cannot be
     * read, and Closing stays obvious.
     */
    if (mergedQualities.length === 0 && liveHeight != null) {
      rows.push({
        key: '__current',
        label: `Playing at ${liveHeight}p`,
        hint: 'Quality list unavailable',
        // NOT CHECKED. The Auto row above already owns the ✓ in exactly this
        // state (`qualitySel === null`), and two checkmarks in one sheet read
        // as two different answers to the same question.
        selected: false,
        disabled: true,
      });
    }

    /**
     * "NO SELECTABLE QUALITIES" IS A CLAIM, AND IT NEEDS A READ.
     *
     * It used to fire for a FAILED read too, so a sheet on a dead connection
     * said "Could not read qualities" and "No selectable qualities — this
     * episode plays as Auto" at once. Those are opposites: one says the list is
     * unknown, the other says there is nothing in it. Only `empty` — every
     * ladder read and every rung dropped — earns the sentence.
     */
    if (qualityPhase === 'empty') {
      rows.push({
        key: '__noq',
        label: 'No selectable qualities',
        hint: 'This episode plays as Auto',
        disabled: true,
      });
    }

    for (const q of mergedQualities) {
      const selected = !!qualitySel && qualitySel.src === q.src && qualitySel.v === q.v;
      /**
       * NO "now NNNp" ON A CHECKED ROW (2 Dec).
       *
       * It used to sit beside the selected 720p, and the device report read it
       * exactly as it looks: "720p is selected but it is playing 360p". The
       * cause was a locked rung being delivered as an ABR ceiling on a master
       * that could take the real playlist; that is fixed in `qualityPlan.ts`,
       * so a checked row is now the rung that is actually open. The live height
       * still has a home — the Auto row, and the chip — where it describes what
       * Auto decided instead of contradicting a pick.
       */
      rows.push({
        key: `${q.src}:${q.v}`,
        label: q.label,
        hint: q.own
          ? mergedQualities.length === 1
            ? 'only option'
            : undefined
          : `source ${q.src + 1}`,
        selected,
      });
    }

    /**
     * "NOT OFFERED" IS A STATE, NOT A SILENCE.
     *
     * A stated default (or a remembered rung) that no ladder carries used to
     * just fall through to Auto with nothing said, so Settings claimed 720p and
     * the screen quietly played whatever it liked. Only READ ladders count: an
     * unreadable master is unknown, never absent.
     */
    if (missingQuality && !mergedQualities.some((q) => q.label === missingQuality)) {
      rows.push({
        key: '__qmissing',
        label: `${missingQuality} isn't offered here`,
        hint: 'This episode plays as Auto',
        disabled: true,
      });
    }

    if (qualityPhase !== 'loading') {
      rows.push({
        key: '__retryq',
        label: 'Refresh quality list',
        hint:
          qualityPhase === 'failed'
            ? 'The last read failed'
            : mergedQualities.length < 2
              ? 'Try for more qualities'
              : undefined,
      });
    }

    return rows;
  }, [mergedQualities, qualitySel, qualityPhase, liveHeight, qualityNotice, missingQuality]);

  const sourceRows: MenuRow[] = useMemo(() => {
    // READ, not merely listed: the ledger lives outside React, so a verdict
    // written by `failover` is invisible to this memo without the counter. The
    // reference is what makes the dependency real instead of a lint nit.
    void ledgerTick;
    const rows: MenuRow[] = sources.map((s, i) => ({
      key: String(i),
      label: s.quality ? `${s.quality} — source ${i + 1}` : `Source ${i + 1}`,
      hint: i === srcIndex ? 'playing' : sourceSkipHint(s.extId),
      selected: i === srcIndex,
      // Faded, not disabled: the session is skipping it, and one tap is the
      // explicit override (see `onPickSource`). A disabled row would strand a
      // provider that has recovered but has not played yet.
      muted: !!readSourceTrip(s.extId),
    }));
    // Providers that did not contribute sources (e.g. Katana/bingr blocked by
    // the network) still show up, faded, with the reason — so the sheet
    // explains WHY a source is missing instead of pretending it never existed.
    const nameFor = (id: string) =>
      id === 'filmu' ? 'Katana' : id === 'mega' ? 'Mega' : id;
    // ONE ROW PER PROVIDER. `MenuRow.key` becomes the panel list's React key,
    // so a provider reported twice is a duplicated key — React reports it as an
    // ERROR and blames the whole row list (device report, 22 Nov: opening
    // Source while an episode played showed "two children with the same key,
    // failed-filmu"). The registry dedupes by id as well; this is the picker
    // keeping its own promise rather than trusting a caller.
    const seenFailed = new Set<string>();
    failedSources.forEach((f) => {
      if (seenFailed.has(f.id)) return;
      seenFailed.add(f.id);
      rows.push({
        key: `failed-${f.id}`,
        label: nameFor(f.id),
        hint: f.reason,
        selected: false,
        disabled: true,
      });
    });
    // NOTHING TO PICK YET is a state, not an empty sheet. The picker used to
    // draw a title over a blank panel while the resolve was still in flight,
    // which reads as a provider outage rather than as a wait.
    if (sources.length === 0) {
      rows.push({
        key: '__resolving',
        label: resolving ? 'Finding sources…' : 'No sources',
        hint: resolving ? undefined : 'Tap Refresh once the episode is loaded',
        disabled: true,
      });
    }
    if (sources.length > 0) {
      rows.push({
        key: '__refresh',
        label: 'Refresh sources',
        hint: 'Re-check failed providers',
      });
    }
    return rows;
  }, [sources, srcIndex, failedSources, ledgerTick, resolving]);

  const subRows: MenuRow[] = useMemo(() => {
    const rows: MenuRow[] = [
      { key: 'off', label: 'Off', selected: tracks.length === 0 || trackIndex < 0 },
    ];
    tracks.forEach((t, i) => {
      rows.push({
        key: String(i),
        label: t.label || t.lang || `Track ${i + 1}`,
        selected: tracks.length > 0 && trackIndex === i,
      });
    });
    return rows;
  }, [tracks, trackIndex]);
  /**
   * What the quality chip says.
   *
   * Under Auto this now reports the resolution the pipeline ACTUALLY selected,
   * from `player.videoTrack`, rather than the word "Auto". "Auto" is a claim
   * about a mechanism; "1080p" is a statement about what is being downloaded,
   * and on a weak connection those are the only two facts a viewer actually
   * has. It is also the same observation the automatic downgrade steps down
   * from, so the label and the decision cannot disagree.
   *
   * Falls back to "Auto" whenever the pipeline will not say — an mp4 source has
   * no tracks to report, and a ladder that is still gathering has nothing to
   * compare against. Never invents a number.
   */
  const qualityLabel = useMemo(() => {
    if (!qualitySel) {
      return liveHeight ? `${liveHeight}p` : 'Auto';
    }
    const v = variantsBySource[qualitySel.src]?.[qualitySel.v];
    if (!v) return 'Auto';
    /**
     * THE PICTURE OUTRANKS THE LABEL.
     *
     * On a video-only master the rung is a ceiling and the decoder may sit
     * under it while the connection catches up. The chip is "what am I
     * watching", so it reports the observed height the moment it disagrees —
     * never 720p over a 360p picture.
     */
    const asked = heightOf(v.label);
    if (asked > 0 && liveHeight != null && liveHeight !== asked) return `${liveHeight}p`;
    return v.label;
  }, [qualitySel, variantsBySource, liveHeight]);

  const subsLabel = tracks.length === 0 || trackIndex < 0 ? 'Off' : (tracks[trackIndex]?.lang ?? tracks[trackIndex]?.label ?? 'On');

  // The panel's ROOT list — the drill-in entries, each carrying its live value
  // as the hint so the root doubles as an at-a-glance summary of the episode.
  const rootRows: MenuRow[] = useMemo(
    () => [
      { key: 'speed', label: 'Playback speed', hint: `${formatRate(effectiveRate(speed))}x`, to: 'speed', group: 'Playback' },
      { key: 'quality', label: 'Quality', hint: qualityLabel, to: 'quality', group: 'Playback' },
      {
        key: 'source',
        label: 'Source',
        hint: sources.length > 1 ? `${srcIndex + 1}/${sources.length}` : 'Auto',
        to: 'source',
        group: 'Playback',
      },
      { key: 'subs', label: 'Subtitles', hint: subsLabel, to: 'subs', group: 'Subtitles' },
      { key: 'subsSettings', label: 'Subtitle settings', hint: 'Size · position · style', to: 'subsSettings', group: 'Subtitles' },
    ],
    [speed, qualityLabel, sources.length, srcIndex, subsLabel]
  );

  return { speedRows, qualityRows, sourceRows, subRows, rootRows, qualityLabel, subsLabel };
}

export function menuTitle(m: MenuId): string {
  switch (m) {
    case 'root':
      return 'Player settings';
    case 'speed':
      return 'Playback speed';
    case 'quality':
      return 'Quality';
    case 'source':
      return 'Source';
    case 'subsSettings':
      return 'Subtitle settings';
    default:
      return 'Subtitles';
  }
}

function heightOf(label: string): number {
  const m = /(\d{3,4})p?/.exec(label);
  return m ? parseInt(m[1], 10) : 0;
}
