// The watch route is the fullscreen landscape player.
import LandscapePlayer from '@/components/player/fullscreen/PlayerScreen';

/**
 * A RENDER ERROR IN THE PLAYER MUST NOT CLOSE THE APP.
 *
 * The root layout's boundary already exists, but this route is the one people
 * sit in for an hour with a native player attached: if a render here throws,
 * "something went wrong · Try again · Go home" is the only honest answer — the
 * alternative is the window disappearing mid-episode with no way to say why.
 * `retry()` re-mounts the screen, which re-creates the player from scratch.
 */
export { RootErrorBoundary as ErrorBoundary } from '@/components/ui/RootErrorBoundary';

export default function WatchRoute() {
  return <LandscapePlayer />;
}
