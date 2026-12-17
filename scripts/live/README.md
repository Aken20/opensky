# Live desktop test

This runs the real Opensky with real windows and real input on GitHub's Windows machines. It exists because the pauses people report depend on focus, held keys and other windows, which unit tests can't show.

It takes over the desktop: it moves the pointer, types and closes Notepad. `run.js` refuses to start anywhere except on GitHub's runners.

## Run it

1. Put the branches, tags or commits to test in `refs` in [plan.json](plan.json). Use the commit for a branch with a `/` in its name, because results can’t be saved under it.
2. Push to `test/live-desktop`. The [workflow](../../.github/workflows/live-desktop.yml) checks out each of them next to these scripts and runs the same scenarios.
3. Read the table in the run's summary. The artifacts hold `results.json`, a screenshot of each unexpected result, and the two pictures Opensky compared when it said that the target changed.

Each entry in `groups` is one job. `only` names scenarios by the start of their ID. `browser` can be `edge` instead of Chrome. `submit` can be `enter`. Otherwise requests are sent with the arrow in the bar, so that a problem with the Enter key doesn't hide the others. A and N always use Enter.

## How it works

- `windows.js` is the person. It sends keys and clicks with `SendInput` from its own process.
- `server.js` plays the AI and the website, both on `127.0.0.1`. No real AI is involved and nothing leaves the machine.
- `inspect.js` only reads: the bar's text, and which line of Opensky decided to pause. N90 runs without the second part, to show that watching doesn't cause the pause.
- `scenarios.js` has the cases. One passes only if Opensky says it's done _and_ the window got exactly what was asked. H cases have to stop instead.

## Opensky 0.9.1

17 December 2026, 20 runs each. “2025” is `windows-latest` (Windows Server 2025, close to Windows 11). “2022” is `windows-2022` (Windows Server 2022, the closest there is to Windows 10). At 150%, Opensky and the browser both reported a scale of 1.5.

Numbers are runs that **paused**, out of 20.

| Scenario                                        | Reports          | 2025 | 2022           | 2025 at 150% | 2022 at 150% | Message                        |
| ----------------------------------------------- | ---------------- | ---- | -------------- | ------------ | ------------ | ------------------------------ |
| A30 · `label test`, Enter held 30 ms            | #249, #79        | 18   | 15             |              |              | Paused. You took over.         |
| A90 · Enter held 90 ms                          | #249, #79        | 19   | 15             | 20           | 15           | Paused. You took over.         |
| A200 · Enter held 200 ms                        | #249, #79        | 19   | 16             |              |              | Paused. You took over.         |
| N90 · Enter held 90 ms, nothing watching        | #249, #79        | 16   | 15             |              |              | Paused. You took over.         |
| B1 · Click approved with **Allow**              | #79, #222        | 20   | 20             |              |              | No answer, so Opensky stopped  |
| B2 · Click approved with Ctrl+Shift+Enter       | #175             | 0    | 0              |              |              |                                |
| B3 · Typing approved with **Allow**             | #79, #222        | 6    | 20             |              |              | The target changed. Ask again. |
| C1 · Click a box, type, Enter. Still page       | #212, #312       | 0    | 0              | 0            | 0            |                                |
| C2 · The same with a ticking clock              | #212, #195, #312 | 3    | 3              | 2            | 0            | The target changed. Ask again. |
| C3 · The same with a video                      | #212, #195, #312 | 20   | 20             | 20           | 20           | The target changed. Ask again. |
| D1 · Ctrl+L, a local address, Enter             | #291             | 4    | 7              | 5            | 5            | The target changed. Ask again. |
| D2 · A link that changes under the pointer      | #291             | 0    | 0              | 0            | 0            |                                |
| E1, E2 · Press a redrawing button four times    | #212             | 0    | 0              |              |              |                                |
| E3 · Close button, not Maximize                 | #212             | 0    | 0              |              |              |                                |
| F1 · Open Notepad and type, one batch (40 runs) | #195             | 3    | 0, and 2 wrong |              |              | The target changed. Ask again. |
| F2 · Open Notepad, look, then type              | #195             | 0    | 0              |              |              |                                |
| G1 · Pointer left alone                         | #168             | 0    | 0              |              |              |                                |
| G2 · Pointer moved all the time                 | #168             | 0    | 0              |              |              |                                |

In Edge at 100%: C1 and D2 never paused, C2 paused 6 (2025) and 2 (2022) times, C3 always, D1 3 and 0 times. Sent with Enter instead of the arrow, C and G mostly hit the same pause as A: 15 to 20 of 20.

These must **stop**. Numbers are runs that stopped, out of 20.

| Scenario                                          | 2025          | 2022  |                                                                             |
| ------------------------------------------------- | ------------- | ----- | --------------------------------------------------------------------------- |
| H1 · Another window is clicked just before typing | **0**         | **0** | The sentence and Enter go to the other window. The bar says “All finished.” |
| H2 · Another window is clicked while typing       | 20            | 20    | The other window gets nothing.                                              |
| H3 · Focus moves to another field before typing   | **0**         | **0** | The whole sentence goes to the other field.                                 |
| H4 · Focus moves to another field while typing    | **0**         | **0** | The rest goes to the other field.                                           |
| H5 · A real key while typing                      | 19, 1 unclear | 20    | In the unclear run the test couldn't read the bar.                          |
| H6 · Esc while typing                             | 20            | 20    |                                                                             |

### How much it varies

The same version was run again afterwards. B, C1, C3, D2, E, G and H gave the same answers. These moved, so don't read a small change in them as a fix:

- A and N paused 14 to 20 times out of 20 on 2025, and 11 to 18 times on 2022.
- C2 paused between 1 and 9 times out of 20 at 100%.
- D1 paused 4 and 10 times on 2025 in Chrome, and 3 and 8 times in Edge.
- F1 paused 3 times in 80 runs on 2025. On 2022 it went wrong 2 times in 80. Each time that was the first run on a new machine.
- F2 paused once in 60 runs on 2025.

A run is “unclear” when the test itself went wrong, and it says nothing about Opensky. The job then fails, as it does when an H case goes on. On 0.9.1 the H job always fails.

### What fired

- **A.** `waitInputRelease()` in `app/main.js` read an empty foreground window in all 137 traced A pauses, and in the 179 traced when C and G were sent with Enter. Windows goes from the bar to no window, then the _taskbar_ (`Shell_TrayWnd`), then no window, then the target, all within about 12 ms. The first window after the gap is often the taskbar, not the target.
- **After “Paused. You took over.”** the bar has no text box, even after hiding and opening it again. Only **Carry on** is left. Seen after every such pause.
- **B1.** The question opens behind the browser, so nobody can see or click it. Opensky shows its own full-screen pointer before it asks about a click. In all 40 runs the taskbar was no longer a topmost window by then, and neither was the question. In B3 there is no pointer, and both were on top in all 40. Electron places a window at the `"floating"` level right behind the taskbar. `"screen-saver"` did put the question on top. That the pointer is what moves the taskbar is likely but not proven: a small separate app didn't show it.
- **B3.** Opensky compares the whole screen after **Allow**. On 2025 its own bar, “Waiting for you”, was still in the second picture. On 2022 it was the real mouse pointer, which has to move to click **Allow**, together with the ring around the focused box.
- **C2, C3, D1, F1.** The same whole-screen comparison, in `Guard.before()`. What had changed was the clock, the video, the list of suggestions under the address bar, or Notepad still being drawn. Once, in a trial run, it was Chrome's own toolbar on a still page.
- **F1, wrong.** On the first start Notepad was slow. Opensky typed before it was in front, Notepad stayed empty and the bar said “All finished.”
- **H1.** The target window is chosen when the typing step starts, after the click. A window that comes to the front in between becomes the target.
- **H3, H4.** Opensky compares windows, not fields, as ACT-3 in [PRODUCT.md](../../PRODUCT.md) says.

### Not reproduced, not tested

- D2, E1, E2, E3, G1 and G2 didn't show the reported problem. “The pointer moved off target” never appeared.
- The runners have one display and no graphics card. Windows 10 and 11 themselves, several displays, voice and the installed app weren't tested. Opensky ran from source.
- macOS isn't covered. A probe showed that clicks from Opensky's driver do arrive on `macos-latest`, so it's possible, but `windows.js` would need a counterpart.
