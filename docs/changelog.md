# Plates changelog (after the 8 phases)

Everything built after Brief v2 and Phases 1–8. The brief (`Plates Development Brief.md`) and `Plates Brief Changes.md` describe the original plan; this note is what changed since. Newest first. Schema changes need a Worker deploy (`cd backend; npx wrangler deploy`) before the app uses them.

## 2026-12-28 — Meal reminders, sleep Shortcut (needs a Worker deploy)

- Settings → Notifications: breakfast, lunch and dinner reminders at your times. Each is skipped once that meal has something logged.
- Sleep Shortcut: run it when you open an app, not by alarm or time (Health data can't be read while the phone is locked). Afternoon re-runs no longer shorten a saved night.

## 2026-12-28 — Light week

- Train has a Light week switch: for 7 days, workouts you start use 70% (or 60/80%) of your normal weights and are named "… (light day)".
- Light days don't change routine weights, "Previous", suggestions or stall checks, so the next normal week picks up where you left off. They still count for volume, sets and the rotation.
- The switch is kept on the phone (no Worker deploy needed).
- New activity level: Light to moderate (×1.46).

## 2026-12-21 — Targets update when you save settings

- Saving a goal or profile setting recalculates today's targets right away and shows before → after.
- The message says so when calories don't change (protein only moves protein/carbs).
- Activity level now counts: a change scales your expenditure by new ÷ old right away, fading over the look-back window (21 days) as new data takes over.
- A failed recalculation now shows an error instead of just "Saved".

## 2026-12-20 — Fix list: start weights, workout length, muscle bars, Shortcuts sleep, USDA search
- **Starting weights:** an exercise with no history (and no weight in the routine) gets an estimate instead of a blank. The estimate is a typical 8–12-rep weight as a fraction of your bodyweight, scaled by how strong you are on the lifts you've logged (`shared/startWeight.ts`). It's labeled "≈ estimated starting weight". Routine sets beyond what you did last time copy the set before them instead of staying blank. Adding or swapping an exercise mid-workout uses the same estimate.
- **Workout length:** tap **Duration** while working out to say how long it's been (the start time moves), or on a past workout to change its length.
- **Sets per muscle:** bars get brighter with more sets and glow at 8+ (one workout; the weekly view keeps its under/ok/over colors).
- **Sleep Shortcut:** when Health has no sleep yet, the reply says so plainly instead of echoing empty fields. `docs/shortcuts.md` now recommends a time-of-day trigger (the Watch takes a while to sync after waking).
- **USDA search:** USDA's JSON search started answering 400 to every query; Plates now falls back to the URL form, then to an unfiltered search. **Needs a Worker deploy.**

## 2026-12-08 — Invited testers (multi-user)
- A few invited testers can use the same deployment, each with their own name, passcode, time zone and Google Sheet in their own Drive. Setup and commands: `docs/testers.md`.
- The owner's login and stored data are unchanged. Testers' data lives under `u:<id>:` in KV; crons, Shortcuts keys, notifications, the rest timer and backups are per user.
- Testers' AI scans have a server-side monthly cap (default $1), since they bill to the owner's key.
- The login screen has **Signing in with a name?** for testers. If a different person signs in on the same phone, the previous person's local data is cleared.
- Time zone is per user. The owner's stays America/Chicago (override with the `OWNER_TZ` Worker var).
- **Needs a Worker deploy.** Deploy the Worker before the app. The new app works with the old Worker, but testers can't sign in until the Worker is updated.

## 2026-12-07 — Fix list: units, recents, protein, photo AI, Sheets busy
- **Household units:** the amount picker has a **More…** menu: tsp, tbsp, cup, oz, handful, piece. Exact when the label serving names the unit ("2 tbsp (32 g)" → 16 g/tbsp); otherwise a typical value for that kind of food, marked ≈ (`shared/units.ts`).
- **Recent foods:** ordered by how often and how recently you log them (each log counts ½ per 2 weeks of age; logs at the current meal count double). Top 10 shown, **Show N more** for the rest (up to 40).
- **Protein:** Today shows a **minimum** (0.7 g/lb, where the muscle-gain benefit levels off) and your **goal** (Settings, g/lb). The bar has a small tick at the minimum; the tag reads "min hit" then "goal hit". They were the same number before.
- **Photo AI:** the AI now writes what it sees first (every food, layer and topping, container, texture), with yogurt-vs-milk and real piece sizes (bacon strip ≈ 8–12 g) spelled out; effort raised from low to high (still well under a cent a scan). It also gives a rough kcal/100 g per food, and a database match whose calories don't fit (outside 0.6–1.65×) is rejected, so "bacon" can't land on a 120 kcal/100 g food again. An AI food saved earlier with a wrong match gets its nutrition fixed the next time it's matched. The match line shows kcal/100 g. *Why:* the bad numbers came from wrong database matches, not grams (30 g bacon logged as 37 kcal; "granola, low fat" stored with yogurt's nutrition).
- **"Google Sheets is busy":** Google allows ~60 reads a minute. Identical reads within 10 s now share one request (any write clears it), a rate-limited read retries once after ~9 s, and the Worker waits longer between rate-limit retries.

## 2026-11-18 — Cardio check
- **Cardio finisher** has a ✓. When ticked, finishing the workout adds "Cardio finisher done: <what>, <min> min" to the workout's notes (so History and the coach summary see it).

## 2026-11-18 — Warm-ups, athletic legs, tab bar fix
- **Warm-up / Cool-down cards** in every PPLUL workout and **ramp-up set chips** on the first big lift (see algorithm.md → Warm-ups).
- **Tab bar** could sit mid-screen after a swipe on iPhone: the page no longer scrolls (#app is the scroller), and any leftover shift is cleared when you come back to the app.
- Sheet: new **Athletic Legs** routine in PPLUL (pendulum squat, single-leg RDL, walking lunge, Nordic curl, Copenhagen adduction, paused calf raise, back extension, hanging leg raise); the original Legs routine is kept as is. 18 old single-dumbbell sets doubled (dumbbells logged as both combined). Training days Mon, Tue, Wed, Fri, Sat.

## 2026-11-18 — Gym change and weigh-in fixes
- **Lift records start** setting (set to 2026-08-01): records, PR pop-ups, stalls and bests ignore machine/cable/barbell sets from the old gym; dumbbell lifts keep all history. Nothing deleted.
- **Weigh-ins:** the latest one each day counts (was the average). Progress → Weight → **Recent weigh-ins** lists the last 14 with Delete (Undo available).
- Settings changed in the Sheet: activity level 1.375 → 1.55; the mistyped 185 lb weigh-in (Nov 18) soft-deleted.

## 2026-11-18 — Smarter food search
- **Best** tab merges FatSecret and USDA into one ranked list (`shared/searchRank.ts`): every typed word should match name or brand (plurals and word starts count; a whole word beats a prefix, so "eggs" ≠ eggplant); plain foods first unless you typed a brand; foods you've saved or logged get a boost; duplicates (same name + brand, calories within 5 %) and impossible entries (over 902 kcal/100 g, macros 50 % off the calories) are dropped; when 5+ results match every word, partial matches are hidden. Top 8 shown, "Show more" for the rest. FatSecret now returns 15 candidates (~16 of the 5,000 daily calls per search).

## 2026-11-18 — Rest timer sound
- The rest-timer alert is a soft rising chime (C–E–G sine tones, played twice, ~1.6 s) instead of high square-wave beeps (`frontend/src/sound.ts`).

## 2026-11-18 — FatSecret without an IP list
- FatSecret search now signs each request with OAuth 1.0 (same Client ID / Secret). OAuth 2.0 only works from whitelisted IPs, and the free plan can't whitelist every address, which a Cloudflare Worker needs.

## 2026-11-17 — Routine weights follow what you saved
- After a workout, each checked-off set's weight becomes the routine's planned weight, **up or down** (it used to keep the heavier one forever). Unchecked sets change nothing; new exercises only take weights from checked-off sets.
- Removed a 3-minute test "Push" workout from 2026-11-11 (Bench 225×12 ×2, 205×12), soft-deleted in the Sheet.

## 2026-11-17 — Training and fixes
- **PPLUL split** (Sheet, folder "PPLUL"): Push, Pull, Legs, Upper, Lower, 5 days, bulking, mostly 6–8 reps. See docs/training-plan.md.
- **PRs**: most weight moved in one set (weight × reps) is its own record and pops up live, so a lighter set with more reps can be a PR; several PRs can land on one exercise in one workout.
- **Train → muscle balance card**: Week / 2 weeks / Month switch, each compared with the period before; choice remembered.
- **Form tips**: Kelso shrug fixed (shoulder blades back, not up) plus ~20 exercises that were getting a look-alike's tips.
- **Coach instructions**: note on PPLUL exercise order (keep it; dips after the shoulder press; move a lagging muscle earlier; optional supersets on Upper).
- **Sleep Shortcut**: bed/wake read in any iOS format, including the raw [Health Samples] Start/End Date lists (bed = first, wake = last); the reply says when no times were sent or one couldn't be read.
- **Rest timer** only rises above the keyboard while a field is focused (it could stick mid-screen).
- **Settings**: the header no longer covers the top rows on iPhone.

## 2026-11-17 — AI coach (Claude app)
- **Settings → AI coach**: *Copy summary* builds a compact JSON of the last 4 weeks on the phone (calories/protein vs targets on complete days, partial-looking days left out, alcohol, weigh-ins and trend, check-ins, workouts vs planned, lifts with best est. 1RM vs before, stalls, pain notes, sleep, water, data flags). Paste it into a "Plates Coach" project in the Claude app; *Copy instructions* gives the project's instructions. No API cost, no new tab or Worker route. Setup: docs/coach-prompt.md. Code: `shared/coachSummary.ts`, `shared/coachPrompt.ts`.
- **Weight outliers**: weigh-ins more than 10 % from the median of nearby weigh-ins (±21 days, needs 2+) no longer move the trend weight or check-ins.

## 2026-11-16 — Fixes pt 2
- **Water** (schema v8, `Water` tab): meter on Today toward a goal (setting `water_goal_oz`, default half body weight in oz). Glass / bottle / big bottle, plus diet soda, sparkling water, coffee, Monster Zero Ultra, regular Monster (adds 210 kcal to Snack). Caffeine total shown.
- **Cardio finisher** card at the bottom of every workout: lighter after leg days, rotates by day, ~kcal from METs, a reason and a fact.
- **Reorder exercises** by dragging (sheet with ≡ handles) during a workout.
- **Protein minimum** tag on Today (g/lb × latest weigh-in), even before the first check-in.
- **1RM** now averages Epley and Brzycki and ignores sets over 10 reps.
- **Smith / free-weight pairs** added to the exercise library; "+ Create custom exercise" button in the picker.
- **Rest timer** sits above the keyboard; page shift after the keyboard closes is reset (iOS scroll bugs).
- Sleep endpoint says what it received when nothing is logged.

## 2026-11-16 — Search, notes, body map
- **FatSecret** search (restaurants, brands, generic foods) added as a tab (now merged into **Best**, see 2026-11-18). Off until its keys are set (docs/setup-guides.md).
- **Water**: Custom oz amount.
- **Pinned exercise notes**: 📌 Pin a workout note to the exercise; it shows every workout until you tap Resolve. Saved right away, so it survives a discarded workout.
- **Replace exercise** opens on the same muscle and lists the closest matches first (also in the routine editor).
- Menus and sheets in the workout sit above the rest timer bar.
- **Body map**: new MuscleMap artwork (MIT); muscles glow as their sets are checked off; male/female from Settings.

## 2026-11-14
- **Amount slider** replaces ½ / 1 / 1½ chips (logging, editing, combos, AI estimates).
- **Sleep** (schema v7, `Sleep` tab): `POST /shortcut/sleep` from an Apple Health Shortcut (docs/shortcuts.md §6); shown on Today, Progress → Sleep, and a short-sleep note in the workout logger.
- **Weigh-in reminder**: web push at a chosen time, repeating (default 8:45, up to 3×, every 45 min) until a weigh-in is logged. 15-minute cron.
- **Whole-meal portion**: scale a combo or an AI estimate.

## 2026-11-12
- **Combos** (schema v6, FoodLog `group_id`/`group_name`): combine foods into one named item; edit any part; AI photo meals auto-combine.
- **Drinks tab** (standard alcohol pours, counted); opens by itself Fri–Sun after 9 PM Central.
- **Form tips** on every exercise page (own wording, by movement pattern).
- Edit food page redesigned to match Add food; USDA search improvements; workout fixes (decimal entry, swipe-delete sets, body map); weights suggested from recent best.

## 2026-11-11 (after Phase 8)
- Serving-first amounts; routine folders; exercise library (~130 lifts); Day complete button; motion; Settings hub; swipe between tabs; progression suggestions, records, stall/deload, plate calculator; PR pop-ups; weekly Excel backups; archive tool; timeline view; iPhone Shortcuts (weight, quick log, summary, food → Health).
