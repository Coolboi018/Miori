import { useEffect } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';

// Absorbs Discord's OAuth redirect.
//
// `expo-web-browser` hands the callback URL to `connectDiscordOAuth` through a
// `Linking` subscription, but Expo Router's own deep-link handler sees the same
// URL and will route `discord-<id>:/authorize/callback` to this path. Without a
// screen here that shows up as "+not-found" and sits on top of the login screen.
// This screen just yields: dismiss itself and let the login screen finish.
export default function OAuthCallbackScreen() {
  useEffect(() => {
    // Cold-started by the redirect (no login screen beneath): land on the app
    // rather than sitting on an empty screen.
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, []);
  return <View style={{ flex: 1, backgroundColor: '#0b0b10' }} />;
}
