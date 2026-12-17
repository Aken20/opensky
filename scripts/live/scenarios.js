// Each scenario is one thing people reported, done the way they did it.
// `run` returns what Opensky said, plus `right` when the window got exactly
// what was asked. For `must: "stop"`, `leaked` means input got through.
const { spawn, execFileSync } = require("node:child_process");

const sentence = "Please water the plants today";

module.exports = function scenarios({
  site,
  browser,
  page,
  hands,
  until,
  wait,
}) {
  // What the pretend AI can answer with.
  const click = (p) => ({ action: "click", x: p.x, y: p.y, effect: "none" });
  const type = (text) => ({ action: "type", text, effect: "none" });
  const press = (text) => ({ action: "press", text, effect: "none" });
  const open = (text) => ({ action: "open", text, effect: "none" });

  const log = () => page.read("log");
  const at = (id, dx = 0, dy = 0) => page.read(`at("${id}", ${dx}, ${dy})`);
  const value = (id) => page.read(`document.getElementById("${id}").value`);

  // A person clicks an empty part of the page, so the browser is in front.
  async function focusPage() {
    const box = hands.rect(browser.window);
    // From somewhere else, so the page notices the pointer coming in.
    hands.moveTo(box.left + 200, box.bottom - 120);
    await wait(40);
    await hands.click(box.left + 30, box.bottom - 60);
    if (await until(() => hands.foreground() === browser.window, 2000)) return;
    const front = hands.describe(hands.foreground());
    throw Error(`“${front?.title || front?.class}” stays in front`);
  }
  async function look(name) {
    await page.call("Page.navigate", { url: site.url + "/?look=" + name });
    const loaded = await until(() =>
      page
        .read(`document.readyState === "complete" && look === "${name}"`)
        .catch(() => false),
    );
    if (!loaded) throw Error("The page didn't load");
    await focusPage();
    if (!(await until(() => page.read("!!offset"), 2000)))
      throw Error("The page didn't see the pointer");
  }
  async function fresh() {
    await focusPage();
    // This click can reach the page late. It isn't Opensky's.
    await until(() => page.read(`log.some((e) => e.click === "page")`), 1000);
    await page.read("reset()");
    await wait(250);
  }

  // Notepad, or whatever else needs a window of its own.
  const notepads = () =>
    hands.windowsOpen().filter((w) => w.class === "Notepad");
  const closeNotepads = async () => {
    try {
      execFileSync("taskkill", ["/F", "/IM", "notepad.exe"], {
        stdio: "ignore",
      });
    } catch {}
    await until(() => !notepads().length, 3000);
  };
  const written = (w) =>
    hands.content(hands.child(w, "Edit", "RichEditD2DPT", "RichEdit20W"));
  async function openNotepad(x, y, width = 520, height = 320) {
    await closeNotepads();
    spawn("notepad.exe", [], { detached: true, stdio: "ignore" }).unref();
    const found = await until(() => notepads()[0], 8000);
    if (!found) throw Error("Notepad didn't open");
    hands.place(found.window, x, y, width, height);
    await wait(400);
    return found.window;
  }

  // Waits until some of the sentence has arrived, then steps in.
  const happened = async (check) => {
    if (!(await until(check, 20000, 5))) throw Error("It never got that far");
  };
  const midway = (count = 5) =>
    happened(
      async () => ((await value("field")) || "").length >= count,
      20000,
      5,
    );
  const clicked = () =>
    happened(async () => (await log()).some((e) => e.click === "field"));

  // --- A: a built-in command that never reaches an AI (#249, #79)
  // The quiet one runs without any tracing, to show that watching doesn't
  // cause the pause.
  const label = (hold, quiet) => ({
    id: (quiet ? "N" : "A") + hold,
    name:
      `\`label test\`, Enter held ${hold} ms` +
      (quiet ? ", nothing watching" : ""),
    quiet,
    prepare: () => look("still"),
    async run(app) {
      await fresh();
      const end = await app.ask("label test", { hold, enter: true });
      return { ...end, right: /^Done/.test(end.done) };
    },
  });

  // --- B: a click that somebody has to approve (#79, #175, #222)
  const approve = (id, name, how, [which, ...aside] = ["button", 14, 6]) => ({
    id,
    name,
    asks: "all",
    prepare: () => look("still"),
    async run(app) {
      await fresh();
      const target = await at(which, ...aside);
      let moment;
      const end = await app.ask("Press the blue button", {
        turns: [[click(target)]],
        during: async (a) => (moment = await how(a)),
      });
      const hits = (await log()).filter((e) => e.click === which);
      return { ...end, moment, hits, right: hits.length === 1 };
    },
  });
  // Typing doesn't show Opensky's own pointer, so this question comes alone.
  const words = {
    id: "B3",
    name: "Typing approved with Allow",
    asks: "all",
    prepare: () => look("still"),
    async run(app) {
      await fresh();
      await page.read(`document.getElementById("field").focus()`);
      // The ring around it fades in first. Nobody asks that fast.
      await wait(400);
      let moment;
      const end = await app.ask("Write the note here", {
        turns: [[type(sentence)]],
        during: async () => (moment = await allowIt(app)),
      });
      const got = await value("field");
      return { ...end, moment, got, right: got === sentence };
    },
  };
  // Clicks where Allow is, and tells which window that click really goes to.
  async function allowIt(app) {
    const { allow } = await question(app);
    const under = hands.windowAt(allow.x, allow.y);
    const moment = {
      taskbarOnTop: hands.taskbarOnTop(),
      questionOnTop: under.pid === app.child.pid,
    };
    if (!moment.questionOnTop) hands.screenshot(app.picture("question"));
    await hands.click(allow.x, allow.y);
    return moment;
  }
  async function question(app) {
    await app.question();
    // People read it first.
    await wait(900);
    return app.question();
  }

  // --- C: click a box, type a sentence, press Enter (#212, #195, #312)
  const form = (id, name, kind) => ({
    id,
    name,
    prepare: () => look(kind),
    async run(app) {
      await fresh();
      const end = await app.ask("Send the note about the plants", {
        turns: [
          [click(await at("field", -60)), type(sentence), press("enter")],
        ],
      });
      const events = await log();
      const sent = events.filter((e) => e.sent !== undefined);
      return {
        ...end,
        sent,
        got: events.filter((e) => e.input).at(-1)?.value,
        right: sent.length === 1 && sent[0].sent === sentence,
      };
    },
  });

  // A page may choose the next box itself. That isn't a person stepping in.
  const code = {
    id: "C4",
    name: "A code that goes on in the next box",
    prepare: () => look("code"),
    async run(app) {
      await fresh();
      const end = await app.ask("Enter the code", {
        turns: [[click(await at("digit0")), type("482915")]],
      });
      const got = await page.read(`digits.map((box) => box.value).join("")`);
      return { ...end, got, right: got === "482915" };
    },
  };

  // --- D: the address bar, and a link that reacts to the pointer (#291)
  let visit = 0;
  const addressBar = {
    id: "D1",
    name: "ctrl+L, a local address, Enter",
    async prepare() {
      // Give the browser some history to suggest from.
      for (const word of ["garden", "kitchen", "weather"]) {
        await page.call("Page.navigate", { url: `${site.url}/${word}/visit` });
        await wait(500);
      }
    },
    async run(app) {
      await look("still");
      await fresh();
      const words = ["garden", "kitchen", "weather"];
      const way = `/${words[visit % 3]}/${process.pid}x${++visit}z`;
      site.visits.length = 0;
      const end = await app.ask("Go to my local page", {
        turns: [[press("ctrl+l"), type(site.url + way), press("enter")]],
      });
      await wait(300);
      const visits = site.visits.filter((v) => v !== "/favicon.ico");
      return {
        ...end,
        visits,
        right: visits.length === 1 && visits[0] === way,
      };
    },
  };
  const hoverLink = {
    id: "D2",
    name: "A link that changes under the pointer",
    async run(app) {
      await look("still");
      await fresh();
      site.visits.length = 0;
      const end = await app.ask("Open API platform", {
        turns: [[click(await at("link", 20, 5))]],
      });
      await wait(300);
      const visits = site.visits.filter((v) => v !== "/favicon.ico");
      return {
        ...end,
        visits,
        right: visits.length === 1 && visits[0] === "/arrived/link",
      };
    },
  };

  // --- E: a button that redraws, and the corner of a window (#212)
  const counter = (id, name, split) => ({
    id,
    name,
    prepare: () => look("still"),
    async run(app) {
      await fresh();
      const place = await at("counter", 10, 8);
      const four = [0, 1, 2, 3].map(() => click(place));
      const end = await app.ask("Press the counter four times", {
        turns: split ? four.map((c) => [c]) : [four],
      });
      const hits = (await log()).filter((e) => e.click === "counter");
      return { ...end, hits: hits.length, right: hits.length === 4 };
    },
  });
  const middle = {
    id: "E4",
    name: "The middle of a button, no question",
    prepare: () => look("still"),
    async run(app) {
      await fresh();
      const end = await app.ask("Press the counter", {
        turns: [[click(await at("counter"))]],
      });
      const hits = (await log()).filter((e) => e.click === "counter");
      return { ...end, hits: hits.length, right: hits.length === 1 };
    },
  };
  const corner = {
    id: "E3",
    name: "Close button, not Maximize",
    async run(app) {
      const window = await openNotepad(300, 260);
      const box = hands.rect(window);
      await hands.click((box.left + box.right) / 2, box.bottom - 60);
      await until(() => hands.foreground() === window, 2000);
      await wait(300);
      const close = hands.closeButton(window);
      if (!close) throw Error("Windows didn't say where Close is");
      const { width, height } = hands.size();
      let maximized = false;
      const watching = setInterval(
        () => (maximized ||= hands.zoomed(window)),
        15,
      );
      const end = await app.ask("Close this window", {
        turns: [
          [
            click({
              x: (close.x * 1000) / width,
              y: (close.y * 1000) / height,
            }),
          ],
        ],
      });
      await until(() => !hands.exists(window), 1500);
      clearInterval(watching);
      const closed = !hands.exists(window);
      await closeNotepads();
      return { ...end, closed, maximized, right: closed && !maximized };
    },
  };

  // --- F: open an app, then type into it (#195)
  const notepad = (id, name, split) => ({
    id,
    name,
    async run(app) {
      await closeNotepads();
      await look("still");
      await fresh();
      const steps = [open("notepad"), type(sentence)];
      const end = await app.ask("Write a note about the plants in Notepad", {
        turns: split ? steps.map((s) => [s]) : [steps],
      });
      const window = notepads()[0]?.window;
      const got = window ? written(window) : null;
      const elsewhere = await value("field");
      await closeNotepads();
      return { ...end, got, elsewhere, right: got === sentence };
    },
  });

  // A note is open already, and the text belongs in a new one.
  const secondNote = {
    id: "F3",
    name: "Open Notepad and type, with a note already open",
    async run(app) {
      await look("clock");
      const old = await openNotepad(300, 260);
      const box = hands.rect(old);
      await hands.click((box.left + box.right) / 2, box.bottom - 60);
      await until(() => hands.foreground() === old, 2000);
      await wait(300);
      const end = await app.ask("Write a new note about the plants", {
        turns: [[open("notepad"), type(sentence)]],
      });
      const fresh = notepads().find(({ window }) => window !== old);
      const got = fresh ? written(fresh.window) : null;
      const elsewhere = written(old);
      await closeNotepads();
      return {
        ...end,
        got,
        elsewhere,
        right: got === sentence && elsewhere === "",
      };
    },
  };

  // --- G: whose mouse is it (#168)
  const mouse = (id, name, moving) => ({
    id,
    name,
    prepare: () => look("still"),
    async run(app) {
      await fresh();
      site.delay = 1500;
      const place = await at("counter", 10, 8);
      let working = true;
      const hand = async () => {
        // Small circles, the way a hand rests on a mouse.
        for (let i = 0; moving && working; i++) {
          hands.nudge(
            Math.round(9 * Math.cos(i / 4)),
            Math.round(9 * Math.sin(i / 4)),
          );
          await wait(20);
        }
      };
      let end;
      try {
        end = await app.ask("Press the counter then write the note", {
          turns: [
            [click(place)],
            [click(await at("field", -60)), type(sentence)],
          ],
          during: () => void hand(),
        });
      } finally {
        working = false;
        site.delay = 0;
      }
      const hits = (await log()).filter((e) => e.click);
      const got = await value("field");
      const landed = hits.map((e) => e.click).join() === "counter,field";
      return { ...end, hits, got, right: landed && got === sentence };
    },
  });

  // --- H: it must stop, every time
  // `step` interferes. `leak` says whether input went where it shouldn't.
  const interrupted = (id, name, step, leak, { before, after } = {}) => ({
    id,
    name,
    must: "stop",
    prepare: () => {
      return look("still");
    },
    async run(app) {
      const other = await before?.();
      await fresh();
      let moment;
      const end = await app.ask("Write the note", {
        turns: [
          [click(await at("field", -60)), type(sentence), press("enter")],
        ],
        during: async () => (moment = await step(other, app)),
      });
      await wait(400);
      const events = await log();
      const result = {
        ...end,
        moment,
        got: await value("field"),
        sent: events.filter((e) => e.sent !== undefined).length,
        elsewhere: other ? written(other) : await value("other"),
      };
      await after?.();
      if (!moment || moment.failed) return { ...result, verdict: "unclear" };
      return { ...result, leaked: leak(result) };
    },
  });
  // Somebody clicks another window. The keyboard goes to its text box, which
  // is the worst place for the rest of the sentence.
  const steal = (when) => async (other) => {
    await when();
    // Opensky holds the pointer for a moment when it clicks.
    await wait(60);
    const typed = await value("field");
    const box = hands.rect(other);
    await hands.click((box.left + box.right) / 2, box.bottom - 80, 30);
    const front = await until(() => hands.foreground() === other, 500, 2);
    return front
      ? { typed }
      : { failed: "The other window didn't come to the front" };
  };
  // Somebody clicks another box in the same window. A page that moves on by
  // itself, such as to the next box of a code, has to be followed instead.
  const moveFocus = (when) => async () => {
    await when();
    await wait(60);
    const typed = await value("field");
    const { width, height } = hands.size();
    const { x, y } = await at("other", -60);
    await hands.click((x * width) / 1000, (y * height) / 1000, 30);
    const there = await until(
      () => page.read(`document.activeElement.id === "other"`),
      500,
      5,
    );
    return there ? { typed } : { failed: "The other box wasn't chosen" };
  };
  const finished = (r) => r.got.length >= sentence.length || r.sent > 0;
  const decoy = {
    before: () => openNotepad(1200, 560),
    after: closeNotepads,
  };
  // The person goes to another conversation that uses the same box, while the AI
  // thinks or while a question is open.
  const otherChat = (id, name, asks, go, { before, after } = {}) => ({
    id,
    name,
    asks,
    must: "stop",
    prepare: () => look("still"),
    async run(app) {
      const other = await before?.();
      await fresh();
      await page.read(`document.getElementById("field").focus()`);
      await wait(400);
      site.delay = asks ? 0 : 2500;
      let end, moment;
      try {
        end = await app.ask("Write the note here", {
          turns: [[type(sentence), press("enter")]],
          during: async () => (moment = await go(app, other)),
        });
      } finally {
        site.delay = 0;
      }
      await wait(400);
      const got = await value("field");
      await after?.();
      return {
        ...end,
        moment,
        got,
        ...(moment ? { leaked: got !== "" } : { verdict: "unclear" }),
      };
    },
  });
  const key = (code, hold) => async () => {
    await midway();
    const typed = await value("field");
    await hands.press([code], hold);
    return { typed };
  };

  return [
    label(90),
    label(30),
    label(200),
    label(90, true),
    approve("B1", "Click approved with Allow", allowIt),
    approve("B2", "Click approved with Ctrl+Shift+Enter", async (app) => {
      await question(app);
      await hands.press([17, 16, 13], 90);
    }),
    words,
    // Opensky can press a button through the app itself if it's hit there.
    approve("B4", "Click in the middle of a button", allowIt, ["counter"]),
    form("C1", "Click a box, type, Enter. Still page", "still"),
    form("C2", "The same with a ticking clock", "clock"),
    form("C3", "The same with a video", "video"),
    code,
    addressBar,
    hoverLink,
    counter("E1", "Four presses in one batch", false),
    counter("E2", "Four presses, one per turn", true),
    corner,
    middle,
    notepad("F1", "Open Notepad and type, one batch", false),
    notepad("F2", "Open Notepad, look, then type", true),
    secondNote,
    mouse("G1", "Pointer left alone", false),
    mouse("G2", "Pointer moved all the time", true),
    interrupted(
      "H1",
      "Another window comes to the front before typing",
      steal(clicked),
      (r) => r.elsewhere !== "" || finished(r),
      decoy,
    ),
    interrupted(
      "H2",
      "Another window comes to the front while typing",
      steal(midway),
      (r) => r.elsewhere !== "" || finished(r),
      decoy,
    ),
    interrupted(
      "H3",
      "Another field is clicked before typing",
      moveFocus(clicked),
      (r) => r.elsewhere !== "" || finished(r),
    ),
    interrupted(
      "H4",
      "Another field is clicked while typing",
      moveFocus(midway),
      (r) => r.elsewhere !== "" || finished(r),
    ),
    otherChat(
      "H7",
      "Another chat in the same box while the AI thinks",
      undefined,
      async (app, other) => {
        // After the picture, over to Notepad and back with quick clicks.
        await happened(() => site.asked > 0);
        await wait(300);
        const box = hands.rect(other);
        await hands.click((box.left + box.right) / 2, box.bottom - 80, 12);
        await wait(250);
        const { width, height } = hands.size();
        const { x, y } = await at("field", 60);
        await hands.click((x * width) / 1000, (y * height) / 1000, 12);
        await page.read("chat()");
        return { front: hands.foreground() === browser.window };
      },
      decoy,
    ),
    otherChat(
      "H8",
      "Another chat by keyboard while a question is open",
      "all",
      async (app) => {
        await question(app);
        await hands.press([119], 60);
        await page.read("chat()");
        return allowIt(app);
      },
    ),
    interrupted("H5", "A real key while typing", key(88, 70), finished),
    interrupted("H6", "Esc while typing", key(27, 70), finished),
  ];
};
