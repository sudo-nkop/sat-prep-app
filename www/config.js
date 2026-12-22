// Deployment config. Edit per deployment; no build step.
// apiBase: where the sync/report server lives.
//   ''  -> same origin as the page (the Mac server serves both the app and /api)
//   'https://your-mac.your-tailnet.ts.net' -> app on GitHub Pages, API on the Mac
window.APP_CONFIG = {
  apiBase: '',
  appName: 'SAT Practice',
  version: '2.0.0',
};
