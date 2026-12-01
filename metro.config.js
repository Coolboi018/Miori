const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

// Desktop-only resolution, and it is deliberately confined to `platform === 'web'`.
//
// Android resolves `expo-secure-store` and `expo-video` from node_modules exactly
// as it does today; nothing below can be reached from a native bundle, because
// the branches never match.

module.exports = async () => {
  const config = await getDefaultConfig(__dirname);

  /**
   * Keep the Electron side out of the mobile bundler entirely.
   *
   * `desktop/node_modules` holds a ~300 MB Electron download. Without this it is
   * inside the project root Metro watches, which costs memory and file handles on
   * every start — on the 8 GB machine this port targets, that is the difference
   * between a workable dev server and a swap storm.
   */
  // EXTEND the default list, never replace it. `@expo/metro-config` already
  // excludes `.expo/types`, `.expo/web/cache` and the native build dirs
  // (`android/app/build`, `android/.gradle`, `ios/Pods`); assigning a fresh
  // array would silently un-exclude all of that for Android too.
  const previousBlockList = config.resolver.blockList;
  config.resolver.blockList = [
    ...(Array.isArray(previousBlockList)
      ? previousBlockList
      : previousBlockList
        ? [previousBlockList]
        : []),
    /[\\/]desktop[\\/]node_modules[\\/].*/,
    /[\\/]desktop[\\/]web[\\/].*/,
    /[\\/]desktop[\\/]dist[\\/].*/,
  ];

  const previousResolveRequest = config.resolver.resolveRequest;

  config.resolver.resolveRequest = (context, moduleName, platform) => {
    if (platform === 'web') {
      // `expo-secure-store`'s web build is `export default {}` — every method is
      // undefined, so the launch gate's token read throws on desktop. The
      // replacement talks to the Electron main process instead.
      if (moduleName === 'expo-secure-store') {
        return {
          filePath: path.resolve(__dirname, 'lib/web/secureStore.web.ts'),
          type: 'sourceFile',
        };
      }
      // `expo-video`'s web build has no HLS at all, and Chrome cannot play an
      // .m3u8 natively — so every source in this app would be unplayable on
      // desktop. The replacement subclasses that web build and adds hls.js.
      if (moduleName === 'expo-video') {
        return {
          filePath: path.resolve(__dirname, 'lib/player/web/expoVideoWeb.ts'),
          type: 'sourceFile',
        };
      }
    }

    return previousResolveRequest
      ? previousResolveRequest(context, moduleName, platform)
      : context.resolveRequest(context, moduleName, platform);
  };

  return config;
};
