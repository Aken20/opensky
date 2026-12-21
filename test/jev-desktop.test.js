const test = require("node:test");
const assert = require("node:assert/strict");
const jev = require("../app/jev");
const { JevClient } = require("../app/jev-client");
const { Guard } = require("../app/controls/guard");
const { Access } = require("../app/controls/platform");
const { controlMap } = require("../app/controls/map");
const { effects } = require("../app/controls/cost");
const { jevLaunch, takeProviderEnvironment } = require("../app/providers");

const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const control = (id, name, x = 100, y = 100) => ({
  id,
  role: "button",
  name,
  x,
  y,
  width: 100,
  height: 40,
});
const window = (...controls) => ({ window: "w1", controls });
const settings = window(control("a", "Save"), control("b", "Dark mode", 300));

test("Jev runs in the app only when it's launched for it, with its key", () => {
  assert.equal(
    jevLaunch({ OPENSKY_JEV: "1", TYPESAFE_API_KEY: "k-test" }),
    "k-test",
  );
  for (const env of [
    { OPENSKY_JEV: "1", TYPESAFE_API_KEY: "   " },
    { TYPESAFE_API_KEY: "k-test" },
    { OPENSKY_JEV: "1" },
    { OPENSKY_JEV: "0", TYPESAFE_API_KEY: "k-test" },
    { OPENSKY_JEV: "true", TYPESAFE_API_KEY: "k-test" },
    { OPENSKY_JEV: "1", OPENROUTER_API_KEY: "x" },
    {},
  ])
    assert.equal(jevLaunch(env), "");
  // The app reads both once, and no helper inherits the key.
  const env = { OPENSKY_JEV: "1", TYPESAFE_API_KEY: "k-test", PATH: "p" };
  assert.equal(jevLaunch(takeProviderEnvironment(env)), "k-test");
  assert.equal(env.TYPESAFE_API_KEY, undefined);
});

test("the guard gives the controls of the picture it was just shown, and no other", async () => {
  let reads = 0;
  const guard = new Guard({
    bounds: () => bounds,
    access: new Access({ snapshot: () => (reads++, settings) }, 120),
    read: async () => "before",
    patchMatches: (a, b) => a === b,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
  });
  assert.deepEqual(await guard.listed("one"), []);
  await guard.observe("one");
  const items = await guard.listed("one");
  assert.deepEqual(
    items.map((i) => i.name),
    ["Save", "Dark mode"],
  );
  // The same read the guard checks a click against, not another one.
  assert.equal(reads, 1);
  assert.deepEqual(await guard.listed("other"), []);
  assert.deepEqual(await guard.listed(""), []);
  await guard.observe("two");
  assert.deepEqual(await guard.listed("one"), []);
  assert.equal((await guard.listed("two")).length, 2);
  // Asked about one picture while the next one arrives: nothing.
  const early = guard.listed("two");
  await guard.observe("three");
  assert.deepEqual(await early, []);
});

test("in the app, a control that shares its spot with another is never clicked", async () => {
  const row = { ...control("r", "Invoice 12", 100, 100), width: 400 };
  const inner = control("d", "Delete item", 250, 100);
  const { client, log } = app({
    screens: [window(row, inner)],
    replies: [reply("CLICK", "1")],
  });
  await client.ask("open invoice 12");
  assert.deepEqual(log.acts, []);
  assert.match(log.errors[0], /overlaps/);
});

const ops = Object.keys(
  jev.decisionRequest({ goal: "g", items: [{ role: "button", name: "x" }] })
    .questions.operation.criteria,
);
function pick(ids, chosen, p = 0.95) {
  const rest = (1 - p) / (ids.length - 1 || 1);
  return {
    choice: chosen,
    confidence: p,
    probabilities: Object.fromEntries(
      ids.map((id) => [id, id === chosen ? p : rest]),
    ),
  };
}
const reply = (op, target = "1", effect = "none") => ({
  answers: {
    operation: pick(ops, op),
    click_target: pick(["1", "2"], target),
    effect_1: pick(effects, effect),
    effect_2: pick(effects, effect),
  },
});

// The app's side: a picture, the controls read for it and a one-use binding.
function app({ screens = [settings], replies = [], at, run } = {}) {
  const log = {
    sent: [],
    acts: [],
    done: [],
    errors: [],
    frames: [],
    pauses: 0,
  };
  const lists = new Map();
  const pause = () => {
    log.pauses++;
    at?.(log.pauses, client);
  };
  let shown;
  const callbacks = {
    arm: () => {},
    cancel: () => (log.cancels = (log.cancels ?? 0) + 1),
    status: () => {},
    done: (text) => log.done.push(text),
    error: (message) => log.errors.push(message),
    frame: async () => {
      pause();
      const frame = "frame-" + (log.frames.length + 1);
      const screen = screens[Math.min(log.frames.length, screens.length - 1)];
      lists.set(frame, controlMap(screen, bounds));
      log.frames.push(frame);
      return frame;
    },
    observe: async (frame) => {
      shown = frame;
      return "";
    },
    bind: (frame) => {
      let used = false;
      return async (steps) => {
        assert.equal(used, false, "a binding runs once");
        used = true;
        log.acts.push({ frame, steps });
        pause();
        return run ? run(steps) : "";
      };
    },
    listed: async (frame) => {
      pause();
      return frame === shown ? lists.get(frame) : [];
    },
    // The app never lets a client act without a binding.
    act: () => assert.fail("acted outside the binding"),
    bounds: () => assert.fail("read the screen itself"),
  };
  const client = new JevClient("k-test", callbacks, {
    access: { run: () => assert.fail("read the controls itself") },
    delay: async () => assert.fail("waited before starting"),
    ask: async (body, options) => {
      log.sent.push({ body, options });
      pause();
      const next = replies.shift();
      if (!next) throw Error("No reply was scripted");
      return typeof next === "function" ? next(client) : next;
    },
  });
  return { client, log };
}

test("in the app, a click goes through the picture its controls were read for", async () => {
  const { client, log } = app({
    replies: [reply("CLICK", "2"), reply("DONE")],
  });
  await client.ask("turn on dark mode");
  assert.deepEqual(log.acts, [
    {
      frame: "frame-1",
      steps: [{ action: "click", x: 350, y: 120, effect: "none" }],
    },
  ]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  // One picture for the click, one to see that it's done. No picture is sent.
  assert.deepEqual(log.frames, ["frame-1", "frame-2"]);
  assert.ok(!JSON.stringify(log.sent).includes("frame-"));
  assert.equal(log.sent[0].body.assets, undefined);
});

test("in the app, a declared effect and a scroll's place reach the step", async () => {
  const { client, log } = app({
    screens: [
      settings,
      window(control("a", "Row 2"), control("b", "More", 300)),
    ],
    replies: [
      reply("SCROLL_DOWN"),
      reply("CLICK", "1", "delete"),
      reply("DONE"),
    ],
  });
  await client.ask("delete the second row");
  assert.deepEqual(log.acts[0].steps, [
    { action: "scroll", x: 250, y: 120, dy: 600, effect: "none" },
  ]);
  assert.deepEqual(log.acts[1], {
    frame: "frame-2",
    steps: [{ action: "click", x: 150, y: 120, effect: "delete" }],
  });
});

test("in the app, a refusal or an unsure answer ends the request once", async () => {
  const refused = app({
    replies: [reply("CLICK"), reply("DONE")],
    run: () => {
      throw Error("Paused · You took control");
    },
  });
  await refused.client.ask("save");
  assert.deepEqual(refused.log.errors, ["Paused · You took control"]);
  assert.deepEqual(refused.log.done, []);
  const unsure = app({ replies: [reply("LOOK")] });
  await unsure.client.ask("play the next song");
  assert.deepEqual(unsure.log.acts, []);
  assert.match(unsure.log.errors[0], /isn’t in the list/);
  const empty = app({ screens: [window()] });
  await empty.client.ask("save");
  assert.deepEqual(empty.log.sent, []);
  assert.match(empty.log.errors[0], /can’t read any controls/);
});

test("in the app, a stop at any pause ends the turn silently", async () => {
  const script = () => [reply("CLICK", "2"), reply("DONE")];
  const whole = app({ replies: script() });
  await whole.client.ask("turn on dark mode");
  const pauses = whole.log.pauses;
  // A picture, its controls and a request, twice, and one click.
  assert.equal(pauses, 7);
  for (const stop of ["interrupt", "close"])
    for (let n = 1; n <= pauses; n++) {
      let acted;
      const { client, log } = app({
        replies: script(),
        at: (count, c) => {
          if (count !== n) return;
          acted = log.acts.length;
          c[stop]();
        },
      });
      await client.ask("turn on dark mode");
      const where = stop + " at pause " + n;
      assert.equal(log.acts.length, acted, where);
      assert.equal(log.pauses, n, where);
      assert.deepEqual(log.done, [], where);
      assert.deepEqual(log.errors, [], where);
    }
});

test("in the app, sound is ignored instead of breaking a typed request", () => {
  const { client } = app();
  assert.doesNotThrow(() => client.audio(new Uint8Array(4)));
  assert.equal(client.speech, undefined);
  assert.equal(client.voiceReady, undefined);
});
