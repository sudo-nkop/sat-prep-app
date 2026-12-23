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

  // ---- Paywall and Test-Date Pass (js/paywall.js). See docs/LAUNCH_TODO.md, section 1.
  // The one switch. false: nothing is limited and no paywall shows (the live site today).
  // true: free accounts get freeLimits; a valid pass or early access on the account removes them.
  paywall: false,
  // Display text. null = "Price to be announced". Planned: '$9' per test date.
  passPrice: null,
  // Founding price shown instead of passPrice through launchUntil (YYYY-MM-DD, local date),
  // then it disappears by itself. Planned: '$5' until '2027-03-06' (the 6 March 2027 SAT).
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

  supportEmail: '',               // optional, shown in the FAQ if set
};
