import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.anicli.stream',
  appName: 'AniStream',
  webDir: 'dist',
  // Pinch to zoom the screens (the video player is native and unaffected).
  zoomEnabled: true,
  server: {
    androidScheme: 'https'
  },
  // Posters from a home server come over plain http (see network_security_config.xml).
  android: {
    allowMixedContent: true,
  },
  plugins: {
    // The app is always dark: light status / navigation bar icons whatever the phone's theme.
    SystemBars: {
      style: 'DARK',
    },
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
