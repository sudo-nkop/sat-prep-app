// Deployment config. Edit per deployment; no build step.
//
// apiBase: where the account / sync / report server lives.
//   ''                          -> same origin as the page (the Mac server serves the app and /api)
//   'https://api.example.com'   -> app on GitHub Pages, API on the Mac through Cloudflare Tunnel
// When the API can't be reached the app still works fully offline; only account sync
// and error reports wait (reports queue on the device). See deploy/README.md.
window.APP_CONFIG = {
  apiBase: '',                    // e.g. 'https://api.<your-domain>'
  appName: 'Daybreak',
  tagline: 'SAT prep, one day at a time',
  version: '2.0.0',
  // Test-Date Pass price shown on the "What you get" page. null = "Price to be announced".
  // Payments are not wired up; this is display text only.
  passPrice: null,                // e.g. '$19 per test date'
  supportEmail: '',               // optional, shown in the FAQ if set
};
