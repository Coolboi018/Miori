// Rich-presence artwork.
//
// Discord proxies external images itself: an `https://` URL in
// `assets.large_image` is fetched by Discord and shows up to everyone else as
// an `mp:` path. So there is nothing to upload — the URL IS the asset.
//
// WHAT THIS REPLACED. Every poster used to be POSTed to the application's
// `external-assets` endpoint and the returned `mp:` path cached per anime.
// That endpoint authenticates as the APPLICATION (its own credential), which a
// user's OAuth grant does not carry. Under the sanctioned login it could only
// ever be refused, and it spent a request per poster to find that out.
//
// `https` ONLY. Discord does not proxy `http://`, and a value it cannot resolve
// falls back to the app icon with no error anywhere — the card simply loses its
// poster. So `http://` is upgraded (the hosts that serve these posters answer
// https too), and anything else yields no artwork rather than a broken card.

/** The `large_image` value for a poster URL, or null for none. */
export async function resolveArt(remoteUrl?: string): Promise<string | null> {
  if (!remoteUrl) return null;
  const url = remoteUrl.startsWith('http://')
    ? `https://${remoteUrl.slice('http://'.length)}`
    : remoteUrl;
  return url.startsWith('https://') ? url : null;
}
