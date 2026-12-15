// Allow the in-app Gotaku stream relay on 127.0.0.1:
// - Android: cleartext HTTP to localhost is blocked by default on targetSdk 28+.
// - iOS: ATS needs NSAllowsLocalNetworking for http://127.0.0.1.
const { withAndroidManifest, withInfoPlist } = require('@expo/config-plugins');

module.exports = function withLocalStream(config) {
  config = withAndroidManifest(config, (cfg) => {
    const application = cfg.modResults.manifest?.application?.[0];
    if (application) {
      application.$['android:usesCleartextTraffic'] = 'true';
    }
    return cfg;
  });
  config = withInfoPlist(config, (cfg) => {
    const ats = cfg.modResults.NSAppTransportSecurity || {};
    ats.NSAllowsLocalNetworking = true;
    cfg.modResults.NSAppTransportSecurity = ats;
    return cfg;
  });
  return config;
};
