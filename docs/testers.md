# Invited testers (multi-user)

Plates can have a few invited testers on the same deployment. Each tester has their own name and passcode, and their own Google Sheet in their own Google Drive. Settings, Shortcuts key, notifications, rest timer, weigh-in reminder and backups are per person too. The owner (you) signs in exactly as before, with no name.

## How it works
- **Users:** a tester's record lives in KV at `user:<id>`. It holds their name, passcode hash, time zone, monthly AI cap and whether they're disabled. The owner has no record and uses `PASSCODE_HASH` as before.
- **Data:** a tester's keys are stored under `u:<id>:`. The owner's keys stay unprefixed, so nothing had to move. See `backend/src/users.ts`. The tests in `backend/test/multiuser.test.ts` fail if any tester data lands outside that prefix.
- **Sessions:** a tester's session token includes their id. Disabling or removing a tester signs them out right away.
- **AI:** testers' scans bill to **your** Anthropic key. Each tester has a server-side monthly cap (default $1). Spend is counted in KV, not only in their Sheet, because they could edit their Sheet. They can lower the cap in Settings but can't raise it.
- **Time zone:** each tester has their own time zone for "today", meal times, reminders and their Sheet.

## One-time Google setup (you)
Testers sign in to Google through your Google Cloud OAuth app (scope: `drive.file`, which only covers files Plates creates).
1. Go to Google Cloud console → **Google Auth Platform** → **Audience**.
2. If **Publishing status** is **Testing**, add each tester's Gmail under **Test users**. In Testing mode, Google sign-ins expire after 7 days, so they would have to reconnect weekly.
3. Alternatively, choose **Publish app**. An app that only asks for `drive.file` doesn't need Google's review.

## Add a tester
Deploy the Worker first (`cd backend; npx wrangler deploy`). Then, in PowerShell:

```powershell
cd C:\dev\plates\backend; npm run users -- add sam --tz America/New_York --cap 1
```

This prints a generated passcode once; add `--type` to type one yourself instead. Send them, privately:
- the link `https://yzxne.github.io/plates/?user=sam`. This fills in their name on the login screen.
- their passcode.
- these steps: open the link in Safari, then **Share → Add to Home Screen**. Log in, then open **Settings → Connect Google → Create my Plates sheet**.

## Manage testers
| Command (`npm run users -- …` in `backend/`) | Does |
|---|---|
| `list` | everyone, with cap, time zone, status |
| `passcode sam` | new passcode; signs out their devices |
| `cap sam 2` | monthly AI cap in USD (0–20) |
| `tz sam America/Denver` | time zone |
| `disable sam` / `enable sam` | block / unblock; disabling signs them out within about a minute |
| `remove sam` | deletes their record and all their stored data in KV. Their Google Sheet stays in their Drive. |

## Tell testers
- Their food log lives in **their** Google Drive. You don't see it there.
- As the owner of the server, you *could* technically read it: the server holds their Google access, and you control the server. Be upfront about that.
- AI photo scans are limited to their monthly cap.
