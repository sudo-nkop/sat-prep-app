// Deployment config. Edit per deployment; no build step.
//
// apiBase: where the account / sync / report server lives.
//   ''                                  -> same origin as the page (local use: server/app.py
//                                          serves the app and /api)
//   'https://sat-api.constantinodev.com' -> production: the app is static on Cloudflare; the API is
//                                          the daybreak-api Worker + D1 for now, and later
//                                          server/app.py on the Mac (same address, no change here)
// When the API can't be reached the app still works fully offline; only account sync
// and error reports wait (reports queue on the device). See deploy/README.md.
window.APP_CONFIG = {
  apiBase: 'https://sat-api.constantinodev.com',
  appName: 'Conti\'s Review',
  tagline: 'Practice for the SAT, one day at a time',
  version: '2.0.0',

  // ---- Paywall and Test-Date Pass (js/paywall.js). See docs/LAUNCH_TODO.md, section 1.
  // The one switch. false: nothing is limited and no paywall shows (the live site today).
  // true: free accounts get freeLimits; a valid pass or early access on the account removes them.
  paywall: false,
  // Display text. null = "Price to be announced". Planned: '$2' per test date.
  passPrice: null,
  // Founding price shown instead of passPrice through launchUntil (YYYY-MM-DD, local date),
  // then it disappears by itself. Not planned at $2 (leave null).
  launchPrice: null,
  launchUntil: null,
  // Hosted checkout page (Paddle or Stripe). The app adds ?email=<account email>&test_date=<date>.
  // null = the buy button reads "Payments open soon". The app never takes card details itself.
  checkoutUrl: null,
  // Free plan: practice questions a day (timed sections count; full tests don't), full adaptive
  // tests in total, and how many of the weakest skills get drills.
  freeLimits: { questionsPerDay: 25, fullTests: 1, skills: 3 },
  // Grace period: until this many minutes of practice, the paywall also offers "Pay later".
  trial: { minutes: 120 },

  supportEmail: '',               // optional, shown in the FAQ and the legal pages if set
  // Who runs the app, shown on privacy.html, terms.html and refunds.html. Fill in before charging:
  // a name (person or company) and the country it's registered in. null = "an independent developer".
  operator: null,
  operatorCountry: null,
};
