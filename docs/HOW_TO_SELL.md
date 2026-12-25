# How to sell Conti's Review

A go-to-market plan for a solo builder with a small budget. Written 22 December 2026. Today the app is free during early access and has no payment system. This guide covers what to charge, what to build before charging, how to get the first users before the 6 March 2027 SAT, and what to say.

Numbers come from the sources listed at the end. Competitor prices were seen in search results on 22 December 2026. Several came from third-party price trackers rather than the vendors' own pages, and some vendor sites could not be opened from the research environment. Check a price on the vendor's site before quoting it publicly. Anything marked *estimate* is my guess, not a sourced fact.

---

## 1. Positioning: daily practice between official tests, for one payment

### The one paragraph

Conti's Review is Digital SAT practice for the weeks before a test date. A student enters their test date and gets a daily set of questions sized to the time left. When they miss a question, they see why their choice was wrong, not just which answer was right. It runs in a phone browser, works offline, and costs one payment that lasts until test day, with no subscription. It does not replace the free official practice tests from College Board. It is what you do on the days in between.

### Who buys

| Person | Role | What they care about |
|---|---|---|
| The student (mostly 15 to 18) | Finds it, uses it, decides whether it's worth it | "Is this faster than what I'm doing? Will it tell me what I keep getting wrong?" |
| The parent | Pays | "Is it a scam, a subscription trap, or a waste? Is it cheaper than a tutor?" |
| Tutors and school counselors | Recommend it | "Is the content correct? Is it free or cheap enough to recommend to everyone?" |

Plan for a student-finds, parent-pays funnel. Prepmedians, an SAT/ACT course that grew on TikTok, describes exactly this: teens find the videos, try a free module, and then ask a parent to buy [25]. Conti's Review doesn't build a special parent-payment flow: the student buys the pass from their own account, and the landing page and receipt make clear to whoever pays that it is one payment with no renewal.

### The core promise

> A daily set until test day, and an explanation for every wrong answer. One payment, no renewal.

### Why it beats free, and where free is better

Be honest about this in your own head and in public. Students will compare you to free official tools, and Reddit will tell them if you oversell.

**Free tools that set the bar**

- **Bluebook (College Board).** Free full-length adaptive practice tests built from real test material, scored, with review in My Practice and a link to Khan Academy practice [6]. College Board said it had seven full-length digital practice tests in 2025 [7] and listed a new full-length SAT practice test in spring 2026 [8]. I couldn't confirm today's exact count.
- **Khan Academy.** Free Digital SAT Math and Reading and Writing courses at three levels, made in partnership with College Board. Khan no longer runs full-length tests itself and sends students to Bluebook [10][11].
- **SAT Suite Question Bank.** More than 3,500 official questions with answer explanations, free and filterable by skill [9].

**Where free is better than Conti's Review**

- Official tests use real SAT questions and College Board's own scoring. The app's score range is an estimate from original questions. Tell students to take Bluebook tests for score checks.
- Khan has video lessons. Conti's Review teaches through explanations only. There are no lessons or videos.
- Free is free. A student with discipline and a laptop can do well with Bluebook, Khan and the Question Bank alone.

**Where Conti's Review is better**

| Conti's Review today | Why it matters |
|---|---|
| 6,678 original questions across all 33 skills, about 31% hard (501 hand-curated "core") | More volume than the official bank's 3,500+ for students who run out of fresh questions, and enough hard questions for high scorers |
| An explanation for each wrong choice, not just the right answer | The student learns which mistake they made, which is the point of practice |
| Countdown plan from the test date with a daily set | Answers "what should I do today?" without the student having to plan |
| Weak-topic insights with 10-question drills | Turns a pile of answers into "you miss Transitions most, practice these 10" |
| Phone-first PWA that works offline | Practice on the bus or with no signal; no app store needed |
| One payment per test date | No subscription to forget about, which parents like |

One honest caveat: a large question count alone does not set you apart. At least one App Store app already claims 6,500 questions and adaptive mock tests for $39.99 lifetime [24]. The pitch has to be the explanations, the daily plan and the price model, not the number.

---

## 2. Pricing: $2 per test date, a real free tier, and two hours of "pay later"

*Updated 23 December 2026: the price dropped from $19 to $9 and then to $2, and the free tier gained a pay-later grace period. Both are built into the app behind one switch (`APP_CONFIG.paywall` in `www/config.js`, off until launch).*

### What competitors charge

Prices as seen on 22 December 2026. Most were in search results, not checked at checkout.

| Product | Price | Model | Refund / guarantee |
|---|---|---|---|
| Bluebook, Khan Academy, SAT Question Bank | $0 | Free | n/a |
| Larry Learns (gamified daily practice) | Free tier of 3 five-question quizzes a day; "Ace" $19/month [23] | Subscription | not checked |
| 1600.io | $6.99/week, $19.99/month, $99.99/year (verified by a third party 7 Dec 2026) [19] | Subscription | not checked |
| App Store SAT apps | $5.99 to $11.99 a week; $6.99 to $49.99 a month; one lists $39.99 lifetime [24] | Mostly subscription | varies |
| UWorld SAT | Question bank from $99, course from $299, fixed 30 to 360 days access (third-party, checked 1 Dec 2026) [14] | Fixed-term pass | 7-day trial mentioned by some sources |
| Magoosh SAT | $129 for 12 months; $399 with on-demand classes [16] | Fixed-term pass | 7-day money-back and a 100-point improvement promise [16] |
| Kaplan SAT on demand | About $199 by most sources, $99 by one [18] | Course | not confirmed |
| PrepScholar Complete Online Prep | $397/year, $495 with AI assistant [15] | Annual | 5-day money-back; 160-point score guarantee with completion conditions [15] |
| Princeton Review SAT & ACT Self-Paced | From $499 [17] | Course | 7-day full refund window; "score higher or refund" with conditions [17] |
| PrepPros Ultimate Digital SAT Course | $99/month [20] | Subscription | not checked |
| Prep Expert (Shaan Patel) self-paced video course | $699 to $1,196 list, frequent discounts [22] | Course | not checked |
| Erica Meltzer books | $28.95 (Reading & Writing Test Book), $37.99 (Critical Reader, 6th ed.) [21] | One-time | n/a |
| Prepmedians | One payment or 3 payments; also month-to-month [25] | Course | 14-day full refund [25] |

What this shows: the cheap end is weekly or monthly subscriptions at $6 to $20 a month; the middle is $99 to $199 passes; the top is $400 and up. A one-time payment around the price of one prep book sits in a gap.

### Recommendation: a normal free tier, a $2 Test-Date Pass, and "pay later" for the first two hours

The model in one paragraph: the free plan has ordinary limits (25 practice questions a day, one full adaptive test, drills for the 3 weakest skills). When a student hits a limit they see a normal paywall. For their first **2 hours of practice**, that paywall also has a **Pay later** button that lets them keep going. Each time they use it, the paywall asks a little more directly. After 2 hours, Pay later goes away and the free limits apply for real. The free plan keeps working forever.

Why this shape:

- **The student tries the whole product before paying.** Two hours is about four or five days of the countdown plan, enough to take the full test, see the weak-topic report and feel the explanations. Students decide after using it, not from a feature table.
- **The ask happens when they're getting value.** The paywall shows at the moment they want more practice, not on the first screen.
- **It still converts like a real paywall.** After the grace period the limits hold, so there's a reason to buy, unlike a pure honor model, where most people never pay.
- **The free tier carries word of mouth.** 25 explained questions a day plus the plan is genuinely useful. Students recommend what their friends can use for free, and counselors can recommend it to everyone.

Why **$2**, flat, with no founding price (there's no meaningful discount below $2):

- Cheaper than a snack. A student can pay it without asking anyone, and it's a tiny fraction of any subscription in the table above or of one prep book [21].
- The running cost is tiny (a home Mac or the Cloudflare Workers free plan, see section 3), so even $2 pays for the product.
- **The fixed fee bites at this price.** Paddle takes about **$0.60** of a $2 sale (5% + 50¢), so you keep about $1.40, a 30% fee. Stripe Managed Payments would take about $0.43 (if the standard 2.9% + 30¢ card rate applies, plus 3.5%), leaving about $1.57. At $2, Stripe is worth choosing if your business is in a supported country.
- A price this low makes refunds and chargebacks rare and "one payment, no renewal" easy to believe.

What a season could look like, as an *estimate* only: 1,000 free users × 10% buying (a guess; the low price should lift it) × $2 ≈ $200 before fees, about $140 after Paddle. That covers hosting and the domain many times over, but it isn't income. If you later want more per sale, raise the price for new test dates; don't change it for people who already bought. I found no benchmark for the buying rate, so measure it.

### The escalating copy (keep it respectful)

The paywall's words change with the number of times Pay later was used. All of it lives in one array at the top of `www/js/paywall.js`:

| Showing | Says |
|---|---|
| 1st | "Conti's Review is free to try, and you can pay later." |
| 2nd | "Back again. That's a good sign. A Test-Date Pass is $2 and covers everything until your test day." |
| 3rd and later | "You've used Pay later N times. Conti's Review is built by one person. If it's helping, the pass keeps it going." |
| Last (under 15 minutes left) | "Last Pay later. After this, the free limits apply until you get the pass." |
| After 2 hours | "Your 2 hours of extra practice are used. Free practice continues tomorrow (25 questions a day), or get the pass for unlimited practice until <test date>." |

From the 2nd showing on, every paywall also says how much grace time is left ("You have about 47 minutes left"). There are no countdown timers, no guilt and no fake scarcity. A founding price is supported (`launchPrice`, `launchUntil`) but not used at $2.

**The risk:** escalating copy can tip into nagging. Rules: never insult, never imply the student is cheating the app, never show the paywall in the middle of a question or a timed section, and keep "Pay later" as visible as "Get the pass". If students complain about the tone in reports or reviews, soften the copy first, before touching the limits.

### Where the free/paid line goes (built, behind the switch)

| Feature (exists today) | Free | Test-Date Pass |
|---|---|---|
| Practice with explanations for every answer | 25 questions a day (local date; resets at midnight) | Unlimited, all 6,678 |
| Countdown plan and daily set | Included; the daily set counts toward the 25 | Included |
| Timed R&W and Math sections | Included; they count toward the 25 (a section can start while any free questions are left and is never cut off) | Unlimited |
| Full adaptive test with estimated range and mistake review | 1 | Unlimited |
| Weak-topic report and drills | Your 3 weakest skills | Every skill |
| Endless mode | Counts toward the 25 | Unlimited |
| Cheatsheets, history, offline | Included | Included |
| Account and progress sync | Included | Included |
| First 2 hours of practice | Pay later past any limit | n/a |

All numbers are config (`freeLimits`, `trial.minutes`), and the "What you get" table reads them, so the table and the limits can't disagree.

Why only one free full test is fine: Bluebook gives free official full tests [6], so a student who wants more full tests can get them free. On practice-test days the plan card says so once the free test is used. The app's paid value is the volume of explained practice and drills between those tests. Say so openly. It builds trust.

### Rules for the pass

- It lasts until the end of the test day in the student's time zone, as the FAQ says. Nothing renews.
- The student buys it from their own account. There's no "ask a parent to pay" flow; whoever pays sees a one-time charge with a clear name on the receipt.
- Allow one free date change. Students switch dates, and College Board sometimes cancels sessions. Being generous here prevents refund requests.
- Cap a single pass at 9 months so nobody enters a date two years away. *(9 months is my suggestion, not a market figure.)*
- School Day students (about 1.36 million of the class of 2025 tested through SAT School Day [3]) don't choose the date. Let them type their school's date.
- No retake add-on: at $2 a second pass is already cheap.

### What to track

Count these weekly (first-party analytics, section 3 item 10): paywall shown, Pay later used (1st, 2nd, 3rd+), grace period finished, checkout started, purchase, refund. The two numbers that matter most:

- **Pay later → purchase rate**: of students who used Pay later at least once, how many bought within 14 days. If it's high, the trial works; if almost nobody buys after the grace period ends, the free tier may be too generous or the copy too soft.
- **Refund rate**: if refunds climb after the 3rd+ copy goes live, the asking is pushing people into regret purchases. Soften it.

### Refunds

**7 days, any reason, from the purchase date.** This matches Magoosh and Princeton Review's 7-day windows [16][17] and is close to PrepScholar's 5 days [15]. At $2, a refund costs you less than a chargeback, and with a merchant of record the refund is one click in their dashboard.

**No score guarantee.** The big companies' guarantees come with completion conditions and need official score reports [15][17]. You can't verify any of that cheaply, and a guarantee invites the exact "guaranteed score increase" language you want to avoid.

### Family, tutor and school pricing

| Buyer | Offer | Notes |
|---|---|---|
| Siblings | Second pass half price | Add later; needs a coupon code only |
| Tutors | Free tutor account. Pack of 10 passes for $60 ($6 each) *estimate* | There's no tutor dashboard yet. Tutors assign drills by skill name and students report back. Don't promise a dashboard you haven't built |
| Schools and counselors | Free for a pilot class. Later, a per-student price per season (*estimate:* $3) | Counselors are stretched (372 students per counselor nationally in 2024–25 [35]) and tend to recommend free tools that work for every student. The free tier already is one |
| Early-access users | Free pass for their next test date | Thank-you for testing. They're also your first honest reviewers. Grant it with `python3 server/app.py grant-pass <email> <date>` |

---

## 3. What to build before charging

The server already stores an `entitlements` JSON field on each user (`server/app.py`, default `{'plan': 'free', 'earlyAccess': True, 'pass': None}`, with the comment "Stripe webhooks will write here"), and the client already reads `auth.entitlements` in `www/js/account.js`. Most of the plumbing exists, and the gating is now built (`www/js/paywall.js`, off until `APP_CONFIG.paywall` is set). What's missing is the payment account, the webhook and the legal pages.

### Choose a merchant of record, not plain Stripe

A merchant of record (MoR) is the legal seller. They charge the card, collect and pay sales tax and VAT around the world, send the receipt, and handle refunds and disputes. For a solo seller, possibly outside the US, selling to buyers in many countries, this removes most of the tax work.

| Option | Fee (as reported) | Fee on a $2 sale (*estimate*) | Notes |
|---|---|---|---|
| **Paddle** | 5% + 50¢ per transaction, no monthly fee [33] | about $0.60 (30%) | Independent MoR. Good default if your business isn't in a Stripe Managed Payments country |
| **Stripe Managed Payments** | 3.5% on top of normal Stripe processing fees, charged on the amount including tax [32] | about $0.43 if the standard US card rate of 2.9% + 30¢ applies (I didn't re-check that rate here) | Your business must be in a supported location: US, Canada, most of Europe including the UK, Australia, Hong Kong, Japan, Singapore [32]. Buyers from 195+ countries; local methods such as UPI in India at their own fee [32] |
| Lemon Squeezy | n/a | n/a | **Don't use it.** It closed new sign-ups on 16 November 2026 and stops processing payments on 31 March 2027; it points sellers to Stripe Managed Payments [31] |

Either Paddle or Stripe Managed Payments is fine. Pick by where your business is registered.

### Checklist

Effort is for one developer who knows this codebase. All figures are *estimates*.

| # | Task | Where | Effort |
|---|---|---|---|
| 1 | Create the MoR account and one product, "Test-Date Pass" at $2 | MoR dashboard | half a day, plus their review time |
| 2 | Hosted checkout link carrying the user's id and test date as custom data. **Done in the app:** set `checkoutUrl`; the buy button adds `email` and `test_date` | `www/config.js` | minutes, plus the provider's passthrough format |
| 3 | Webhook endpoint: verify the signature; on payment call `with_pass(ent, test_date, order_id)` (writes `pass: {until, kind: 'test-date', orderId}` and `plan: 'pass'`); on refund or chargeback call `without_pass`. The helpers, the shape and a `grant-pass` admin command exist on both backends (`server/API.md`) | `server/app.py`, `workers/src/api.js` | 1 to 2 days |
| 4 | ~~Gate the free limits from section 2~~ **Done** (`www/js/paywall.js`, behind `APP_CONFIG.paywall`). On launch day: set `paywall: true` and turn `earlyAccess` off for new sign-ups | `www/config.js`, `server/app.py` | minutes |
| 5 | Pass expiry at end of test day, one free date change | server and `js/plan.js` | half a day |
| 6 | **Real password reset by email.** Today the app says "send a report with your email and we'll reset it." A paying customer locked out will ask for a refund | `server/app.py` plus an email sender | 1 to 2 days |
| 7 | Server reliability. The API runs on a Mac at home behind a Cloudflare Tunnel. Practice works offline when it's down, but webhooks and logins don't. Check how long your MoR retries webhooks, or move the API to an always-on free host first (the brief mentions the Cloudflare Workers free plan) | `deploy/` | varies, 1 to 3 days |
| 8 | Privacy policy, terms of sale and refund policy pages, linked from checkout and sign-up. Your MoR will ask for these | `www/` | 1 day |
| 9 | Age check at sign-up: "I am 13 or older." Under-13s can use the app without an account (everything stays on the device), but can't create one. See section 6 | `www/js/account.js` | half a day |
| 10 | First-party analytics: a small `/api/event` table counting sign-ups, plan created, first 10 answers, paywall shown, checkout started, purchase, refund. No third-party trackers, which keeps consent simple. Ask for consent where your privacy policy says you will | `server/app.py` | 1 day |
| 11 | Set `supportEmail`, `passPrice: '$2'` and `checkoutUrl` in `www/config.js` | `www/config.js` | minutes |
| 12 | Fix the landing page: it says "About 5,000 questions"; the bank has 6,678 | `www/landing.html` | minutes |

Total: roughly two to three weeks of focused work (*estimate*). Payments can be switched on in early February 2027, before students start their final push for the 6 March test.

A note on client-side gating: a determined student can bypass limits enforced in the browser. At $2 that's acceptable. Don't spend time on DRM.

---

## 4. Launch plan around real SAT dates

### The calendar

| Test date | Registration deadline | Late deadline | Status |
|---|---|---|---|
| 6 March 2027 | 19 February | 23 February | Confirmed [1][2] |
| 1 May 2027 | 16 April | 20 April | Confirmed [1][2] |
| 5 June 2027 | 21 May | 25 May | Confirmed [1][2] |
| 28 Aug, 18 Sep, 2 Oct, 6 Nov, 4 Dec 2027 | | | Anticipated; College Board sources disagree on the October date [1] |

There is no spring 2027 August date and no January date.

### When students buy

I found no survey of when students start preparing. Advice ranges from 4 to 12 weeks (Princeton Review [13]) to at least 2 to 3 months (College Board's help center [12]). Treat the 4 to 8 weeks before each test date as buying season, with a spike in the last two weeks. For 6 March that means **now through February**. Winter break, when students have free time, is the right moment to start.

### Market size

- 2,004,965 students in the class of 2025 took the SAT at least once, and 97% took it digitally [3][4]. About 1.36 million tested through SAT School Day [3].
- India: about 25,000 to 30,000 SAT takers a year, per College Board data cited by Deccan Herald [5]. I couldn't find a total for all international test takers.

### Days 1 to 30 (22 December 2026 to 21 January 2027): free users and feedback

Payments stay off. The goal is 200 to 500 students using it and telling you what's broken (*estimate*).

| Channel | What to do | Cost |
|---|---|---|
| Short video (TikTok, Reels, YouTube Shorts) | Post one video a day for 30 days. Format: one hard question on screen, pause, show the trap answer and why it's wrong, then "full explanation and 6,000 more on daybreak [link]". Film the phone screen. Indie app founders report short "showcase" videos (product first, explanation after) as their main free growth channel [27]. A New Jersey SAT TikTok tutor found that videos posted the night before a test got the most views [26] | $0 (a phone and a $15 tripod if you don't have one) |
| Reddit (r/SAT, r/ApplyingToCollege) and Discord SAT servers | Read each community's rules first; many ban self-promotion or allow it only in set threads [28]. Spend two weeks answering questions with no links. Then one honest "I built this, it's free, please break it" post where allowed. Offer a free pass to anyone who finds a real error through the in-app Report button | $0 |
| Friends, younger siblings, local students | Ask 10 real students to use it for a week and watch two of them use it in person | $0 |
| Content fixes | Read every error report daily. Fix and ship within 48 hours. Thank the reporter | $0 |
| Build | Items 1 to 9 from the checklist | $0 |

### Days 31 to 90 (22 January to 21 March 2027): turn on payments and ride the March test

| When | Action |
|---|---|
| By 1 February | Payments live (`paywall: true`) at $2. Early-access users get their free pass |
| 1 to 19 February | "Registered for March 6? Here's a 30-day plan" videos. Push the free countdown plan; the paywall appears naturally when practice passes 25 a day, and new students get two hours of pay later first |
| 19 to 23 February (registration and late deadline) | Remind followers to register; this is a natural hook, and people who just registered are deciding how to prepare |
| Ongoing | SEO pages (below). Tutor and counselor outreach (below) |
| 5 March | Night-before video: "5 things to check before tomorrow" (calm, practical, no hard sell) |
| 7 to 21 March | Retake push for 1 May (registration closes 16 April) and 5 June (closes 21 May). Remind March buyers that a new pass for the retake date is $2. Ask buyers for an honest one-line review, with permission to quote them by first name |

**SEO pages, one per skill.** Make 33 static pages (for example `/skills/transitions`), each with one original sample question, the full wrong-answer explanation, a short "how this skill is tested" note and a "practice 10 of these" button that opens the drill. They're plain HTML in `www/`, so hosting stays free. Expect them to take months to rank. Larry Learns already runs many SAT landing pages of this kind [23], so this channel is competitive and slow. Start it now because it compounds.

**Tutors.** Independent SAT tutors charge by the hour and need homework. Offer a free tutor account and the 10-pass pack. Find them through local listings and the tutor TikTok accounts already in this space [26]. Ten tutors who each assign Conti's Review to five students is 50 engaged users who were sent by someone they trust.

**Counselors.** Email 20 high school counselors you can reach (your old school, friends' schools). Offer free access for their students this spring. Don't ask them to sell anything.

**International students.** The PWA works offline and on slow connections, which matters in many countries. Stripe Managed Payments supports local methods such as UPI in India [32]. Post in study-abroad communities and WhatsApp and Telegram groups where allowed. A GRE prep site got about 1,000 Telegram group members in a week by sharing the group link in Facebook groups (self-reported, 2019) [27]. Consider a lower regional price later, once you see where buyers come from.

**Paid ads: not yet.** Don't spend on ads until you know your free-to-paid rate. A $2 sale can't carry any ad cost.

### 90-day budget

| Item | Cost |
|---|---|
| Domain (already planned) | about $10 to $11/year |
| Hosting | $0 (GitHub Pages, Cloudflare Tunnel or Workers free plan) |
| Payment fees | about $1.45 to $1.50 per sale, taken from revenue (*estimate*) |
| Tripod or phone stand | $0 to $15 |
| Optional: a lawyer's look at the privacy policy and terms | varies; the biggest optional cost |
| **Total out of pocket** | **under $30 without legal review** |

### What to track (weekly, in a spreadsheet)

| Metric | Definition | Why |
|---|---|---|
| Activation | % of new users who set a test date and answer 10+ questions on day 1 | Shows whether the first visit lands |
| Day-7 retention | % of new users who answer a question 7 days later | Shows whether the plan brings them back |
| Free → paid | Passes sold ÷ users who hit the paywall | The number that decides the price |
| Refund rate | Refunds ÷ passes sold | Rising refunds mean the free tier oversold or content has problems |
| Dispute rate | Chargebacks ÷ passes sold | Card networks watch this; Visa's monitoring program merged fraud and disputes into one measure in 2025 [37]. Keep refunds easy so disputes stay near zero |
| Error reports | Reports per 1,000 questions answered, and time to fix | Content quality is the product |
| Source | Where each sign-up came from (ask in one tap at sign-up) | Tells you which channel to double |

I didn't find trustworthy benchmarks for these in test prep. Set your own baseline in the first month and try to beat it.

---

## 5. Copy you can use

Plain and honest. No "guaranteed", no "official", no fake numbers.

**Landing page hero**

> Practice for the SAT®, one day at a time.
>
> A daily set of Digital SAT questions until your test date. When you miss one, you see why your answer was wrong.

**What you get (3 bullets)**

- 6,678 original Digital SAT questions across all 33 skills, each with an explanation for every wrong choice.
- A daily plan that counts down to your test date, plus drills on the skills you miss most.
- Adaptive practice tests with an estimated score range and a full review of your mistakes. Works offline on your phone.

**Pricing line**

> Practice free every day. Add the Test-Date Pass for $2: everything, until the end of your test day. One payment, no renewal. 7-day refund, no questions asked.

**App Store–style short description** (80 characters or fewer, for Google Play or a PWA directory)

> Digital SAT practice with a daily plan and an explanation for every wrong answer.

**Three short-video hooks**

1. "This is the answer most people pick on this SAT question. It's wrong, and here's the exact trap." (Show a hard Transitions or Craft and Structure question.)
2. "Your SAT is in 30 days. Here's what 30 minutes a day actually looks like." (Screen-record the countdown plan and one daily set.)
3. "I built a free SAT app because I wanted to know why I got questions wrong, not just that I did." (Founder story, 20 seconds, then one example question.)

**Message to tutors and counselors**

> Hi [name],
>
> I make Conti's Review, a Digital SAT practice app that runs in a phone browser. It has 6,678 original questions, and every wrong answer choice has its own explanation. Students enter their test date and get a daily set, plus drills on the skills they miss most.
>
> I'd like to give your students free access for the spring. There's nothing to install, and they can use it without an account. If you or a student spots an error, the Report button on each question comes straight to me, and I fix things within two days.
>
> It's not made by or affiliated with College Board, and it doesn't replace the official Bluebook practice tests. It's for the days in between.
>
> Would a link for your students be useful? Happy to set up a 10-minute call.
>
> [Your name], [link]

**Trademark line on every page and in video descriptions** (already in the app; keep it)

> SAT® is a trademark registered by the College Board, which is not affiliated with, and does not endorse, this product.

**Words to avoid:** "official", "real SAT questions", "guaranteed", "raise your score by X points", "accurate score prediction", "College Board-approved".

**Score-estimate wording:** keep the current FAQ text ("It's a rough range… your real score can fall outside it"). Put "Estimated range" next to the number, never "Your SAT score".

---

## 6. Risks and how to handle them

| Risk | What could happen | What to do |
|---|---|---|
| Free official tools are good enough | Students use Bluebook, Khan and the Question Bank and never pay | Don't fight them; recommend them. Sell the daily plan, the explained mistakes and the convenience. Keep the free tier useful so people stay long enough to see the value |
| College Board trademark | A complaint about how "SAT" is used | Follow College Board's guidelines: refer to the SAT as fair use, use their template disclaimer, don't combine the SAT mark with your brand or logo (their example of acceptable phrasing is "Smith's App for the SAT® Exam"), and never reproduce official test material in a commercial product [29]. Big competitors carry similar lines; Kaplan's says College Board "was not involved in the production of, and does not endorse, this product" [30]. The brand is "Conti's Review" and SAT only describes the exam. Never put "SAT" in the brand, a social media name or a domain. **Open:** the address sat.constantinodev.com still has it |
| Content errors | A wrong answer key gets posted on Reddit; trust drops | The in-app Report flow already queues reports offline with the question ID. Read reports daily, fix within 48 hours, run `scripts/check_questions.py` on every change, bump `CACHE` in `www/sw.js`, and say publicly that you fix reported errors fast. Reward reporters with a free pass |
| Under-13 users | COPPA applies to children under 13. The FTC's amended COPPA Rule took effect on 23 June 2025, with most compliance due by 22 April 2026 [34] | Accounts only for 13+ (checklist item 9). Under-13s can still use the app with everything stored on their device and nothing sent to your server. Don't run third-party ad trackers |
| Student data in general | Teens' email addresses and practice data on your server | Collect only what's needed (email, password hash, progress; already the case). Account deletion already exists. Write a plain privacy policy. I did not research state laws (for example California's rules for minors); check them, or have a lawyer review once revenue allows |
| Minors and payments | A teen buys with a parent's card without asking; the parent disputes it | Terms say the buyer must be an adult or have a parent's permission, and the receipt names Conti's Review clearly. Easy 7-day refunds so parents ask you instead of their bank |
| Chargebacks | Disputes cost fees and can get an account reviewed | The MoR handles disputes, but keep the rate near zero: clear receipt name, no subscription, fast refunds. Card networks track dispute ratios [37] |
| Seasonality | Sales cluster in the weeks before each date and drop after | Expected. Plan content around the calendar in section 4. *My assumption, not sourced:* fall dates are mostly seniors' last attempts and spring mostly juniors; check it against the test dates users enter. Use quiet weeks to write questions and SEO pages |
| Server at home goes down | Webhooks fail during a sales spike; buyers don't get their pass | Checklist item 7. Also offer a manual "I paid but nothing unlocked" path through the Report sheet |
| Payment provider changes | Your MoR changes terms or closes, as Lemon Squeezy did [31] | Keep the entitlement logic provider-neutral: store `orderId` and `provider` in `entitlements`, so switching is a new webhook, not a rewrite |
| App stores | You may want an App Store listing later | Not needed: the PWA installs from the browser. If you list later, Apple takes 15% under its Small Business Program for developers under $1 million [36] |

---

## 7. Do this next week (22 to 31 December 2026)

1. **Fix the landing page number.** Change "About 5,000" to the real count in `www/landing.html`. (10 minutes)
2. **Set `supportEmail`** in `www/config.js` to a real address you check. (5 minutes)
3. **Decide the price.** Decided: $2 per test date (no founding price), 7-day refund, 2 hours of pay later. Don't revisit it until you have a month of data.
4. ~~**Edit `PLAN_ROWS`** so the countdown plan is free.~~ Done, along with the paywall itself (off until launch).
5. **Open a Paddle account, or Stripe Managed Payments if your business is in a supported country.** Not Lemon Squeezy. Start their verification now; it can take days.
6. **Write the privacy policy and terms** in plain language: what you store, how to delete it, refund rule, 13+ for accounts, not affiliated with College Board.
7. **Film and post 5 short videos** using the hooks in section 5. Post daily through winter break.
8. **Join r/SAT and two SAT Discord servers.** Read the rules. Answer 10 questions with no links.
9. **Message 10 students and 5 tutors or counselors** you know with the template above. Ask for feedback, not money.
10. **Start a metrics spreadsheet** with the seven rows from section 4 and fill it in every Sunday.
11. **Plan the build.** Put checklist items 1 to 8 into two weeks of January so payments are live by 1 February.

---

## What I couldn't verify

- College Board's own pages (dates, Bluebook, Question Bank, newsroom) couldn't be opened from the research environment. Their content here comes from search-result summaries of those pages. Test dates also match Magoosh's 2026–27 calendar page [2].
- The exact number of full-length Bluebook tests today (seven in 2025, at least one added in spring 2026 [7][8]).
- Most competitor prices came from search snippets and third-party price trackers (some say "verified" on a date in December 2026), not from checking out on each vendor's site. Kaplan's and Princeton Review's SAT-only prices were inconsistent across sources.
- No source gave a free-to-paid conversion rate, refund rate or retention benchmark for test-prep apps. Those targets are left for you to set from your own data.
- No survey data on how many weeks before a test students buy prep; only provider advice.
- Total international SAT takers (only India's figure was found).
- r/SAT's specific self-promotion rules; read the sidebar yourself.
- Whether Paddle's buyer terms set a minimum buyer age; the search found no such clause.
- State student-privacy laws beyond COPPA were not researched.
- Stripe's standard card rate (2.9% + 30¢ in the US) was not re-checked; the 3.5% Managed Payments fee was.

---

## Sources

Seen 22 December 2026 unless noted.

1. College Board, SAT Suite Test Dates and Deadlines (via search results; page not reachable from the research environment). https://satsuite.collegeboard.org/sat/dates-deadlines
2. Magoosh, SAT Test Dates 2026–2027. https://magoosh.com/sat/sat-test-dates-find-best-date/
3. College Board Newsroom, "SAT participation: class of 2025 surpasses 2 million test takers" (30 Sep 2025). https://newsroom.collegeboard.org/sat-participation-class-2025-surpasses-2-million-test-takers-first-time-2020
4. College Board, 2025 Total Group SAT Suite of Assessments Annual Report. https://reports.collegeboard.org/media/pdf/2025-total-group-sat-suite-of-assessments-annual-report%20ADA-v0.2.pdf
5. Deccan Herald, "Over 70% of Indian SAT takers send scores to US, but the number is falling." https://www.deccanherald.com/education/over-70-of-indian-sat-takers-send-scores-to-us-but-the-number-is-falling-4176577
6. College Board, Full-Length Digital Practice Tests on Bluebook. https://satsuite.collegeboard.org/practice/practice-tests/bluebook
7. College Board Forum 2025, "A new era of relevance, reach and readiness for the SAT." https://allaccess.collegeboard.org/new-era-relevance-reach-and-readiness-sat
8. Bluebook, New and updated features. https://bluebook.collegeboard.org/test-admin/new-updated-features
9. College Board, SAT Suite Question Bank overview. https://satsuite.collegeboard.org/k12-educators/tools-resources/question-bank/overview
10. Khan Academy Help Center, Helping your students prepare for the Digital SAT on Khan Academy. https://support.khanacademy.org/hc/en-us/articles/23298985511821-Helping-your-students-prepare-for-the-Digital-SAT-on-Khan-Academy
11. Khan Academy, Official SAT Prep. https://www.khanacademy.org/digital-sat
12. College Board Help Center, When should my child start preparing for the SAT? https://satsuite.collegeboard.org/help-center/when-should-my-child-start-preparing-for-sat
13. Princeton Review, How to study for the SAT. https://www.princetonreview.com/sat-study/how-to-study-for-the-sat
14. Larry Learns, UWorld SAT/ACT cost (verified on collegeprep.uworld.com 1 Dec 2026). https://www.larrylearns.com/uworld-sat-act-cost and UWorld SAT: https://collegeprep.uworld.com/sat/
15. PrepScholar pricing and FAQ. https://www.prepscholar.com/sat/s/pricing and https://www.prepscholar.com/sat/s/how-it-works2/faq
16. Magoosh SAT plans. https://sat.magoosh.com/plans and https://www.larrylearns.com/magoosh-sat-act-cost
17. Princeton Review, SAT & ACT Self-Paced and guarantee terms. https://princetonreview.com/college/sat-selfguided-course and https://www.princetonreview.com/legal/guarantee
18. Kaplan SAT prep cost (verified on kaptest.com 4 Dec 2026). https://www.larrylearns.com/kaplan-sat-prep-cost and https://www.kaptest.com/sat/best-sat-prep-courses
19. 1600.io prices (verified 7 Dec 2026). https://www.larrylearns.com/alternatives/1600-io and https://1600.io/p/products
20. PrepPros, Ultimate Digital SAT Course. https://preppros.squarespace.com/sat-course
21. Barnes & Noble, Reading & Writing Test Book: Digital SAT (Meltzer). https://www.barnesandnoble.com/w/reading-writing-test-book-erica-l-meltzer/1144056078 and Book & Mortar, The Critical Reader, 6th ed. https://bookandmortar.com/products/the-critical-reader-sixth-edition-the-complete-guide-to-sat-reading-erica-meltzer-paperback
22. Prep Expert. https://prepexpert.com/ and ThePricer, How much does Prep Expert cost. https://www.thepricer.org/how-much-does-prep-expert-cost/
23. Larry Learns, Free SAT prep app and daily practice pages. https://www.larrylearns.com/free-sat-prep-app and https://www.larrylearns.com/sat-daily-practice
24. App Store listings: SAT EXAM PREP 2026 https://apps.apple.com/app/id6740321682 ; SAT® Exam Prep 2026 (SuperTest) https://apps.apple.com/us/app/-/id6451101241 ; SAT Prep Guide 2026 – SatFocus https://apps.apple.com/app/id6738945525 ; SAT Prep: Practice & Score https://apps.apple.com/mo/app/id6780398995 ; SATellar https://apps.apple.com/app/id6762492370
25. My Wife Quit Her Job podcast, episode 404 with Kalyan Mazumder (Prepmedians). https://mywifequitherjob.com/episode404/ and Prepmedians pricing https://prepmedians.com/pricing
26. Montclair State University clipping, "@leonthetutor: the TikTok teen who's making every minute count." https://researchwith.montclair.edu/en/clippings/leonthetutor-the-tiktok-teen-whos-making-every-minute-count-montc-2/
27. PreparingForGRE team, "How we reached our first 1000 users" (2019, self-reported). https://medium.com/@aliasav/how-we-scaled-to-our-first-1000-users-fff4f041005b ; general indie short-video and Reddit advice: https://dev.to/hotdogerino/here-are-the-strategies-i-used-to-get-my-first-1000-users-on-my-app-as-an-indie-app-developer-32b2
28. Redship, Reddit self-promotion rules 2026. https://redship.io/blog/reddit-self-promotion-rules-2026
29. College Board, Trademark guidelines. https://privacy.collegeboard.org/copyright-trademark/guidelines
30. Kaplan, Trademark directory (competitor disclaimer wording). https://kaplan.com/trademark-directory
31. Tech Startups, "Stripe shuts down Lemon Squeezy… until March 2027 to migrate" (16 Nov 2026). https://techstartups.com/2026/11/16/stripe-shuts-down-lemon-squeezy-just-two-years-after-acquisition-giving-businesses-until-march-2027-to-migrate and Checkout Page, Lemon Squeezy is shutting down. https://checkoutpage.com/blog/lemon-squeezy-shutting-down
32. Stripe, Managed Payments pricing and eligibility. https://support.stripe.com/questions/managed-payments-pricing and https://docs.stripe.com/payments/managed-payments/eligibility
33. Rework, Paddle vs Lemon Squeezy 2026. https://resources.rework.com/tools/billing-revenue/paddle-vs-lemon-squeezy
34. Federal Register, Children's Online Privacy Protection Rule (22 Apr 2025). https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule
35. American School Counselor Association, student-to-school-counselor ratios 2024–25. https://www.schoolcounselor.org/getmedia/62807f33-a020-4c4f-ac6f-bf284803fd97/pr_ratios-24-25.pdf and K-12 Dive. https://www.k12dive.com/news/more-students-have-access-to-school-counselors/812609/
36. Apple, App Store Small Business Program. https://developer.apple.com/app-store/small-business-program/
37. Stripe Docs, Dispute and fraud monitoring programs. https://docs.stripe.com/disputes/monitoring-programs
