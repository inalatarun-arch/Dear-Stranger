# Roadmap

This page records what the engagement spec asked for, what was built, what was changed on purpose, and what waits for a stated condition. It is written so that nothing is promised that is not implemented.

## Built

| Item | Notes |
|---|---|
| Letter of the day | Curated pick preferred, automatic fallback. Private per-letter read count for writers. |
| Find a letter | Random, "Something lighter", and three feeling buttons (hopeful, love, never sent) that filter by category. |
| Postbox on My desk | New responses, new echoes, capsules that have opened, notes that are ready. Counts only, computed on the device. |
| Reading reminder | Weekly or monthly calendar file, made on the device, ends by itself. |
| Optional prompts | On the writing page only, closed by default. Today's prompt comes from the date. "Another one" and an archive of the last two weeks. Answer it publicly, or use "Keep it private". |
| Letters to myself | "Send to my future self" with 1 month, 6 months, 1 year or a custom date. A private note on the device. |
| Time capsules (public) | 7 days, 30 days, 6 months, 1 year, up to 5 years. Hidden, not encrypted, and the screens say so. |
| Echoes | One "write something inspired by this" button and a chain view. |
| Aggregate health numbers | Admin overview: share of week-old letters that were answered or echoed, echo share, sealed capsule count. |
| Hero headline | "Somewhere, someone might understand." with a plain 19 word sub-line. |

## Changed on purpose, and why

| Spec item | What was done instead | Reason |
|---|---|---|
| Memphis, hot pink, electric blue | Kept the calmer neo-brutalist look with one accent | Both independent reviews named the loud style as the first thing that put readers off. Needs your decision. |
| Echo Trails and echo-from-a-response | One Echo button and the chain view | Trails need volume. Both reviews said to wait. |
| Private time capsule the admin cannot read and nobody can open early | Local note with an open date, enforced by the interface only | The strong version needs a third-party key holder. We say plainly the lock is a nudge, not a safe. |
| D1, D7, D30 retention, returning rate, letters per visit | Totals over letters only | These need a persistent visitor id. The site has none by design. |
| Browser push, weekly email edition | A calendar file the reader owns | Both need an identifier or contact channel. |
| "Might resonate" and "A different perspective" | Feeling buttons chosen by the reader | Matching "for you" needs a profile of the reader. |
| Daily prompt on the home page, nine or more collections | Prompt on the writing page, three shelves | A review said prompts "felt like homework" when pushed. Fewer shelves read as curated. |

## Waiting for a condition (not built)

| Item | Condition before building |
|---|---|
| A Year Ago Today | At least a year of letters, so there is something to show. |
| Crossroads (letters that echo yours) | Enough public letters for matches to be good. Method: keyword overlap on public text, listed with the shared words, with a free alternative first. No profile of the reader. |
| The Other Side (paired letters) | Hand-picked by a moderator, so a person has judged each pair. |
| Seasonal and community events | A real moderator and a real calendar to run them. |
| Multilingual discovery | A language tag on letters, a reader filter, and offline Indic fonts (not available to this build). |
| Weekly edition as a page | After volume. A page, not an email. |
| Install as an app (PWA) | A manifest and service worker, with CSP entries for both. Only if readers ask for it. |
| "From your desk" strip for returning visitors | Possible with local data only. Held back to keep the first screen calm. |
| Rotating Today's Collection | After volume. |

## Not planned

- Streaks, likes, followers, rankings, scarcity, countdowns, guilt reminders, infinite scroll, public profiles, fake activity.
- Any measure that needs a persistent visitor id, fingerprint, tracker or third-party script.
- Real time-lock encryption for capsules, because it needs an operator who holds a key.

## Needs a person, not code

- A closed beta of 30 to 50 people, and a founding set of real letters, so the first visitor does not meet an empty room.
- Confirming the text on the "Who runs this" page.
- A decision on the visual direction (see above).
