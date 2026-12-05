// THE TRANSITION, AS ONE STATE (5 Dec).
//
// The report: on a quality or source change the loading UI showed TWICE, and the
// centre spinner never showed at all. Both were true, and both had the same
// cause — the screen had four separate descriptions of "something is happening"
// (`switchPending`, `resumeSeeking`, `seekPending`, `recovering`) and each
// surface chose its own subset of them:
//
//   stage   !pictureUp || switchPending || resumeSeeking
//   ring    resolving || seekPending || recovering || !firstFrame || health…
//   phrase  resolving ? … : recovering ? … : …
//
// Three expressions, three chances to disagree, and no one place a reader could
// look to answer "is a transition running, and which half of it?".
//
// There are exactly TWO moments a viewer can be in, and they are different
// surfaces on purpose:
//
//   'opening' — there is no picture for the item being opened yet (a scrape, an
//               episode switch, a re-open, a recovery open). The full-screen
//               stage takes the frame, because there is nothing under it worth
//               showing and every control would be a claim about an item that
//               is not loaded.
//
//   'seeking' — the picture EXISTS and the playhead is not where it belongs yet
//               (a re-open's resume seek, a scrub, a skip, a recovery window
//               with a frame still on screen, or a target this item still
//               OWES the viewer). The frame is the thing worth looking at, so
//               the centre ring stands in the transport's seat instead of a
//               cover: the viewer keeps the picture AND gets the one piece of
//               feedback the old screen withheld.
//
// ⚠️ AND 'seeking' STARTS BEFORE THE SEEK IS ISSUED (5 Dec). "From the pick to
// the first rendered frame at the TARGET position" is the whole transition —
// the frame at the item's start is not the end of it. A quality change renders
// the new item's opening frame, THEN seeks to where the viewer was; between the
// two the screen shows a black or wrong frame with no feedback at all, which is
// the report "the stage goes, the timeline hunts for my position, nothing spins,
// then the video appears and only then does the spinner show up".
// `awaitingTarget` therefore makes the owed position part of the state: armed
// when the replace carries a target, cleared when the frame at that position
// exists (or when the viewer takes the playhead over).
//
// Nothing here is new state. The caller derives it every render from the flags
// it already keeps, which is the point: a fifth flag beside the other four would
// be one more thing to keep in step, and the failure this module exists to
// prevent is exactly two things being kept in step by hand.
//
// WHY `!pictureUp` IS ENOUGH FOR 'opening', AND WHY `recovering` IS NOT THERE:
// a recovery that has a picture up (a hop that has not replaced the item yet, a
// reload whose frame is still displayed) is a SEEK-shaped wait, not a
// no-picture one — the ring covers it, and the stage must not blank a frame the
// viewer is watching. The moment the re-open actually lands, `pictureUp` goes
// false on its own and the state becomes 'opening' without `recovering` having
// to be consulted a second time.
//
// ERRORS AND OFFLINE ARE NOT TRANSITIONS. Both have their own card, and a stage
// or a ring over one would be a third voice saying something is still being
// waited on. They answer 'none' here so no surface has to remember to exclude
// them again.

export type TransitionPhase = 'none' | 'opening' | 'seeking';

export type TransitionInput = {
  /** The episode is being resolved (a scrape, a re-resolve, a wrap-load). */
  resolving: boolean;
  /** The episode-switch gate — the old item is still attached to the player. */
  switchPending: boolean;
  /** A rendered frame OR a moving clock — see `pictureUp` in the screen. */
  pictureUp: boolean;
  /** A recovery open is in flight (hop, reload, bitrate re-seat). */
  recovering: boolean;
  /** The re-open's resume seek is landing — the cover's old reason. */
  resumeSeeking: boolean;
  /** A seek was issued and no `timeUpdate` has answered it yet. */
  seekPending: boolean;
  /**
   * A POSITION THIS ITEM OWES THE VIEWER, not reached yet: a quality or source
   * pick, a hop or a reload carried `pendingSeek`, the item has rendered its
   * opening frame, and the target has not landed. See the header — this is the
   * black gap the ring used to skip.
   */
  awaitingTarget: boolean;
  /** The error card owns the frame. */
  error: boolean;
  /** The offline card owns the frame. */
  offline: boolean;
};

/**
 * The one state both surfaces read.
 *
 * ORDER IS THE RULE: no picture at all outranks "the playhead is moving", so a
 * resume seek armed while a media item is still loading is 'opening' (the cover)
 * and only becomes 'seeking' (the ring) once a frame is actually on screen. That
 * is the order the old screen had by construction — the cover included
 * `resumeSeeking` — and it is the order the viewer needs: there is nothing to
 * draw a ring over until there is a picture.
 */
export function transitionPhase(input: TransitionInput): TransitionPhase {
  if (input.error || input.offline) return 'none';
  if (input.resolving || input.switchPending || !input.pictureUp) return 'opening';
  if (input.recovering || input.resumeSeeking || input.seekPending || input.awaitingTarget) {
    return 'seeking';
  }
  return 'none';
}
