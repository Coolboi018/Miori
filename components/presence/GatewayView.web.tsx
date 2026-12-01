// Web/desktop sibling of `GatewayView.tsx` (Discord Rich Presence).
//
// The native component mounts a `react-native-webview` Discord gateway and posts
// through it. There is no `react-native-webview` on web, and this view is mounted
// unconditionally inside the root layout — so without a web sibling the desktop
// window would crash before drawing a single screen.
//
// Null is the honest answer: presence is off by default, and a real desktop
// gateway (a `ws` client in the Electron main process) is a later feature, not
// part of the port. The native file is untouched.

export function GatewayView(): null {
  return null;
}
