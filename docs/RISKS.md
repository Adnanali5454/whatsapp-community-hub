# The ban risk, honestly

Community Hub reaches your groups and communities through the WhatsApp Web protocol, the same way WAHA, Evolution API and similar tools do. WhatsApp does not allow this in its terms, and it **can restrict or permanently ban a number** that behaves like automation. There is no setting that makes this risk zero. Meta's official Business API cannot post into existing communities or groups (its Groups API only covers groups the business number creates itself, with a small member limit, and there is no Communities or Channels API), so for communities this is the only route.

## What reduces the risk (all built in, all adjustable in Settings, Safety)

- **A dedicated number, on its own SIM.** Never your main number. Expect it to be expendable.
- **Warm-up.** A new number starts at 3 posts a day and grows to the normal limit over 14 days.
- **Human-like timing.** A random wait between sends (45 to 120 s by default), "typing..." shown before each message, no bursts.
- **Limits.** Per number per hour and per day, and per group per day (default 3). Members should not feel spammed.
- **Quiet hours.** Nothing is sent at night in your time zone.
- **A duplicate guard.** Near-identical text to the same group inside 24 hours is refused. Use "Rewrite in other words" or the AI plan to vary a campaign.
- **A circuit breaker.** After 3 refused sends in a row the number pauses itself and the owner is emailed (if email is set up).
- **An emergency stop** for every number at once (System page).
- **Only groups you administer or belong to, and only the ones you switch on.** The tool never messages individuals and never adds people.

## What you can do

- Post things members want. Reports and replies from members are what get numbers banned.
- Keep the phone online and the app open now and then; a number that is never used on the phone looks odd.
- Do not link and unlink repeatedly, and do not run the same number in two automation tools.
- If WhatsApp shows a warning on the phone, stop sending (emergency stop) and use the number normally for a few days.

## Where the data goes

Messages and images go to WhatsApp, as when you send them yourself. If AI is switched on, only the short description a person types is sent to the AI service. Member data is never sent to it. Analytics store counts only (messages, reactions, replies, joins, leaves), never message text or member numbers.
