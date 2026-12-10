// Named transform: expand an embed page into a playable source descriptor.
//
// Manifest steps end at an embed URL (anisuge hands back
// `https://megaplay.buzz/stream/s-2/17380/sub?s=bcdn`). The player still needs
// the real file, the subtitle tracks and the skip markers — that is exactly what
// the compiled-in MegaPlay chain does, so this tool reuses it by name instead of
// teaching the manifest engine a second parser.
//
// A host that is not here is refused, not fetched: the tool is called with a URL
// that came from a manifest, and an unknown host would mean guessing.

import { fetchMegaSources, MEGA_ORIGIN, MEGA_REFERER, MEGA_UA } from '../mega';
import { playableContainer } from '../fetch';

/** Embed hosts served by the MegaPlay backend (both answer getSourcesNew). */
const EMBED_HOSTS = ['megaplay.buzz', 'vidtube.site'];

function embedHost(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const hit = EMBED_HOSTS.find((h) => host === h || host.endsWith(`.${h}`));
    return hit ?? null;
  } catch {
    return null;
  }
}

export async function megaEmbed(embedUrl: string): Promise<any> {
  const host = embedHost(embedUrl);
  if (!host) throw new Error('embed: unsupported host');
  const src = await fetchMegaSources(embedUrl);
  const container = playableContainer(src.file);
  if (!container) throw new Error('embed: unplayable container');
  return {
    url: src.file,
    container,
    quality: host === 'megaplay.buzz' ? 'MegaPlay' : 'Vidtube',
    headers: {
      Referer: MEGA_REFERER,
      Origin: MEGA_ORIGIN,
      'User-Agent': MEGA_UA,
    },
    subtitles: src.tracks
      .filter((t) => !!t?.file)
      .map((t) => ({
        label: t.label || 'Subtitle',
        url: t.file,
        headers: { Referer: MEGA_REFERER },
      })),
    intro: src.intro,
    outro: src.outro,
  };
}
