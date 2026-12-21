const test = require("node:test");
const assert = require("node:assert/strict");
const jev = require("../app/jev");
const { JevClient } = require("../app/jev-client");
const { Guard } = require("../app/controls/guard");
const { Access } = require("../app/controls/platform");
const { controlMap } = require("../app/controls/map");
const { effects, cost, needsHand } = require("../app/controls/cost");
const { validate } = require("../app/commands");
const {
  jevLaunch,
  jevSight,
  takeProviderEnvironment,
} = require("../app/providers");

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
function app({
  screens = [settings],
  replies = [],
  at,
  run,
  sight,
  status = () => {},
  delay = async () => assert.fail("waited before starting"),
} = {}) {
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
    status,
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
    // Only there when the app was started for finding by sight.
    ...(sight
      ? {
          sight: async (frame) => {
            pause();
            (log.pictures ??= []).push(frame);
            return sight === "unusable"
              ? null
              : { format: "jpg", base64: "pic-of-" + frame };
          },
        }
      : {}),
    // The app never lets a client act without a binding.
    act: () => assert.fail("acted outside the binding"),
    bounds: () => assert.fail("read the screen itself"),
  };
  const client = new JevClient("k-test", callbacks, {
    access: { run: () => assert.fail("read the controls itself") },
    delay,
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

test("pictures go to Jev only when the app is started for that", () => {
  const key = "k-test";
  assert.equal(jevLaunch({ OPENSKY_JEV: "sight", TYPESAFE_API_KEY: key }), key);
  assert.equal(jevSight({ OPENSKY_JEV: "sight", TYPESAFE_API_KEY: key }), true);
  for (const env of [
    { OPENSKY_JEV: "1", TYPESAFE_API_KEY: key },
    { OPENSKY_JEV: "sight" },
    { OPENSKY_JEV: "Sight", TYPESAFE_API_KEY: key },
    { TYPESAFE_API_KEY: key },
    {},
  ])
    assert.equal(jevSight(env), false);
});

const found = (noul = 0.96, effect = "none") => ({
  answers: {
    present: { noul },
    where: {
      box: { left: 0.4, top: 0.2, right: 0.5, bottom: 0.25 },
      confidence: 0.9,
    },
    effect: pick(effects, effect),
  },
});
const checked = (finished) => ({
  answers: { happened: { noul: 0.9 }, finished: { noul: finished } },
});
const empty = [window()];

test("without that, an empty or unhelpful list never sends a picture", async () => {
  const none = app({ screens: empty });
  await none.client.ask("press play");
  assert.deepEqual(none.log.sent, []);
  assert.match(none.log.errors[0], /can’t read any controls/);
  const unlisted = app({ replies: [reply("LOOK")] });
  await unlisted.client.ask("press play");
  assert.equal(unlisted.log.sent.length, 1);
  assert.equal(unlisted.log.sent[0].body.assets, undefined);
  assert.match(unlisted.log.errors[0], /isn’t in the list/);
});

test("by sight: one click where Jev found the target, then a look at the result", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [found(0.96, "send"), checked(0.95)],
  });
  await client.ask("press play");
  // The click goes through the picture Jev was shown.
  assert.deepEqual(log.acts, [
    {
      frame: "frame-1",
      steps: [{ action: "click", x: 450, y: 225, effect: "send" }],
    },
  ]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  assert.deepEqual(log.pictures, ["frame-1", "frame-2"]);
  const [locate, check] = log.sent.map((s) => s.body);
  assert.deepEqual(Object.keys(locate.questions), [
    "present",
    "where",
    "effect",
  ]);
  assert.equal(Object.values(locate.assets)[0].data_base64, "pic-of-frame-1");
  assert.match(locate.questions.where.instructions, /press play/);
  assert.deepEqual(Object.keys(check.questions), ["happened", "finished"]);
  assert.equal(Object.values(check.assets)[0].data_base64, "pic-of-frame-2");
});

test("by sight: a listed control is still chosen from the list, with no picture", async () => {
  const { client, log } = app({
    sight: true,
    replies: [reply("CLICK", "2"), reply("DONE")],
  });
  await client.ask("turn on dark mode");
  assert.equal(log.pictures, undefined);
  assert.ok(log.sent.every((s) => !s.body.assets));
  assert.deepEqual(log.done, ["Done"]);
});

test("by sight: when the list doesn't have it, Jev looks", async () => {
  const { client, log } = app({
    sight: true,
    replies: [reply("LOOK"), found(), checked(0.9)],
  });
  await client.ask("press play");
  assert.equal(log.acts.length, 1);
  assert.equal(log.acts[0].steps[0].action, "click");
  assert.deepEqual(log.done, ["Done"]);
});

test("by sight: no target, no click", async () => {
  for (const [answer, sight] of [
    [found(0.3), true],
    [{ answers: {} }, true],
    [{ answers: { ...found().answers, effect: undefined } }, true],
    [found(), "unusable"],
  ]) {
    const { client, log } = app({ screens: empty, sight, replies: [answer] });
    await client.ask("press play");
    assert.deepEqual(log.acts, []);
    assert.deepEqual(log.done, []);
    assert.equal(log.errors.length, 1);
    assert.match(log.errors[0], /Nothing was done/);
  }
});

test("by sight: it clicks once and never again on its own", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [found(), checked(0.2), found(), found()],
  });
  await client.ask("press play");
  assert.equal(log.acts.length, 1);
  assert.deepEqual(log.done, []);
  assert.match(log.errors[0], /can’t see that the request is finished/);
  assert.equal(log.sent.length, 2);
  // An unreadable check is no verdict either.
  const odd = app({
    screens: empty,
    sight: true,
    replies: [found(), { answers: {} }],
  });
  await odd.client.ask("press play");
  assert.deepEqual(odd.log.done, []);
  assert.equal(odd.log.acts.length, 1);
});

test("by sight: a stop at any pause ends the turn silently", async () => {
  const script = () => [found(), checked(0.95)];
  const whole = app({ screens: empty, sight: true, replies: script() });
  await whole.client.ask("press play");
  const pauses = whole.log.pauses;
  // A picture, its list, its copy for Jev and a request, twice, and a click.
  assert.equal(pauses, 9);
  for (const stop of ["interrupt", "close"])
    for (let n = 1; n <= pauses; n++) {
      let acted;
      const { client, log } = app({
        screens: empty,
        sight: true,
        replies: script(),
        at: (count, c) => {
          if (count !== n) return;
          acted = log.acts.length;
          c[stop]();
        },
      });
      await client.ask("press play");
      const where = stop + " at pause " + n;
      assert.equal(log.acts.length, acted, where);
      assert.equal(log.pauses, n, where);
      assert.deepEqual(log.done, [], where);
      assert.deepEqual(log.errors, [], where);
    }
});

test("the picture for Jev is sized to its limits, or there is none", () => {
  const { jevPicture } = require("../app/jev-picture");
  const made = [];
  const fake = (width, height, bytes = "jpeg") => ({
    createFromDataURL: () => ({
      getSize: () => ({ width, height }),
      resize(size) {
        made.push(size);
        return this;
      },
      toJPEG: (quality) => Buffer.from(bytes + quality),
    }),
  });
  const frame = "data:image/jpeg;base64,AAAA";
  assert.deepEqual(jevPicture(fake(1280, 800), frame), {
    format: "jpg",
    base64: Buffer.from("jpeg80").toString("base64"),
  });
  assert.deepEqual(made, []);
  assert.ok(jevPicture(fake(3840, 2160), frame));
  assert.deepEqual(made, [{ width: 1568, height: 882 }]);
  // Too small, a long strip, an empty result or something that isn't a picture.
  assert.equal(jevPicture(fake(200, 200), frame), null);
  assert.equal(jevPicture(fake(8000, 300), frame), null);
  assert.equal(
    jevPicture(
      {
        createFromDataURL: () => ({
          getSize: () => ({ width: 1280, height: 800 }),
          toJPEG: () => Buffer.alloc(0),
        }),
      },
      frame,
    ),
    null,
  );
  for (const odd of ["", undefined, "file:///c:/secret.png", "frame-1"])
    assert.equal(jevPicture(fake(1280, 800), odd), null);
});

test("by sight: a click Jev calls harmless still counts as one nobody can name", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [found(0.96, "none"), checked(0.95)],
  });
  await client.ask("press play");
  const [step] = log.acts[0].steps;
  // No effect at all, which the app reads as unknown and asks about by hand.
  assert.deepEqual(step, { action: "click", x: 450, y: 225 });
  assert.doesNotThrow(() => validate([{ ...step }]));
  assert.equal(cost(step, { item: null }), "unknown");
  assert.equal(needsHand(step, "unknown", null), true);
  // A declared effect is passed on as it is.
  const paid = app({
    screens: empty,
    sight: true,
    replies: [found(0.96, "pay"), checked(0.95)],
  });
  await paid.client.ask("buy it");
  assert.equal(cost(paid.log.acts[0].steps[0], { item: null }), "pay");
});

test("by sight: a box Jev gave no confidence for is not clicked", async () => {
  const unsure = found();
  unsure.answers.where.confidence = null;
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [unsure],
  });
  await client.ask("press play");
  assert.deepEqual(log.acts, []);
  assert.match(log.errors[0], /Nothing was done/);
});

test("by sight: only a missing control brings out the picture", async () => {
  // Unsure, blocked, nonsense and waiting end as they do without sight.
  for (const answer of [
    {
      answers: {
        ...reply("CLICK").answers,
        operation: pick(ops, "CLICK", 0.3),
      },
    },
    reply("BLOCKED"),
    { answers: {} },
  ]) {
    const { client, log } = app({ sight: true, replies: [answer] });
    await client.ask("press play");
    assert.equal(log.pictures, undefined);
    assert.deepEqual(log.acts, []);
    assert.equal(log.errors.length, 1);
  }
  const waiting = app({
    sight: true,
    replies: [reply("WAIT"), reply("DONE")],
    delay: async () => {},
  });
  await waiting.client.ask("press play");
  assert.equal(waiting.log.pictures, undefined);
});

test("by sight: not after a step from the list in the same request", async () => {
  // Jev isn't told what it already did, so it could undo it.
  const { client, log } = app({
    sight: true,
    replies: [reply("CLICK", "2"), reply("LOOK"), found(), checked(0.9)],
  });
  await client.ask("turn on dark mode and press play");
  assert.equal(log.acts.length, 1);
  assert.equal(log.pictures, undefined);
  assert.match(log.errors[0], /isn’t in the list/);
});

test("by sight: a refused click ends the request without a second picture", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [found(), checked(0.95)],
    run: () => {
      throw Error("Paused · You took control");
    },
  });
  await client.ask("press play");
  assert.deepEqual(log.errors, ["Paused · You took control"]);
  assert.deepEqual(log.done, []);
  assert.equal(log.sent.length, 1);
  assert.deepEqual(log.pictures, ["frame-1"]);
});

test("by sight: done needs both the result and the whole request", async () => {
  for (const [happened, finished, done] of [
    [0.9, 0.9, true],
    [0.1, 0.9, false],
    [0.9, 0.1, false],
  ]) {
    const { client, log } = app({
      screens: empty,
      sight: true,
      replies: [
        found(),
        {
          answers: {
            happened: { noul: happened },
            finished: { noul: finished },
          },
        },
      ],
    });
    await client.ask("press play");
    assert.deepEqual(log.done, done ? ["Done"] : []);
  }
});

test("by sight: a stop while the picture is prepared reports nothing", async () => {
  let turn;
  const { client, log } = app({
    screens: empty,
    sight: "unusable",
    at: (count, c) => {
      // The third pause is the picture being prepared.
      if (count === 3) c.interrupt();
    },
  });
  turn = client.ask("press play");
  await turn;
  assert.deepEqual(log.errors, []);
  assert.deepEqual(log.sent, []);
});

const acts = ["CLICK", "TYPE"];
const field = (act = "TYPE", p) => {
  const reply = found();
  reply.answers.act = pick(acts, act, p);
  return reply;
};
const withType = [...ops, "TYPE_TEXT"];
const chooseType = (op = "TYPE_TEXT", target = "1") => ({
  answers: {
    operation: pick(withType, op),
    click_target: pick(["1", "2"], target),
    effect_1: pick(effects, "none"),
    effect_2: pick(effects, "none"),
  },
});
const typed = 'put "hello world" in the search box';

test("typing: a click on the field Jev found, then the quoted text, as one step", async () => {
  const { client, log } = app({
    sight: true,
    replies: [chooseType(), field(), checked(0.95)],
  });
  await client.ask(typed);
  assert.deepEqual(log.acts, [
    {
      frame: "frame-1",
      steps: [
        { action: "click", x: 450, y: 225 },
        { action: "type", text: "hello world" },
      ],
    },
  ]);
  assert.doesNotThrow(() => validate(log.acts[0].steps.map((s) => ({ ...s }))));
  assert.deepEqual(log.done, ["Done"]);
  // The list was asked first, with typing on offer, and no picture.
  const [first, locate] = log.sent.map((s) => s.body);
  assert.ok(first.questions.operation.criteria.TYPE_TEXT);
  assert.equal(first.assets, undefined);
  assert.deepEqual(Object.keys(locate.questions), [
    "present",
    "where",
    "effect",
    "act",
  ]);
});

test("typing: with an empty list it goes straight to the picture", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [field(), checked(0.95)],
  });
  await client.ask(typed);
  assert.deepEqual(log.acts[0].steps, [
    { action: "click", x: 450, y: 225 },
    { action: "type", text: "hello world" },
  ]);
});

test("typing: quotes around a name don't make it type", async () => {
  // Jev says the spot is to be clicked, so only a click goes out.
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [field("CLICK"), checked(0.95)],
  });
  await client.ask('press the "Advanced view" box');
  assert.deepEqual(log.acts[0].steps, [{ action: "click", x: 450, y: 225 }]);
});

test("typing: nothing is typed on a guess, without quotes or without sight", async () => {
  const unsure = app({
    screens: empty,
    sight: true,
    replies: [field("TYPE", 0.55)],
  });
  await unsure.client.ask(typed);
  assert.deepEqual(unsure.log.acts, []);
  assert.match(unsure.log.errors[0], /Nothing was done/);
  const missing = found();
  const noAnswer = app({ screens: empty, sight: true, replies: [missing] });
  await noAnswer.client.ask(typed);
  assert.deepEqual(noAnswer.log.acts, []);
  // No quotes: typing isn't offered, and the picture asks nothing about it.
  const plain = app({
    screens: empty,
    sight: true,
    replies: [found(), checked(0.95)],
  });
  await plain.client.ask("put hello in the search box");
  assert.equal(plain.log.sent[0].body.questions.act, undefined);
  assert.deepEqual(plain.log.acts[0].steps, [
    { action: "click", x: 450, y: 225 },
  ]);
  // Started for names only: typing isn't offered at all.
  const names = app({ replies: [reply("LOOK")] });
  await names.client.ask(typed);
  assert.equal(
    names.log.sent[0].body.questions.operation.criteria.TYPE_TEXT,
    undefined,
  );
  assert.deepEqual(names.log.acts, []);
});

test("typing: not after a step from the list in the same request", async () => {
  const { client, log } = app({
    sight: true,
    replies: [chooseType("CLICK", "2"), chooseType(), field(), checked(0.9)],
  });
  await client.ask('turn on dark mode and put "hi" in the box');
  assert.equal(log.acts.length, 1);
  assert.equal(log.pictures, undefined);
  // Typing isn't even offered once a step has been taken.
  assert.ok(log.sent[0].body.questions.operation.criteria.TYPE_TEXT);
  assert.equal(
    log.sent[1].body.questions.operation.criteria.TYPE_TEXT,
    undefined,
  );
  assert.equal(log.errors.length, 1);
});

const wide = (act = "TYPE") => {
  const reply = field(act);
  reply.answers.where.box = { left: 0.08, top: 0.4, right: 0.92, bottom: 0.45 };
  return reply;
};

test("typing: a field as wide as its window is found, a wide thing to click is not", async () => {
  const typing = app({
    screens: empty,
    sight: true,
    replies: [wide(), checked(0.95)],
  });
  await typing.client.ask(typed);
  assert.deepEqual(typing.log.acts[0].steps, [
    { action: "click", x: 500, y: 425 },
    { action: "type", text: "hello world" },
  ]);
  const clicking = app({
    screens: empty,
    sight: true,
    replies: [wide("CLICK")],
  });
  await clicking.client.ask('press the "File" menu');
  assert.deepEqual(clicking.log.acts, []);
  assert.match(clicking.log.errors[0], /Nothing was done/);
});

test("typing: the text is typed exactly, and the check is told", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [field(), checked(0.95)],
  });
  await client.ask('put "  Caf\u00e9  \uff11 " in the name box');
  assert.equal(log.acts[0].steps[1].text, "  Caf\u00e9  \uff11 ");
  assert.match(
    log.sent[1].body.questions.happened.instructions,
    /text was just typed/,
  );
  // Without typing, the picture is asked for a control, as before.
  const click = app({
    screens: empty,
    sight: true,
    replies: [found(), checked(0.95)],
  });
  await click.client.ask("press play");
  const [locate, check] = click.log.sent.map((s) => s.body);
  assert.match(
    locate.questions.where.instructions,
    /the one control to click next/,
  );
  assert.match(
    check.questions.happened.instructions,
    /one click was just made/,
  );
});

test("typing: not onto a listed control, which is never a text field", async () => {
  // The box sits on the Save button of the list.
  const onButton = field();
  onButton.answers.where.box = {
    left: 0.1,
    top: 0.1,
    right: 0.2,
    bottom: 0.14,
  };
  const { client, log } = app({
    sight: true,
    replies: [chooseType(), onButton],
  });
  await client.ask(typed);
  assert.deepEqual(log.acts, []);
  assert.match(log.errors[0], /isn’t a text field/);
});

test("typing: quotes that can't be used stop the request instead of clicking", async () => {
  for (const request of [
    'put "a" and "b" in the boxes',
    'put "tab\there" in the box',
    'resize to 5" by 7"',
    'put "" in the box',
  ]) {
    const { client, log } = app({ screens: empty, sight: true });
    await client.ask(request);
    assert.deepEqual(log.sent, [], request);
    assert.deepEqual(log.acts, []);
    assert.equal(log.pictures, undefined);
    assert.match(log.errors[0], /one thing in quotes/);
  }
  // Started for names only, quotes are just part of the request.
  const names = app({ replies: [reply("CLICK", "2"), reply("DONE")] });
  await names.client.ask('press the "Dark mode" switch and "nothing" else');
  assert.equal(names.log.acts.length, 1);
});

test("typing: the person is told what will be typed before it goes out", async () => {
  const told = [];
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [field(), checked(0.95)],
    status: (text) => told.push([text, log.acts.length]),
  });
  await client.ask(typed);
  const said = told.find(([text]) => text.includes("hello world"));
  assert.ok(said, "the text was never shown");
  assert.equal(said[1], 0);
});
