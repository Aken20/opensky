# A fast path with Jev

This is a prototype in this fork. The app doesn't use it yet, so nothing in Opensky sends data to TypeSafe today.

## The idea

For most requests, Opensky sends a picture of the screen to a vision model, which writes back steps with positions. That takes about a second or more each time.

[Jev](https://docs.typesafe.ai/introduction) from TypeSafe works differently. It doesn't write text. You send it a list and typed questions, and it picks an answer from the options you offered. The [Jev Ultrafast](https://github.com/browser-use/jev-ultrafast) browser agent measured a median of 178 ms per decision this way, on text only.

[`app/jev.js`](../app/jev.js) brings that to the desktop in three parts:

1. **Choose from the controls an app reports.** Opensky already lists buttons, links, tabs, checkboxes and switches. Jev gets that list, numbered, and answers three questions in one request: which operation comes next, which control to click, and what that click would cause (pay, delete, send and so on). No picture is sent.
2. **Find by sight when the list is empty.** For a game, a canvas or a remote desktop, Jev gets a picture and draws a box around the target. A second question asks whether the target is in the picture at all, because a box question always returns a place.
3. **Check by sight.** After a step, Jev gets a new picture and answers two yes-or-no questions: did the expected result happen, and is the whole request finished.

## What keeps it safe

- A click's position always comes from Opensky's own control list. Jev's reply only names a row.
- A reply that is malformed, inconsistent or unsure becomes “escalate”. It never becomes a step, and the module never calls another model on its own.
- A click with no readable effect, or an unsure one, stops. It is never treated as harmless.
- A reply is read only against the list it was asked about. If the controls changed in the meantime, nothing is done.
- The effect question can't see which control the other question picked, so it asks for the most serious reading across the likely ones. Whether that is strict enough needs live results.
- The effect goes into the step, so Opensky's existing approval rules decide whether to ask you first.
- One request, no retries and no redirects. The key stays out of error messages.

## What it sends, and where

Everything goes to `https://api.typesafe.ai/v1/systemone`.

| Part           | Sent                                                                                    |
| -------------- | --------------------------------------------------------------------------------------- |
| Choose         | Your request, up to 128 control roles and labels, and the last ten actions. No picture. |
| Find by sight  | A picture of the screen and the name of the target.                                     |
| Check by sight | A picture of the screen, your request and the expected result.                          |

Control labels pass through the same filter as today, which drops window titles, field values and anything that looks like a secret. Jev runs only in TypeSafe's cloud, so this can never be part of “keep it on this computer”. It has to be a connection you choose.

## Limits

- TypeSafe says picture input and box questions aren't ready for production. They need an opt-in header, and the format can change.
- A picture must be PNG or JPEG, 280 to 1568 pixels on each side. `fit()` gives the size to scale to.
- Typing isn't covered. Opensky's control list has no text fields, so a request that needs typing escalates.
- How fast and how accurate this is on a desktop is not yet known. Nothing here has been run against the live service.

## Try it

This makes a real, billed call and sends nothing to your desktop.

```sh
export TYPESAFE_API_KEY=...
node scripts/jev-try.js "turn on dark mode"
node scripts/jev-try.js --image shot.png "the Play button"
```

Run the offline tests with `node --test test/jev.test.js`.

## What's next

1. Run the live script and record latency and answers.
2. Score it on the [pointing screenshots](benchmarks/README.md) beside the local models.
3. Add it as a connection, with its own line in [SECURITY.md](../SECURITY.md) and [PRODUCT.md](../PRODUCT.md), and use it in the headless runner first.
