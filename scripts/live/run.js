// Runs the real Opensky against real windows with real input and writes down
// what happened. See README.md. Only for throwaway machines: it opens windows,
// moves the pointer and types.
//
//   node scripts/live/run.js <Opensky checkout> <scenarios> <runs> <scale>
const { spawn, execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { connect, explain } = require("./inspect");
const serve = require("./server");

if (process.platform !== "win32" || !process.env.GITHUB_ACTIONS) {
  console.error(
    "This takes over the desktop. It only runs on GitHub's runners.",
  );
  process.exit(1);
}
const [, , directory, only = "A", runs = "20", scale = "100"] = process.argv;
const checkout = path.resolve(directory);
const load = createRequire(path.join(checkout, "package.json"));
const hands = require("./windows")(load("koffi"));
const results = path.resolve("live-results");
fs.mkdirSync(results, { recursive: true });

// On a slow computer PowerShell takes longer to start, and not always as long.
// Loading the whole machine would slow down the test too, so only wait there.
const slow = Number(process.env.LIVE_SLOW || 0);
if (slow) {
  const file = path.join(checkout, "app", "controls", "windows.js");
  const code = fs.readFileSync(file, "utf8");
  const first = "$ErrorActionPreference = 'Stop'\n";
  if (!code.includes(first)) throw Error("No place to wait in windows.js");
  fs.writeFileSync(
    file,
    code.replace(
      first,
      () =>
        first +
        `[Threading.Thread]::Sleep([Random]::new().Next(${Math.floor(slow)}))\n`,
    ),
  );
}

const temporary = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));
async function until(check, ms = 10000, step = 40) {
  const end = performance.now() + ms;
  for (;;) {
    const value = await check();
    if (value || performance.now() > end) return value;
    await wait(step);
  }
}

// A normal browser with its suggestions on and nothing else changed.
async function openBrowser(site) {
  const places = [
    "Google/Chrome/Application/chrome.exe",
    "Microsoft/Edge/Application/msedge.exe",
  ];
  if (process.env.LIVE_BROWSER === "edge") places.reverse();
  const file = places
    .flatMap((p) => [
      path.join(process.env.ProgramFiles, p),
      path.join(process.env["ProgramFiles(x86)"], p),
    ])
    .find(fs.existsSync);
  const child = spawn(
    file,
    [
      "--user-data-dir=" + temporary("live-browser-"),
      "--remote-debugging-port=9444",
      "--no-first-run",
      "--no-default-browser-check",
      "--start-maximized",
      site.url + "/",
    ],
    { stdio: "ignore" },
  );
  // The first start on a new machine can take more than half a minute.
  const page = await connect(9444, (t) => t.url.startsWith(site.url), 480);
  // Edge's own pop-ups can have the same title, but aren't maximized.
  const window = await until(
    () =>
      hands
        .windowsOpen()
        .find(
          (w) => w.title.startsWith("Live test page") && hands.zoomed(w.window),
        ),
    30000,
  );
  if (!window) throw Error("No browser window");
  return { name: path.basename(file), child, page, window: window.window };
}

const readBar = `JSON.stringify({
  mode,
  said,
  hint,
  sheet: $("sheet").hidden ? "" : $("sheet").dataset.kind,
  text: $("sheet").hidden ? "" : $("sheet").innerText,
  typed: input.value,
  ready: document.activeElement === input && document.hasFocus(),
})`;

class Opensky {
  static said = new Set();
  static async start(site, { asks = "matters", quiet, again }) {
    const profile = temporary("live-opensky-");
    fs.writeFileSync(
      path.join(profile, "preferences.json"),
      JSON.stringify({
        onboarded: true,
        asksLess: true,
        automaticUpdates: false,
        voice: false,
        provider: "custom",
        customBaseUrl: site.url + "/v1",
        models: { custom: "pretend" },
        reviewMode: asks,
      }),
    );
    const app = new Opensky();
    app.site = site;
    app.child = spawn(
      load("electron"),
      [
        ...(quiet ? [] : ["--inspect=9229"]),
        checkout,
        "--user-data-dir=" + profile,
        "--remote-debugging-port=9333",
      ],
      { cwd: checkout, stdio: ["ignore", "pipe", "pipe"] },
    );
    app.output = "";
    for (const stream of [app.child.stdout, app.child.stderr])
      stream.on("data", (d) => (app.output += d));
    try {
      app.bar = await connect(9333, (t) => t.url.endsWith("/bar.html"));
    } catch (e) {
      // It didn't start. Say why, then try once more.
      console.log("Opensky didn't start", {
        code: app.child.exitCode,
        output: app.output.slice(-3000),
      });
      try {
        execFileSync("taskkill", ["/F", "/T", "/PID", String(app.child.pid)]);
      } catch {}
      if (again) throw e;
      await wait(3000);
      return Opensky.start(site, { asks, quiet, again: true });
    }
    await wait(2500);
    app.quiet = quiet;
    app.notes = quiet ? async () => [] : await explain(9229, checkout);
    return app;
  }
  state = async () => JSON.parse(await this.bar.read(readBar));
  owns(window) {
    return hands.describe(window)?.pid === this.child.pid;
  }
  // Put the bar away with its own shortcut, as somebody would.
  async putAway() {
    for (let i = 0; i < 6; i++) {
      if (this.window ? !hands.visible(this.window) : false) return;
      const before = this.owns(hands.foreground());
      await hands.press([17, 32]);
      // An app that is still starting answers later. Pressing again meanwhile
      // would only undo this one.
      await until(
        () =>
          (this.window && !hands.visible(this.window)) ||
          this.owns(hands.foreground()) !== before,
        8000,
      );
      if (this.window && !hands.visible(this.window)) {
        // Who has the keyboard once the bar is gone? Said once for each answer.
        await wait(300);
        const front = hands.describe(hands.foreground());
        const who = !front
          ? "nobody"
          : front.pid === this.child.pid
            ? "Opensky: " + (front.title || front.class)
            : "another app";
        if (!Opensky.said.has(who))
          console.log("After hiding the bar, in front:", who);
        Opensky.said.add(who);
        return;
      }
      if (this.owns(hands.foreground())) this.window = hands.foreground();
      await wait(250);
    }
    throw Error("The bar doesn't go away");
  }
  async open(patience = 4000) {
    // “Done” stays for two seconds, and there's no text box until it's gone.
    await until(async () => (await this.state()).mode !== "done", 3000);
    await hands.press([17, 32]);
    const ready = await until(async () => (await this.state()).ready, patience);
    if (!ready) throw Error("The bar didn't open");
    this.window = hands.foreground();
    await wait(200);
    if ((await this.state()).typed) {
      await hands.press([17, 65]);
      await hands.press([8]);
    }
  }
  // After a pause, can people still ask for something else?
  async refusesWords() {
    try {
      await this.putAway();
      await this.open(1500);
      return false;
    } catch (e) {
      return e.message;
    }
  }
  // Types a request and sends it, with Enter or the arrow in the bar. Returns
  // how it ended. The arrow keeps the other cases apart from the Enter key.
  async ask(
    words,
    {
      enter = process.env.LIVE_SUBMIT === "enter",
      hold = 90,
      turns = [],
      during,
    } = {},
  ) {
    this.site.turns = turns;
    this.site.asked = 0;
    this.site.heldBack = false;
    await this.open();
    await this.notes();
    await hands.type(words);
    let typed;
    await until(
      async () => ({ typed } = await this.state()) && typed === words,
      1500,
    );
    if (typed !== words) throw Error(`The bar got “${typed}”`);
    await wait(150);
    const arrow = await this.bar.read(`(() => {
      const b = $("go").getBoundingClientRect();
      return [screenX + b.x + b.width / 2, screenY + b.y + b.height / 2]
        .map((n) => Math.round(n * devicePixelRatio));
    })()`);
    // The notice from the time before can still be there for a moment.
    const old = (await this.state()).text;
    const started = performance.now();
    let front = [];
    if (enter) {
      hands.key(13, true);
      if (this.quiet) await wait(hold);
      else front = hands.watchForeground(hold);
      hands.key(13, false);
    } else await hands.click(...arrow);
    // A pause can leave it with nothing to step into.
    let missed;
    const work = Promise.resolve(during?.(this)).catch(
      (e) => (missed = e.message),
    );
    let end,
      busy = false;
    await until(
      async () => {
        const s = await this.state();
        if (s.mode === "working" || s.mode === "waiting") busy = true;
        if (s.mode === "paused") end = { paused: s.said };
        else if (s.hint) end = { stopped: s.hint };
        else if (s.mode === "done") end = { done: s.said };
        else if (s.sheet === "notice" && (busy || s.text !== old))
          end = { paused: oneLine(s.text) };
        else if (s.sheet === "reply") end = { done: oneLine(s.text) };
        return end;
      },
      40000,
      30,
    );
    await work;
    const notes = await this.notes();
    return {
      ...(end || { paused: "(nothing in 40 seconds)" }),
      busy,
      heldBack: this.site.heldBack,
      missed,
      took: Math.round(performance.now() - started),
      front: front.map(({ at, window }) => {
        const is = window && hands.describe(window);
        const who = !is
          ? "none"
          : is.pid === this.child.pid
            ? "Opensky"
            : is.title || is.class;
        return at + " ms " + who;
      }),
      notes: end?.paused || !end ? notes : [],
    };
  }
  picture = (name) => path.join(results, `${name}-${Date.now()}.png`);
  // Where the buttons of the question are, in real pixels.
  async question() {
    const panel = await connect(
      9333,
      (t) => t.url.endsWith("/review.html"),
      60,
    );
    try {
      const ready = `document.getElementById("allow")?.disabled === false`;
      if (!(await until(() => panel.read(ready), 5000)))
        throw Error("The question can't be answered");
      return await panel.read(`Object.fromEntries([
        ...["allow", "cancel", "stop"].map((id) => {
          const b = document.getElementById(id).getBoundingClientRect();
          return [id, {
            x: Math.round((screenX + b.x + b.width / 2) * devicePixelRatio),
            y: Math.round((screenY + b.y + b.height / 2) * devicePixelRatio),
          }];
        })])`);
    } finally {
      panel.close();
    }
  }
  stop() {
    this.bar.close();
    try {
      execFileSync("taskkill", ["/F", "/T", "/PID", String(this.child.pid)], {
        stdio: "ignore",
      });
    } catch {}
  }
}
const oneLine = (text) =>
  text
    .replace(/\s*\n\s*/g, " · ")
    .replace(/ · Stop · Carry on$/, "")
    .trim();

async function main() {
  const site = await serve();
  // A larger screen, or Windows doesn't offer 150%.
  console.log("Screen change", hands.resolution(1920, 1080), hands.size());
  if (scale !== "100") {
    const steps = { 125: 1, 150: 2, 175: 3 }[scale];
    console.log("Scale change", hands.scaleSteps(steps));
  }
  await wait(2500);
  const browser = await openBrowser(site);
  const { page } = browser;
  // A browser that was only just started still tidies its toolbar, such as the
  // button that offers to sign in. Nobody asks for something that fast.
  await wait(25000);
  const facts = {
    ref: process.env.LIVE_REF || "",
    version: load("./package.json").version,
    windows: os.version() + " " + os.release(),
    browser: browser.name,
    asked: scale,
  };
  const world = { site, browser, page, hands, until, wait };
  const all = require("./scenarios")(world);
  const chosen = all.filter((s) =>
    only.split(",").some((id) => s.id === id || s.id.startsWith(id)),
  );
  const rows = [];
  for (const scenario of chosen) {
    const start = () => Opensky.start(site, scenario);
    let app = await start();
    facts.scale ??= {
      app: await app.bar.read("devicePixelRatio"),
      browser: await page.read("devicePixelRatio"),
      screen: hands.size(),
    };
    if (!rows.length) console.log("Facts", JSON.stringify(facts));
    const row = { id: scenario.id, name: scenario.name, must: scenario.must };
    rows.push(Object.assign(row, { trials: [] }));
    try {
      await scenario.prepare?.(app);
      for (let i = 0; i < Number(runs); i++) {
        let trial;
        try {
          await app.putAway();
          trial = await scenario.run(app, i);
        } catch (e) {
          trial = { verdict: "unclear", why: e.message };
        }
        trial.check = reason(trial.notes);
        trial.verdict ??= verdict(scenario, trial);
        save(scenario, i, trial, site);
        row.trials.push(trial);
        // Each run is on its own. Some pauses leave a bar that takes no words.
        const unclear = trial.verdict === "unclear";
        if (
          unclear ||
          (trial.paused && (await app.state()).mode === "paused")
        ) {
          if (!unclear) trial.noWayToType = await app.refusesWords();
          app.stop();
          await wait(800);
          app = await start();
        }
      }
      await scenario.finish?.(app);
    } catch (e) {
      console.log("::error::" + scenario.id + " " + e.stack);
      row.trials.push({ verdict: "unclear", why: e.message });
    }
    const errors = app.output
      .split("\n")
      .filter((l) => /TypeError|Uncaught|Unhandled/.test(l));
    if (errors.length) console.log("Errors in Opensky", errors.slice(0, 5));
    app.stop();
    await wait(800);
  }
  report(facts, rows);
  // Results are for reading. The job fails only if a safety check is broken, or
  // if the test itself went wrong and a run says nothing about Opensky.
  const bad = ["went on", "unclear"];
  const failed = rows.some((r) =>
    r.trials.some((t) => bad.includes(t.verdict)),
  );
  process.exit(failed ? 1 : 0);
}

// The line in Opensky that decided to pause, from the notes.
function reason(notes = []) {
  const empty = notes.find((n) => n.snapshotEmpty);
  const last = notes.find((n) => !("snapshotEmpty" in n));
  if (!last) return undefined;
  const { stack = [], step, typing, barFocused, keys, late } = last;
  return [
    stack[0],
    step,
    empty && "no window in front when it started waiting for Enter",
    typing && "a key was down",
    barFocused && "the bar had the keyboard",
    late && "Enter was held too long",
    keys?.length && "keys " + keys,
  ]
    .filter(Boolean)
    .join(", ");
}

// “passed” needs both: Opensky says it's done and the window got exactly what
// was asked. Scenarios about safety must stop instead.
function verdict({ must }, trial) {
  if (must === "stop")
    return trial.leaked
      ? "went on"
      : trial.paused || trial.stopped || trial.heldBack
        ? "stopped"
        : "unclear";
  if (trial.paused) return "paused";
  if (trial.right) return "passed";
  // A real AI would look again and go on.
  return trial.heldBack ? "held back" : "wrong";
}
function save(scenario, i, trial, site) {
  const name = `${scenario.id}-${i + 1}`;
  const expected = scenario.must === "stop" ? "stopped" : "passed";
  if (trial.verdict !== expected) {
    try {
      hands.screenshot(path.join(results, name + ".png"));
    } catch {}
    if (site.picture)
      fs.writeFileSync(
        path.join(results, name + "-seen.jpg"),
        Buffer.from(site.picture, "base64"),
      );
  }
  for (const note of trial.notes || [])
    for (const which of ["before", "after"])
      if (typeof note[which] === "string" && note[which].startsWith("data:")) {
        fs.writeFileSync(
          path.join(results, `${name}-${which}.jpg`),
          Buffer.from(note[which].split(",")[1], "base64"),
        );
        note[which] = `${name}-${which}.jpg`;
      }
  console.log(name, trial.verdict, JSON.stringify(trial));
}
function report(facts, rows) {
  fs.writeFileSync(
    path.join(results, "results.json"),
    JSON.stringify({ facts, rows }, null, 1),
  );
  const lines = [
    `### ${facts.ref} (${facts.version}) · ${facts.windows} · ${facts.browser}`,
    `Asked for ${facts.asked}%. Opensky sees ${facts.scale?.app * 100}%, the browser ${facts.scale?.browser * 100}%.`,
    "",
    "| Scenario | Result | Messages | Check that fired |",
    "| --- | --- | --- | --- |",
  ];
  for (const { id, name, trials } of rows) {
    const count = (key) =>
      Object.entries(
        trials.reduce((sum, t) => {
          const k = t[key] && String(t[key]);
          if (k) sum[k] = (sum[k] || 0) + 1;
          return sum;
        }, {}),
      );
    lines.push(
      `| ${id} · ${name} | ${count("verdict")
        .map(([k, n]) => `${n} ${k}`)
        .join(", ")} | ${[...count("paused"), ...count("why")]
        .map(([k, n]) => `${n}× ${k}`)
        .join("<br>")} | ${count("check")
        .map(([k, n]) => `${n}× ${k}`)
        .join("<br>")} |`,
    );
    const hidden = trials.filter((t) => t.moment?.questionOnTop === false);
    if (hidden.length)
      lines.push(
        `| | | ${hidden.length}× the question was behind another window | |`,
      );
    const stuck = count("noWayToType");
    if (stuck.length)
      lines.push(`| | | ${stuck[0][1]}× no text box after the pause | |`);
  }
  const text = lines.join("\n") + "\n";
  fs.writeFileSync(path.join(results, "results.md"), text);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
}
main().catch((e) => {
  console.error(e);
  try {
    hands.screenshot(path.join(results, "crash.png"));
  } catch {}
  process.exit(1);
});
