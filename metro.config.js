const { getDefaultConfig } = require('expo/metro-config');

module.exports = async () => {
  const config = await getDefaultConfig(__dirname);

  /**
   * SILENCES A CROSS-VERSION FALSE POSITIVE, not a real option problem.
   *
   * `@expo/metro` 0.88.1 (Expo's Metro) defines `unstable_hedgeCacheReadsAfterMs`
   * and defaults it to `null` (off). The React Native CLI's `metro-config`
   * (0.87.2, pulled in by `@react-native/community-cli-plugin`) validates this
   * config against its OWN older schema, doesn't know the key, and prints
   * "Unknown option ... probably a typing mistake".
   *
   * The option is real and nothing is skipped: `metro`'s transformer treats
   * `null` and `undefined` identically (`hedgeMs == null` takes the non-hedged
   * path). Dropping the key here is behaviour-neutral and keeps the two
   * Metro versions from arguing in the build log.
   */
  delete config.unstable_hedgeCacheReadsAfterMs;

  return config;
};