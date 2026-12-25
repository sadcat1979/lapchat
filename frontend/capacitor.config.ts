/**
 * Capacitor configuration for building a native Android wrapper around the
 * same web client (optional — the PWA already installs on Android directly).
 *
 * Build steps (require Android Studio / Android SDK on the build machine):
 *   npm install
 *   npm install @capacitor/core @capacitor/cli @capacitor/android
 *   npm run build
 *   npx cap add android
 *   npx cap sync android
 *   npx cap open android   // then build APK/AAB in Android Studio
 *
 * See README, section "Клиент на Android".
 */
const config = {
  appId: 'ru.lapchat.app',
  appName: 'ЛапЧат',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    // Set to your on-premise server URL if the app should load the UI from the server:
    // url: 'https://messenger.company.local',
    cleartext: true,
  },
};

export default config;
