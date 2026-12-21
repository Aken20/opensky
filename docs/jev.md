# A fast path with Jev

This is a prototype in this fork. Nothing uses it unless you ask: the [command line](cli.md) with `--provider jev`, or the [desktop app](#in-the-desktop-app) started with `OPENSKY_JEV=1`, or with `OPENSKY_JEV=sight` to let it [look at the screen](#finding-by-sight-in-the-app) too.

## The idea

For most requests, Opensky sends a picture of the screen to a vision model, which writes back steps with positions. That takes about a second or more each time.

[Jev](https://docs.typesafe.ai/introduction) from TypeSafe works differently. It doesn't write text. You send it a list and typed questions, and it picks an answer from the options you offered. The [Jev Ultrafast](https://github.com/browser-use/jev-ultrafast) browser agent measured a median of 178 ms per decision this way, on text only.

[`app/jev.js`](../app/jev.js) brings that to the desktop in these parts:

1. **Choose from the controls an app reports.** Opensky already lists buttons, links, tabs, checkboxes and switches. Jev gets that list, numbered, and answers three questions in one request: which operation comes next, which control to click, and what that click would cause (pay, delete, send and so on). No picture is sent.
2. **Switch to another app as one step.** The app gives Jev the names of open windows and Opensky’s known apps. Jev can choose “the request needs another app” and then the app to switch to or open. After the switch, the loop reads that window’s controls or looks at its picture.
3. **Find by sight when the list is empty or lacks the control.** For a game, a canvas or a remote desktop, Jev gets a picture and draws a box around the target. A second question asks whether the target is in the picture at all, because a box question always returns a place. In the app it then [looks again at a close-up](#finding-by-sight-in-the-app) when the target is small, because a small control is too small to aim at on a picture of the whole screen.
4. **Check by sight and carry on.** After each click or typing step, Jev gets a new picture and answers two yes-or-no questions: did that step work, and is the whole request finished. If it worked and more is needed, the loop reads the screen again with that step in the history. Up to eight steps are allowed, and the same spot can’t be chosen three times in a row.
5. **Split longer requests first.** A request too long for that loop goes to Opensky’s [local planning model](#planning-longer-requests), which turns it into at most sixteen tiny steps. Jev does each step as its own short turn and sees the steps already completed.
6. **Plan from a picture, if you turn that on.** With **More → Plan from a picture** on, a vision model on OpenRouter [plans the request once from a picture of the screen](#planning-from-a-picture), and Jev carries out each step. The plan can carry words Jev can’t write, so `search for 10 lofi beats in youtube` works without quote marks.

## What keeps it safe

- A click's position always comes from Opensky's own control list. Jev's reply only names a row.
- A reply that is malformed, inconsistent or unsure becomes “escalate”. It never becomes a step, and the module never calls another model on its own. The one other model that can take part is the planner you turn on yourself with **Plan from a picture**.
- A click with no readable effect stops. A weak “harmless” counts as the likeliest costly effect, so Opensky asks you.
- A reply is read only against the list it was asked about. If the controls changed in the meantime, nothing is done.
- App choices are names only. The app never sends process names, paths, window handles or window titles to Jev. A switch is announced before anything is brought forward or started. An open app is brought forward by its own window; a known app not open is started through Opensky’s existing allowlist. The planner can only name apps from that list or apps already open.
- Each control gets its own “what does this click cause” question. With up to 32 controls they all go in the same request. A longer list asks about the chosen control in a second, small request.
- The effect goes into the step, so Opensky's existing approval rules decide whether to ask you first.
- One request, no retries and no redirects. The key stays out of error messages.
- By sight, Jev sees the actions already done and the result of its last step before choosing again. Opensky’s own guard still checks every click, and a click that costs something still asks under your saved review setting.
- The planner runs only on a loopback address on this computer. It gets the request and app names, never a picture, window title, control name or key. Its answer is checked before any input: only tiny open, click, press, type or scroll steps are accepted, quoted text is kept exactly, and steps that need a value read, copied or typed from the screen are refused.

## What it sends, and where

Everything goes to `https://api.typesafe.ai/v1/systemone`, except a plan made with **Plan from a picture** on, which goes to `https://openrouter.ai/api/v1/chat/completions`.

| Part                | Sent                                                                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Choose              | Your request or the current planned step, up to 128 control roles and labels, the last ten actions, the current app’s name and the names of open and known apps. No picture.                                                                   |
| Find by sight       | A picture of the screen, the target, the request and the actions already done. In the app for a small target, also a close-up of the part of the screen where Jev found it.                                                                    |
| Check by sight      | A picture of the screen, the request, the expected result and the actions already done, including the step just taken.                                                                                                                         |
| Plan first          | Only a longer request goes to the local planner. It receives your request, the names of open and known apps and the current app’s name. Nothing goes to TypeSafe for planning.                                                                 |
| Plan from a picture | Only with that switch on. OpenRouter and the company that runs your saved OpenRouter model receive your request, one picture of the screen and the names of the current, open and known apps. No control names, window titles or TypeSafe key. |

Control labels pass through the same filter as today, which drops window titles, field values and anything that looks like a secret. Jev runs only in TypeSafe's cloud, so this can never be part of “keep it on this computer”. It has to be a connection you choose.

The app-name list is built on this computer. Open apps come from visible windows, named from their process’s app name and never from window text. Store apps hosted by `ApplicationFrameHost` are attributed to their real app. Repeated windows of one app become one option. Only `{ id, name }` is offered to Jev.

## Limits

- TypeSafe says picture input and box questions aren't ready for production. They need an opt-in header, and the format can change.
- A picture must be PNG or JPEG, 280 to 1568 pixels on each side. `fit()` gives the size to scale to.
- A close-up is at most half the screen wide and half the screen high. A control bigger than 0.4 of the screen either way gets no close-up. A control whose first box is already at least 60 grid units on both sides is big enough to aim at directly, so it gets no close-up either.
- Up to eight steps are allowed in one Jev turn. By sight, the same spot can’t be chosen three times in a row. A planner, local or on OpenRouter, makes at most sixteen steps, each handled as its own short turn.
- Typing is limited to the one thing in quotes, only in the app started for sight. It can be typed once in each short turn. [More](#typing)
- The planner needs Opensky’s local model on this computer. Without it, a long request stops before any input. It refuses requests that need a changing value read from one app and typed into another, such as “copy the total from Excel into the email”.
- The live results below are single runs on small samples. They show it works, not how reliable it is.

## Live results

I ran these on 21 December 2026 from a Windows PC against the hosted service, with `jev-1.16.0`. Times run from sending a request to reading its answers. The first request of a session also opens the connection, so it's reported apart.

**Choosing from a list.** Ten sample controls and twelve requests: ten that name a control, one whose control isn't listed and one scroll.

|                              | Result                                                    |
| ---------------------------- | --------------------------------------------------------- |
| Right decision               | 12 of 12                                                  |
| First request                | 666 ms                                                    |
| Later requests               | median 295 ms, from 280 to 324 ms                         |
| Effect of the chosen control | Pay, send and both deletes named. The other six harmless. |
| Tokens per request           | about 2,900 in, with twelve questions                     |

On `jev-1.14.0` the same run got 11 of 12. It was unsure about the scroll and escalated, and it called Save a command to run, so Opensky would have asked.

**Finding by sight.** The seven [pointing screenshots](benchmarks/screenshots/) and targets that the local models were timed on. One of them, 960 by 232 pixels, is shorter than Jev accepts and wasn't sent.

| Model        | Box centre inside the control | Accepted by the safety checks | Wrong point accepted | Median wait |
| ------------ | ----------------------------: | ----------------------------: | -------------------: | ----------: |
| `jev-1.16.0` |                        5 of 6 |                             4 |                    0 |      318 ms |
| `jev-1.14.0` |                        4 of 6 |                             3 |                    0 |      318 ms |

Every miss came with a low box confidence and was turned away. For comparison, the [local models](benchmarks/README.md) took 1.14 s or more per screenshot on a Mac. That's another machine and another method, so it isn't a matched comparison.

**A vision model on the same screenshots.** This fork’s OpenRouter default, `thinkingmachines/inkling-2-mini` sent through DeepInfra only, ran through Opensky’s own OpenRouter client with “point to the …”, as the local models did. Two runs, all seven screenshots, low reasoning effort.

|                                       | Inkling 2 Mini · DeepInfra |          `jev-1.16.0` |
| ------------------------------------- | -------------------------: | --------------------: |
| Point inside the control              |          5 of 7, both runs |           5 of 6 sent |
| On the six screenshots Jev could take |                     5 of 6 |                5 of 6 |
| One call to the service               | median 2.3 s, 1.0 to 2.4 s |         median 318 ms |
| A whole “point to” request in Opensky |     median 3.9 s and 4.0 s | not wired in by sight |

Inkling missed the two small icons both times: once with a point outside the icon, three times with a description and no point. Every call was served by DeepInfra. Opensky makes two calls for one “point to” request, which is why a request takes about twice as long as a call. The per-call times come from six of the thirteen calls in the second run.

**What this doesn't show.** One run each, sample labels, no real app and no real input. Checking by sight wasn't run. Nothing here measures a whole task.

## Try it

This makes a real, billed call and sends nothing to your desktop.

```sh
export TYPESAFE_API_KEY=...
node scripts/jev-try.js "turn on dark mode"
node scripts/jev-try.js --image shot.png "the Play button"
```

Run the offline tests with `node --test test/jev.test.js`.

## In the command line

```sh
export TYPESAFE_API_KEY=...
npm run cli -- --provider jev "turn on dark mode"
```

You type the request in a terminal, so the terminal is the front window. The command line first gives you three seconds to bring the window you want forward. After that, moving the pointer or typing pauses the request, as with any provider.

Each step reads the front window’s controls, asks Jev, then reads the controls again. If the list reads differently, it stops. Otherwise it names the control it chose and acts where that control is now.

- **One step at a time, eight at most.** After each one it reads the controls and asks again.
- **A scroll lands in the middle of the listed controls**, because a wheel turn goes to whatever is under the pointer. If a scroll leaves every control where it was, it doesn’t scroll again.
- **It won’t click a control that shares its spot with another one**, such as a row with a button on it. Jev chooses by name and can’t see which of the two a click would reach.
- **It won’t click the same control a third time in a row.** That also stops a request that really needs three clicks on the same button.
- **It waits for a loading screen at most three times** before each step.
- **Stopping the request** also stops the wait for Jev. Nothing is read or sent after that.

This first version only chooses from the list:

- It sends no picture, so finding and checking by sight aren’t used yet. If the control isn’t listed, it stops.
- “Done” is Jev’s own reading of the list and your recent actions. Nothing checks it against the screen.
- The list is compared by role and name. Another window with the very same controls in the same order would pass.
- The terminal’s question before a click shows a position. The control’s name is printed on the line above it.

Where it runs today:

| System                                               | Reading controls                                                          | Clicks                                                       | Scrolling     |
| ---------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------- |
| Linux on X11, with `python3-dbus` and `python3-xlib` | Yes                                                                       | Yes, after you allow each one in the terminal                | Yes           |
| Linux on Wayland or Hyprland                         | No, so every request stops                                                | No                                                           | No            |
| Windows                                              | Yes for a classic app, at about half a second a read. None for Calculator | No. There’s no terminal it can ask in, so a click is refused | Not yet tried |
| Mac                                                  | No. Controls can only be read inside the desktop app                      | No                                                           | No            |

**On a real Windows desktop.** On 21 December 2026 I ran it on Windows 11 with Node 24.14.1, against two built-in apps opened for the test.

| What ran                                                       | Result                                                                                                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reading Character Map’s controls, with nothing sent            | 5 controls: three buttons, a checkbox and a menu item. Each read took 510 to 640 ms                                                                                                        |
| Reading Calculator’s controls                                  | None. The front window belonged to `ApplicationFrameHost`, which shows store apps. Why its controls don’t come back isn’t known                                                            |
| `--provider jev "tick the advanced view box"` on Character Map | Jev chose “checkbox · Advanced view”. The click was then refused with “Clicks and typing need approval in a terminal. Nothing was sent.” 6.4 s in all, three of them the wait at the start |
| `--provider jev "play the next song"` on Character Map         | Stopped with “The control for this isn’t in the list Opensky can read.”                                                                                                                    |
| Moving the mouse during a request                              | “Paused · You took control”                                                                                                                                                                |

Two things went wrong. One read of Character Map out of about ten came back empty, and that request stopped with “can’t read any controls”. And after a request that ends quickly, the command printed its answer and then Node stopped with `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` and a crash exit code. A one-line script that fetches a web page and exits at once does the same on this computer, so it comes from Node on Windows and not from Opensky. It can change the exit code a script sees.

Reading the controls twice takes about a second on Windows, three times as long as Jev’s answer. No click or scroll has reached a real window: the tests for those use a fake window, a fake Jev and a fake pointer.

## In the desktop app

### From Settings

Open **Settings → Your AI → Switch → Jev** and paste a TypeSafe key. Opensky
recognises the key by its `apikey_` beginning and checks it by reading
TypeSafe’s list of models, which sends nothing but the key. If
`TYPESAFE_API_KEY` is set, the row uses that key and asks for nothing.

- Choosing Jev turns on **Share button names**. The row and the key screen say
  so first. Turn it off in **More** and Jev stops: the bar says nothing was
  clicked and offers to open Settings.
- **More → Let Jev see the screen** allows pictures, as described under
  [Finding by sight in the app](#finding-by-sight-in-the-app). It starts off,
  and turns off again when you switch AI.
- **More → Plan from a picture** lets a vision model on OpenRouter plan a
  request, as described under [Planning from a picture](#planning-from-a-picture).
  It is shown only when an OpenRouter key is saved or `OPENROUTER_API_KEY` is
  set. It starts off, and turns off again when you switch AI.
- Switching apps and longer requests need no switch.
- Typed requests only. Voice stays off while Jev is your AI.

### Started from a terminal

The rest of this section is the earlier way, which still works and lasts
until the app is closed.

Start the app with two things set, and typed requests go to Jev instead of your saved connection until you close it:

```sh
export TYPESAFE_API_KEY=...
OPENSKY_JEV=1 npm start
```

The key alone changes nothing, and nothing in Settings changes. Without `OPENSKY_JEV` set to `1` or `sight` the app behaves as before.

It works the way the command line does, with three differences:

- **The app’s own checks run the step.** Opensky takes a picture of the screen, reads the controls for it and gives Jev that list. A click then goes through the same checks as a click from any other AI: it asks you when it matters, checks the control again just before input and stops if you take over. So there’s no second read and no wait at the start. A scroll has no such late check, here or with any other AI.
- **The picture stays on this computer.** The app needs it for those checks. Jev still gets only names, unless you start the app for [finding by sight](#finding-by-sight-in-the-app).
- **Typed requests only.** Opening the bar doesn’t start listening. Asking to talk stops with “Jev takes typed requests only.” Built-in commands such as “scroll down” never reach Jev, as with any connection.

Its messages are in English only, and Settings still shows your saved connection while Jev is answering.

Apart from the one click below, this hasn’t run in a real window, and three things are not tested at all: the voice refusal, a Jev step going through the app’s real guard from end to end, and “Carry on” after a pause, which sends Jev a longer request that it may not handle. The tests load the app’s own request handler with a stand-in screen and a stand-in Jev. They show that a typed request reaches Jev with its own key and no saved model, and that without the launch setting the saved connection answers. Separate tests cover the guard’s list and the client’s steps.

On Windows, [`scripts/jev-app.ps1`](../scripts/jev-app.ps1) reads the key from your user settings and starts the app this way.

### Choosing another app

Every decision in the app also offers the open apps and Opensky’s known apps. The known list on Windows is Calculator, Notes, Files, Browser, Chrome, Edge, Word, Excel, VS Code, WhatsApp and Teams. Other desktops get the subset Opensky already knows how to start there. Only app names are offered. The current app’s name is included separately so Jev can prefer staying when the next step belongs there.

When Jev chooses “the request needs another app”, Opensky shows `Jev chose: switch to <app>` before doing anything. An open app is brought to its own window; a known app that isn’t open is started through the same allowlist as the `open` command. Opensky waits for the requested window to be in front and gives it a moment to paint, then reads its controls or picture and carries on with the same request. A switch that can’t be confirmed stops the request.

For example, with Character Map in front, `open Calculator and press seven` switched to the open Calculator window and then found and pressed 7 by sight. The picture Jev checks is taken only after the new window has painted.

### Planning longer requests

Short chains stay with Jev. Requests that are long, name four or more actions, have several clauses, or mention reading, copying, writing or pasting a value go first to the local planning model.

The planner is Opensky’s own small Qwen model, run by `llama-server` on `127.0.0.1`. It is given the request, the names of open and known apps, and the current app’s name. It gets no picture, control name, window title or key. It returns JSON with `possible` and a list of at most sixteen tiny steps. The app checks every step before input:

- Each step must be one short, plain instruction starting with open, switch, go to, click, press, type, select, choose or scroll.
- An open or switch step must name an offered app, and nothing else in the same step.
- A press step is one visible button or key, not a chord or a list. Keyboard-only keys such as escape or enter are refused.
- A type step must contain literal text in quotes, and the quoted text is kept exactly. Unquoted or changing text is refused.
- Combined steps, steps that read, get, copy, remember or paste a value, and anything longer than 180 characters are refused.
- If the model says the request is impossible, or its plan fails these checks, nothing is read and no input is sent.

Each planned step then runs as its own Jev turn. Completed steps stay in the history Jev sees for decisions, sight questions and checks. The bar shows `Plan 3 of 10: Press three`, for example, and `Done` appears only after the last step.

For development and live testing, `OPENSKY_JEV_PLANNER_URL` can point to a loopback `llama-server` that is already running. Only `http://127.0.0.1`, `localhost` or the IPv6 loopback is accepted; any other address is refused.

**First real click.** On 21 December 2026, on Windows 11, “tick the advanced view box” ticked the box in Character Map through the app. It didn’t ask first: with “only when it matters”, a click that Jev calls harmless on a control whose name isn’t a costly one goes ahead, as it does for any other AI. An earlier try stopped with “can’t read any controls”. The app reads the window you were in before you opened the bar, and that try was probably made from another window.

## Planning from a picture

This is the hybrid: a vision model plans once, and Jev does each step fast. It is off until you turn on **Settings → More → Plan from a picture**, with Jev as your AI and **Share button names** on. The switch is there only when Opensky has an OpenRouter key, saved earlier or set as `OPENROUTER_API_KEY`. Started from a terminal with `OPENSKY_JEV`, the app never plans this way.

**When the planner is asked.** At most once for a request.

1. Built-in commands such as `scroll down` or `type hello` stay on this computer, as always.
2. A request the [local planner](#planning-longer-requests) would have taken, or one that asks to type, write, enter, search for or look up text that isn’t in quotes, is planned first. With this switch on, the local planner isn’t used.
3. Any other request goes straight to Jev, as before. If Jev then says the control isn’t among the names, can’t read any controls, or isn’t sure, and nothing has been clicked, typed or scrolled yet for that request, the planner is asked once and its plan is run. After any input the request ends with Jev’s message instead, because a plan made from the whole request could do a step twice.
4. With exactly one thing in quotes, Jev can type it itself, so `put "hello" in the search box` isn’t planned.

**What is sent.** Opensky takes one picture of the screen, makes the same smaller copy it makes for Jev (a JPEG of at most 1568 pixels on a side) and sends it to `openrouter.ai` with your request and the names of the current, open and known apps. It uses the OpenRouter model you saved, or this fork’s default, Inkling 2 Mini, which still goes through DeepInfra only. The OpenRouter key goes nowhere else, and a redirect is refused. No control names, window titles or TypeSafe key are in that request.

**What comes back.** JSON with at most sixteen steps, read by the same checker as the local planner’s and held to more, because a model that saw the screen can write and the screen can lie to it:

- `Open <app>` must name an offered app.
- `Click …`, `Press …`, `Select …`, `Choose …` and `Scroll …` are one action each, as before. In a plan made from a picture they may hold no quote marks and no “and”, so that words can only be typed by a typing step.
- `Type "<text>"` must be the quoted text and nothing else. The text must be whole words of your request, apart from capitals and spacing, or be the address of a site your request names, from a short fixed list in `app/jev-plan.js`, such as `youtube.com` for “youtube”. No other word of the request becomes an address, and no other ending does. The step before it must be a click, because the keys go wherever that click put the keyboard.
- `Press Enter` is allowed only straight after a typing step, once. No other keyboard key is.
- One step that fails these checks refuses the whole plan before any input.

**How the steps run.** The bar shows `Plan 2 of 4: Click the search box`. Open, click, press and scroll steps are each a short Jev turn, exactly as with the local planner. Two steps are Opensky’s own, because there is nothing for Jev to choose:

- `Type "<text>"` types that text through the app’s ordinary typing step, into whatever the click before it focused. The guard checks the window and takeover as for any typing, and asks first if you chose “every click and keystroke”.
- `Press Enter` sends Enter through the same step as the built-in `press enter`. No effect is claimed for it, so Opensky asks you first, by hand, unless you chose never to be asked. In a terminal or a chat app it asks under any setting but “never”, as it does for every AI.

**When a step fails.** The plan stops there. The bar says `Stopped at step 2 of 4`, names the step and says nothing more was done. Nothing is retried. **Try again** sends the whole request again, which makes a new plan from the screen as it is then.

**What it can’t do.**

- The click on a text field is Jev’s, and Opensky’s list of names never holds text fields. So a plan that types usually also needs **Let Jev see the screen**. Without it the plan stops at that click and the bar offers the picture switch.
- It can’t type words that aren’t in your request, apart from the address of a site you named. `search for cats on youtube` can type “cats” and `youtube.com`. It can’t type a longer address, a site you didn’t name or anything it read on the screen.
- It doesn’t ask which window when an app has several. A step that names an app does what [choosing another app](#choosing-another-app) does: the first window found for that app comes forward.
- Text on your screen is in the picture and could be written to mislead the planner. It can change which things are clicked, within the steps above. It can’t add words to type beyond the address of a site you named, name an app that wasn’t offered or press any key but Enter, and every click still goes through Opensky’s checks.
- The plan is made once. If the screen turns out differently, the step that no longer fits fails and the plan stops.

**Live planning calls.** On 22 December 2026 I made 15 planning calls through the code above, with Inkling 2 Mini on DeepInfra, six of the [sample screenshots](benchmarks/screenshots/) sent as they are, and made-up app names (Chrome, Notes, Calculator, Files, Opensky). Nothing was clicked or typed, and Jev wasn’t called.

|                                                             | Result                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Calls that came back with a plan                            | 9 of 15. Five were turned away by DeepInfra as overloaded (HTTP 429) and one ran into the 30 second limit |
| Plans the checker accepted                                  | 6 of those 9                                                                                              |
| Wait for a plan that came back                              | median 5.3 s, from 1.8 to 22.4 s                                                                          |
| `search for 10 lofi beats in youtube`, with the final rules | 2 of 2 accepted, in 1.9 and 14.8 s                                                                        |
| The last four calls, with the final prompt and rules        | 3 accepted. The fourth was refused, rightly: it tried to type a model name it had read off the screen     |

Both accepted plans for the example were: Open Chrome, Click the address bar, Type "youtube.com", Press Enter, Click the search box, Type "10 lofi beats", Press Enter. Two earlier calls returned that same plan and were refused, because typing a site’s address wasn’t allowed yet. That rule was added after them. Other accepted plans: `Click the custom instructions text field`, `Type "be brief and friendly"`; and `Click the OpenRouter API key text field`, `Type "sk-or-test-123"`, `Click the Continue button`.

The overloaded answers and the slow ones came in the first half hour, and the later calls were quick. That is one model on one provider on one evening. A plan has not been run on a real desktop: the tests run plans with a stand-in screen, a stand-in Jev and a stand-in OpenRouter.

## Finding by sight in the app

Many windows report no controls. Calculator is one. Started this way, the app lets Jev look instead:

```sh
OPENSKY_JEV=sight npm start
```

On Windows that is `.\scripts\jev-app.ps1 -Sight`.

Jev still chooses from the list whenever the list has what’s needed, and then no picture is sent. Only when the list is empty, Jev says the control isn’t in it, or Jev isn’t sure enough to choose from it, does this happen:

1. Opensky makes a smaller copy of its picture of the screen and sends it to TypeSafe with the current goal, the actions already done and the next single control to look for. Jev answers whether that control is there and roughly where. For a small target this first look only chooses the area.
2. For a small target, Opensky takes a close-up of that area: a part of the screen 0.3 of its width and 0.4 of its height, around the spot Jev found. It enlarges the close-up to 1296 pixels on its longer side and sends that too. Jev answers again: whether the control is there, where it is and what clicking it would cause.
3. If Jev is sure enough about the place, Opensky clicks that spot once, through the same checks as any click. Jev’s word that the click is harmless isn’t passed on, because it may be about another control than the one it found. So unless the spot is a listed control with a name, the app treats it as a click nobody can name and asks you first, by hand. With “never” chosen in Settings it doesn’t ask, as for any click. When the spot is a text field and the request has one quoted thing to type, the click and that typing go out as one step.
4. Opensky takes a new picture of the whole screen and sends that too, with the request and the actions done including this one. Jev answers whether this step worked and whether the goal is finished. If both are yes, the answer is “Done”. If the step worked but more is needed, Opensky reads the screen again and Jev chooses the next step with this one in its history. If the step didn’t work, it stops and tells you to check the screen.

**Why it looks twice.** Opensky’s picture of the screen is at most 1440 pixels wide. A small text box is then about 34 by 21 pixels, and Jev’s box around it landed on the label beside it, 10 to 25 pixels off. In the close-up the same text box is three times as large.

**Which look decides.** When a close-up is taken, the close-up decides. If Jev says there that the control is missing, or isn’t sure of the place, or what the click would cause can’t be read, nothing is clicked and the request stops with a message. From the first look only two answers count: that the control is there, and a box Jev is sure enough of. Without both there is no close-up and no click. What the first look says about the click’s effect, or about typing, isn’t used.

The close-up is cut with room to spare. The control Jev boxed in the first look has at least 0.05 of the screen on every side of it, which is about three times the largest miss measured. A larger control gets a larger close-up, up to half the screen each way, which is the most Opensky cuts. A control bigger than 0.4 of the screen either way, such as a text field as wide as its window, gets no close-up. A control whose rough box is already at least 60 grid units on both sides, about 96 by 54 pixels on a 1600 by 900 screen, also gets none: a button that big is already easy to aim at. For those controls the first look decides, with one picture fewer and less chance of the close-up losing a large button among its neighbours.

The close-up is the one Opensky already takes for other AIs that ask to look closer. It comes with a new picture of the whole screen, which must still show the same thing in that area, and the click is checked against that new picture. If the area changed in between, the request stops with “The target changed. Ask again.”

**Several steps.** The history is what makes more than one step safe. Each look and each check receives the goal and the recent actions, including app switches, listed-control choices and earlier sight clicks or typing. Earlier completed steps are marked as done so Jev doesn’t undo them. A step that worked but didn’t finish the goal continues; a step that didn’t work stops. At most eight steps are allowed in one turn. The same resolved spot can’t be chosen three times in a row, and the same named control still can’t be clicked three times in a row. Only one quoted text can be typed in a turn, and after it is typed Jev is no longer offered typing.

Opensky’s own guard is unchanged. It still asks about a click nobody can name under your saved review setting, checks the target again before input, and stops on takeover. If a click produces only a tiny change the guard can’t confirm, the app may say “Did that work?” instead of “Done” even when Jev’s picture check said the step worked.

A list can come back empty by accident. About one read in ten of Character Map did. Started this way, that also sends a picture.

Text on your screen is in the picture, and it could be written to mislead Jev. More steps mean more chances for a wrong click on the wrong spot, which you are asked about unless you chose never to be asked, and a wrong “Done”. Every click still goes through Opensky’s checks. If your request has text in quotes, that text could also be typed in the wrong place. Nothing else is ever typed.

**What it sends.** Up to three pictures for each sight step, as JPEGs of at most 1568 pixels on a side, with the words of the request and recent actions: the whole shared screen before the click, a close-up when the target is small, and the whole screen after the click for the check. A turn can take up to eight steps, and a planned request up to sixteen turns. Everything on that screen is in the pictures. `OPENSKY_JEV=1` never sends a picture.

**How well it finds things.** On 21 December 2026 I gave `jev-1.16.0` plain requests, not control names, on the [sample screenshots](benchmarks/screenshots/): “start listening”, “turn on slower mouse movement” and so on.

| Requests                             | Result                                                             |
| ------------------------------------ | ------------------------------------------------------------------ |
| Six whose control was in the picture | Four found, all four in the right place. Two turned away as unsure |
| Two whose control wasn’t there       | Both turned away, with a presence of 0.01                          |
| Wrong place accepted                 | None                                                               |
| Wait for an answer                   | median 342 ms                                                      |

That is one run on eight requests from one app. It was made with one look, before the close-up was added, and hasn’t been repeated.

**Aiming at a small control.** On 21 December 2026 I asked `jev-1.16.0` for `put "263A" in the Go to Unicode box` on one test picture, 1440 by 810, that shows only Character Map at its real size and place. The text box is 34 by 21 pixels there. A try is a hit when the spot to click is inside the text box.

| How it looked                                                | Hits     | Wait for Jev                                      |
| ------------------------------------------------------------ | -------- | ------------------------------------------------- |
| One look, as before                                          | 0 of 6   | 328 to 344 ms, and 1028 ms for the first request  |
| Two looks, through the code the app uses                     | 8 of 8   | 616 to 689 ms for both, and 1695 ms for the first |
| Two looks, same close-up, in a separate script               | 6 of 6   | 309 to 466 ms for the close-up alone              |
| Two looks, other sizes of close-up, four sizes, 6 tries each | 24 of 24 | 299 to 560 ms for the close-up alone              |

Earlier the same day one look hit 1 time in 9. With two looks every try also said “typed into”, and all eight through the app’s code produced the click and the typing as one step.

The hits are not centred. With the close-up the app uses they landed 1 to 10 pixels inside the left edge of the text box, because Jev’s box in the close-up takes in the end of the label.

How sure Jev was of its box in the close-up, where it needs 0.6: 0.62 to 0.85 over the 14 tries with the close-up the app uses. With three of the four other sizes, 1 or 2 tries in 6 came in under 0.6, at 0.56 to 0.59. Those would have been turned away with nothing clicked. So expect a request now and then to stop with “Jev couldn’t find that on the screen” where a second try works.

That is one picture of one app and one request. The picture was cut and enlarged by a script the way the app does it, not by the app. Nothing was clicked or typed. That measurement was made before the close-up ran inside the app. Later live runs in the app used it for small targets and skipped it for controls already large enough, as described under Switching apps and several steps by sight.

**First real click by sight.** On 21 December 2026, on Windows 11, “press the seven button” was typed with Calculator in front, a window whose controls Opensky can’t read. The app asked first, clicked 7 and a 7 appeared. Then it said “Jev clicked once and can’t see that the request is finished”, which was wrong.

The check’s wording was at fault. On a plain test picture with only Calculator on a full screen, the question “is every part of the request in the state finished?” scored 0.68 to 0.72 for that finished request, under the 0.8 it needs. Reworded to “has the whole request been carried out, with nothing left to do?”, it scored 0.84 and 0.90. Three requests that weren’t done, “press the nine button”, “clear the display” and “press the seven button and then the plus button”, scored 0.04 or less with the new wording, so they still aren’t called done. That is two test pictures of one app.

The new wording alone didn’t fix it. The next try in the app gave the same message. A try after that saved what Jev was shown and what it answered: the picture was right, with the 7 on the display, and the answers were 0.95 for “did the click work” and 0.82 for “is the whole request done”. Asking six more times about that same picture gave:

| Request                                         | “Did the click work” | “Is the whole request done” |
| ----------------------------------------------- | -------------------- | --------------------------- |
| press the seven button, which was done          | 0.93 to 0.95         | 0.65 to 0.83                |
| press the seven button and then the plus button | 0.21 and 0.25        | 0.07 and 0.08               |
| press the nine button                           | 0.07 and 0.08        | 0.06                        |
| clear the display                               | 0.09 and 0.13        | 0.03                        |
| open the history panel                          | 0.09 and 0.13        | 0.05 and 0.06               |

So the second answer moves from run to run and fell on either side of the 0.8 it needed. After the live runs below, both answers now need 0.4, and “Done” needs both. The wording of the first question also changed to ask whether that one step worked, regardless of whether the rest of the request is finished. On a real picture after pressing 7, the new wording scored 0.87 to 0.92 where the old wording scored 0.17. The numbers above come from one picture of one app; the live runs below show why the bars moved again.

**Switching apps and several steps by sight.** On 21 December 2026, on Windows 11 with Node 24.14.1, I drove the real Opensky desktop app against the hosted `jev-1.16.0` service. These runs used a disposable Opensky profile with review mode “never”, so no approval prompt was exercised. The screen was the real desktop with other app windows behind.

| Request and starting app                                       | What happened                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open Calculator and press seven`, with Character Map in front | Jev chose `SWITCH_APP` to the open Calculator window with confidence 1. The bar showed “Jev chose: switch to Calculator”, the window came to the front, and the next decision read Calculator’s empty control list and chose `LOOK`. Jev found the 7 button on the whole screen (presence 0.94, box confidence 0.89). Opensky clicked it. The check gave 0.51 that the step worked and 0.48 that the goal was done, so it reported **Done**. |
| `press seven then eight`, with Calculator in front and cleared | Two separate sight clicks in one request. The first found 7 and clicked it. The check gave 0.97 for the step and 0.05 for the goal, so Jev looked again with that click in its history. The second found 8 and clicked it. The final check gave 0.87 and 0.92, so it reported **Done**. The display showed **78**.                                                                                                                           |

Those runs took about 6.6 and 8.6 seconds from submitting the request to “Done”, including screen capture and the checks. The app switching run began with a real foreground Character Map window and ended with Calculator in front. The second run clicked two different buttons through Opensky’s guard.

**Planning a longer request.** The same day I ran a local `llama-server` (the upstream Windows CPU build `b13559`) on `127.0.0.1:8199` with Opensky’s downloaded `Qwen3-VL-2B-Instruct` files, and pointed the disposable app at it with `OPENSKY_JEV_PLANNER_URL`. With Character Map in front, I submitted:

`Open Calculator, press C to clear it, then press one, two, three, plus, four, five, six, equals.`

The local planner took 2.4 to 5.1 seconds in repeated calls and returned:

1. Open Calculator
2. Press C to clear it
3. Press one
4. Press two
5. Press three
6. Press plus
7. Press four
8. Press five
9. Press six
10. Press equals

The app checked all ten steps before starting. It switched from Character Map to Calculator, then Jev did each step as its own short turn. Every click went through Opensky’s guard. Jev’s check after each subgoal scored the click as worked at 0.41 or more and that subgoal as finished at 0.48 or more. The final check after `Press equals` gave 0.50 and 0.81. The final bar said **Done** about 56 seconds after the request was submitted. Calculator showed **123 + 456 =** and the result **579**.

The first attempt at that live run stopped at the fourth step with “The request to Jev failed. Nothing was done.” The client’s wait was five seconds; it is now twelve, and the retry completed. Another earlier run stopped when a check for pressing 2 scored 0.35 and 0.27. Passing the completed planned steps in the history raised that check to 0.50 and 0.55, and the final run passed. A separate earlier run that ended by pressing only `+` made Jev say done, but Opensky’s own guard couldn’t confirm the tiny display change and showed “Did that work?” instead of “Done”. That guard was not loosened.

A direct call to the same local planner with `Copy the total from Excel into the email` returned `possible: false`, explaining that the operator cannot read or copy a changing value. Any plan that still contained get, read, copy, paste or unquoted typing would be rejected by the app before input.

These are a few runs on one Windows desktop, one TypeSafe model and one small local planner. They show the pieces work together live; they don’t establish a success rate.

## Typing

Jev chooses. It can’t write. So the only text it can have typed is text you give it, in quotes:

```
put "hello world" in the search box
```

Don’t start the request with the word “type”. `type …` is one of Opensky’s built-in commands. It never reaches Jev, and it types everything after that word, quote marks included, into the window you came from, without asking.

This needs the app started for [finding by sight](#finding-by-sight-in-the-app), because Opensky’s list of controls never holds text fields. Started for names only, or from the command line, nothing is typed.

1. With one thing in quotes, Jev is offered one more choice: this request wants that text typed into a field. If the list is empty, this step is skipped.
2. Jev is shown the picture and asked four things: whether the field is there, where it is, what clicking it would cause, and whether that spot is to be typed into or only clicked. For a small target it is then asked the same four things about a [close-up](#finding-by-sight-in-the-app) of that spot, and those answers decide. A large field is aimed at directly, as explained under Finding by sight.
3. If it says “typed into” and is sure, Opensky clicks the field and types your text, as one step. If it says “clicked”, only the click goes out, so `press the "Skip for now" button` doesn’t type anything.
4. Then the same check as after any click by sight.

**When you are asked.** The click on the field is a click nobody can name, so with “only when it matters” or “every click and keystroke” Opensky asks you about it first, by hand. That question shows the click, not the text. The bar says what will be typed just before. With “every click and keystroke” the typing gets a second question. With “never” neither is asked. The typing is skipped if the click didn’t arrive or the window with the keyboard changed.

What it won’t do:

- **Make up text.** “Put my address in the box” can’t work. There has to be exactly one thing in quotes.
- **Guess at quote marks.** Two things in quotes, empty quotes, or a quote mark left over anywhere, as in `5" by 7"`, stop the request with “Jev can only type one thing in quotes, on one line.”
- **Press Enter or Tab.** Text with a line break, a tab or an invisible character in it stops the request the same way. So it can’t send a form. Other keys still act in some places: a letter typed into a program that takes single-key commands does something.
- **Type on a guess.** If Jev isn’t sure whether the spot is a text field, nothing is done.
- **Type onto a button.** If the spot is one of the listed controls, it isn’t a text field, and nothing is done. That is checked for the final spot, the one from the close-up.
- **Type twice in one turn.** Only one quoted text is offered in a turn, and after it is typed Jev is no longer offered typing in that turn. Each planned step is its own short turn, so the planner keeps the quoted text exactly in each step that needs it.

Nothing checks that the spot really is a text field. If the click lands on something that doesn’t take the keyboard, your text goes to whatever had it before. That is the same for any AI that types in Opensky, and the question about the click is your chance to see where it points.

The quoted text goes to TypeSafe as part of the goal in the requests for that turn, which can be more than four when there are several sight steps. Don’t put a password in it.

**How well it tells the two apart.** On 21 December 2026, on the [sample screenshots](benchmarks/screenshots/) with `jev-1.16.0`:

| Request                                                          | Result                                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------- |
| `put "abc123" in the key box`                                    | Typed into, 0.98 sure. The point was inside the key field |
| `put "abc123" into the API key field`                            | Typed into, 0.96 sure. Inside the field                   |
| `press the "Skip for now" button`                                | Clicked, 1.0 sure. On the button                          |
| `open the "Get a key" link`                                      | Clicked, 1.0 sure. On the link                            |
| `type "hello" in the search box`, on a screen with no search box | Turned away: not there                                    |

The first run turned both key fields away. A text field can be nearly as wide as its window, and a box more than 0.6 of the picture wide counted as “not one control”. Now, only when Jev says the spot is to be typed into, a box may be up to 0.95 wide if it is no more than 0.1 high. For a click the rule is as it was. In a close-up the same sizes are measured against the whole screen, and a box that fills more than 0.9 of the close-up either way is turned away. One run, a handful of requests, one app, made with one look. Typing hasn’t reached a real window: the tests use a stand-in screen and a stand-in Jev, and none of them runs the click and the typing through the app’s real guard.

## What’s next

1. Repeat the live runs enough times to give a hit rate, including real control lists and approval prompts under each review setting.
2. Try the planner with other local models and on more varied cross-app requests. Reading or copying a changing value between apps is still refused.
3. Try app switching and multi-step sight on macOS and Linux. The open-window list and window focus here were built and run on Windows only.
4. Try typing through the app’s real guard in a live window, and the close-up on a screen that isn’t 16:9.
5. Run a plan made from a picture on a real desktop, starting with `search for 10 lofi beats in youtube`, under each review setting. Decide then whether Enter after a search still needs a question, and whether a second planning model is needed for when the first is overloaded.
