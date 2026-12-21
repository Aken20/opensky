const test = require("node:test");
const assert = require("node:assert/strict");
const jev = require("../app/jev");
const { JevClient, planStopped } = require("../app/jev-client");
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
  zoom,
  apps,
  switchApp,
  plan,
  planner,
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
  // With close-ups on offer the app's pictures have to be real data URLs.
  const name = (n) =>
    zoom ? "data:image/jpeg;base64,frame00" + n : "frame-" + n;
  const take = () => {
    const frame = name(log.frames.length + 1);
    const screen = screens[Math.min(log.frames.length, screens.length - 1)];
    lists.set(frame, controlMap(screen, bounds));
    log.frames.push(frame);
    return frame;
  };
  const callbacks = {
    arm: () => {},
    cancel: () => (log.cancels = (log.cancels ?? 0) + 1),
    status,
    done: (text) => log.done.push(text),
    error: (message) => log.errors.push(message),
    frame: async () => {
      const frame = take();
      pause();
      return frame;
    },
    observe: async (frame) => {
      shown = frame;
      return "";
    },
    bind: (frame) => {
      let used = false;
      const bound = async (steps) => {
        assert.equal(used, false, "a binding runs once");
        used = true;
        log.acts.push({ frame, steps });
        pause();
        return run ? run(steps) : "";
      };
      // As in the app: a close-up uses up the binding it was asked through,
      // and comes with a new picture of the whole screen to bind next.
      bound.zoom = async (box) => {
        assert.equal(used, false, "a binding runs once");
        used = true;
        (log.zooms ??= []).push({ frame, box });
        const whole = zoom === "stale" ? null : take();
        pause();
        if (!whole) throw Error("Paused · The target changed. Ask again.");
        const cut = "data:image/jpeg;base64,crop000" + log.zooms.length;
        return {
          frame: whole,
          image: zoom === "blank" ? "" : cut,
          // The app rounds the cut inwards to whole pixels.
          region: zoom?.region ?? { ...box },
          bounds: { width: bounds.width, height: bounds.height },
        };
      };
      return bound;
    },
    // The app's own line, when it offers close-ups.
    ...(zoom ? { zoom: (box, _frame, bound) => bound.zoom(box) } : {}),
    listed: async (frame) => {
      pause();
      return frame === shown ? lists.get(frame) : [];
    },
    // Only there when the app was started for finding by sight.
    ...(sight
      ? {
          sight: async (frame, closeUp) => {
            (log.pictures ??= []).push(frame);
            if (closeUp) (log.enlarged ??= []).push(frame);
            pause();
            return sight === "unusable" || (sight === "no close-up" && closeUp)
              ? null
              : { format: "jpg", base64: "pic-of-" + frame };
          },
        }
      : {}),
    // Open apps and known apps, by name only, and the one step that switches.
    ...(apps
      ? {
          apps: async () => {
            pause();
            return typeof apps === "function" ? apps(log) : apps;
          },
        }
      : {}),
    ...(switchApp
      ? {
          switchApp: async (id, signal) => {
            (log.switches ??= []).push(id);
            pause();
            return switchApp(id, { log, signal });
          },
        }
      : {}),
    ...(plan
      ? {
          plan: async (text, options) => {
            (log.plans ??= []).push({ text, signal: options?.signal });
            pause();
            return typeof plan === "function"
              ? plan(text, { log, options })
              : plan;
          },
        }
      : {}),
    // Only there when somebody turned on “Plan from a picture”.
    ...(planner
      ? {
          planner: async (text, options) => {
            (log.planned ??= []).push({
              text,
              frame: options?.frame,
              signal: options?.signal,
              asked: log.sent.length,
            });
            pause();
            return typeof planner === "function"
              ? planner(text, { log, options })
              : planner;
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

test("by sight: a step that didn't work stops without another click", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [found(), failedCheck(), found(), found()],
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

// The check says the last step didn't work, even though it looked finished.
const failedCheck = () => ({
  answers: { happened: { noul: 0.2 }, finished: { noul: 0.2 } },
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
  // A close-up is enlarged: 432 by 324 is a 300 by 400 area of the picture.
  made.length = 0;
  assert.ok(jevPicture(fake(432, 324), frame, true));
  assert.deepEqual(made, [{ width: 1296, height: 972 }]);
  // The whole screen never is, and a close-up no size fits isn't sent.
  made.length = 0;
  assert.ok(jevPicture(fake(432, 324), frame));
  assert.ok(jevPicture(fake(432, 324), frame, "yes"));
  assert.deepEqual(made, []);
  assert.equal(jevPicture(fake(1000, 100), frame, true), null);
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

test("by sight: only a missing or doubtful control brings out the picture", async () => {
  // Blocked, nonsense and waiting end as they do without sight. Unsure has
  // its own test below: it looks.
  for (const answer of [reply("BLOCKED"), { answers: {} }]) {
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

test("by sight: after a step from the list, with that step in the history", async () => {
  const { client, log } = app({
    sight: true,
    replies: [reply("CLICK", "2"), reply("LOOK"), found(), checked(0.95)],
  });
  await client.ask("turn on dark mode and press play");
  assert.equal(log.acts.length, 2);
  assert.deepEqual(log.acts[1].steps, [{ action: "click", x: 450, y: 225 }]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  // The second decision and the sight question both know what was done.
  assert.deepEqual(log.sent[1].body.state.recent_actions, [
    { action: "click", label: "Dark mode" },
  ]);
  assert.deepEqual(log.sent[2].body.state.recent_actions, [
    { action: "click", label: "Dark mode" },
  ]);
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

test("typing: can come after a step from the list, once", async () => {
  const { client, log } = app({
    sight: true,
    replies: [chooseType("CLICK", "2"), chooseType(), field(), checked(0.95)],
  });
  await client.ask('turn on dark mode and put "hi" in the box');
  assert.equal(log.acts.length, 2);
  assert.deepEqual(log.acts[1].steps, [
    { action: "click", x: 450, y: 225 },
    { action: "type", text: "hi" },
  ]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  // Typing is still on offer after the listed click.
  assert.ok(log.sent[0].body.questions.operation.criteria.TYPE_TEXT);
  assert.ok(log.sent[1].body.questions.operation.criteria.TYPE_TEXT);
  // The sight question is told about the click before it.
  assert.deepEqual(log.sent[2].body.state.recent_actions, [
    { action: "click", label: "Dark mode" },
  ]);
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
    /the next control to click to carry out/,
  );
  assert.match(
    check.questions.happened.instructions,
    /One click was just made as one step/,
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

// A close-up of a spot the first look found. Its own grid starts at its top
// left, so its answer has to be mapped back to the whole screen.
const close = (
  box,
  { noul = 0.95, confidence = 0.9, effect = "none" } = {},
) => ({
  answers: {
    present: { noul },
    where: { box, confidence },
    effect: pick(effects, effect),
  },
});
const inMiddle = { left: 0.5, top: 0.2, right: 0.6, bottom: 0.3 };
const shot = (n) => "data:image/jpeg;base64,frame00" + n;
const cut = (n) => "data:image/jpeg;base64,crop000" + n;

test("close-up: the click lands where the second look found the target", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    // The first look boxed 400 to 500 across and 200 to 250 down.
    replies: [
      found(0.96, "pay"),
      close(inMiddle, { effect: "send" }),
      checked(0.95),
    ],
  });
  await client.ask("press play");
  // 300 by 400 around the middle of that box, (450, 225).
  const area = { x: 300, y: 25, w: 300, h: 400 };
  assert.deepEqual(log.zooms, [{ frame: shot(1), box: area }]);
  // The second look found (550, 250) of the close-up. On the whole screen
  // that is 300 + 0.55 * 300 across and 25 + 0.25 * 400 down. The click goes
  // through the picture that came with the close-up, not the first one.
  assert.deepEqual(log.acts, [
    {
      frame: shot(2),
      steps: [{ action: "click", x: 465, y: 125, effect: "send" }],
    },
  ]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  // Three pictures: the screen, the close-up, and a new one of the screen
  // for the check. Only the close-up is enlarged.
  assert.deepEqual(log.pictures, [shot(1), cut(1), shot(3)]);
  assert.deepEqual(log.enlarged, [cut(1)]);
  const [first, second, check] = log.sent.map((s) => s.body);
  assert.deepEqual(first.questions, second.questions);
  assert.equal(Object.values(second.assets)[0].data_base64, "pic-of-" + cut(1));
  assert.equal(Object.values(check.assets)[0].data_base64, "pic-of-" + shot(3));
  assert.equal(log.sent.length, 3);
});

test("close-up: a harmless click still counts as one nobody can name", async () => {
  // The first look called it costly. Only the close-up's answer counts.
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [found(0.96, "pay"), close(inMiddle), checked(0.95)],
  });
  await client.ask("press play");
  const [step] = log.acts[0].steps;
  assert.deepEqual(step, { action: "click", x: 465, y: 125 });
  assert.equal(cost(step, { item: null }), "unknown");
  assert.equal(needsHand(step, "unknown", null), true);
});

const fieldClose = (act = "TYPE", p) => {
  const reply = close(inMiddle);
  reply.answers.act = pick(acts, act, p);
  return reply;
};

test("close-up: typing goes to the field the second look found", async () => {
  // The first look took it for something to click. The close-up decides.
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [field("CLICK"), fieldClose(), checked(0.95)],
  });
  await client.ask(typed);
  assert.deepEqual(log.acts, [
    {
      frame: shot(2),
      steps: [
        { action: "click", x: 465, y: 125 },
        { action: "type", text: "hello world" },
      ],
    },
  ]);
  assert.doesNotThrow(() => validate(log.acts[0].steps.map((s) => ({ ...s }))));
  assert.deepEqual(log.done, ["Done"]);
  assert.match(log.sent[2].body.questions.happened.instructions, /typed/);
  // And the other way round: only a click goes out.
  const button = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [field("TYPE"), fieldClose("CLICK"), checked(0.95)],
  });
  await button.client.ask('press the "Advanced view" box');
  assert.deepEqual(button.log.acts[0].steps, [
    { action: "click", x: 465, y: 125 },
  ]);
});

test("close-up: when the second look doesn't find it, nothing is clicked", async () => {
  const unsure = (change) => {
    const reply = fieldClose();
    change(reply.answers);
    return reply;
  };
  for (const [second, message] of [
    [close(inMiddle, { noul: 0.3 }), /couldn’t find/],
    [close(inMiddle, { confidence: 0.4 }), /couldn’t find/],
    [close(inMiddle, { confidence: null }), /couldn’t find/],
    [{ answers: {} }, /couldn’t find/],
    [{}, /couldn’t find/],
    [unsure((a) => delete a.effect), /couldn’t find/],
    // Nearly all of the close-up isn't one control.
    [
      close({ left: 0.02, top: 0.02, right: 0.98, bottom: 0.3 }),
      /couldn’t find/,
    ],
    [fieldClose("TYPE", 0.55), /whether to type/],
    [unsure((a) => delete a.act), /whether to type/],
  ]) {
    const { client, log } = app({
      screens: empty,
      sight: true,
      zoom: true,
      // The first look was sure of everything.
      replies: [field(), second, checked(0.95)],
    });
    await client.ask(typed);
    assert.deepEqual(log.acts, []);
    assert.deepEqual(log.done, []);
    assert.equal(log.errors.length, 1);
    assert.match(log.errors[0], message);
    assert.match(log.errors[0], /Nothing was done/);
    // No third picture and no third request.
    assert.equal(log.sent.length, 2);
    assert.deepEqual(log.pictures, [shot(1), cut(1)]);
  }
});

test("close-up: one that can't be used ends the request once, with no input", async () => {
  for (const [options, message, sent] of [
    [{ zoom: "blank" }, /Missing screen image/, 1],
    [{ zoom: "stale" }, /target changed/, 1],
    [{ zoom: true, sight: "no close-up" }, /couldn’t prepare a picture/, 1],
  ]) {
    const { client, log } = app({
      screens: empty,
      sight: true,
      ...options,
      replies: [found(), close(inMiddle), checked(0.95)],
    });
    await client.ask("press play");
    assert.deepEqual(log.acts, []);
    assert.deepEqual(log.done, []);
    assert.equal(log.errors.length, 1);
    assert.match(log.errors[0], message);
    assert.equal(log.sent.length, sent);
    assert.equal(log.zooms.length, 1);
  }
});

test("close-up: the first look only chooses the area", async () => {
  // What it says about the effect and about typing isn't needed.
  const bare = found();
  delete bare.answers.effect;
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [bare, fieldClose(), checked(0.95)],
  });
  await client.ask(typed);
  assert.equal(log.acts[0].steps.length, 2);
  // But it has to say the target is there, and box it with confidence.
  // Otherwise there is no close-up, no second picture and no click.
  const blind = found();
  blind.answers.where.confidence = null;
  const weak = found();
  weak.answers.where.confidence = 0.4;
  for (const first of [found(0.3), blind, weak, { answers: {} }]) {
    const none = app({
      screens: empty,
      sight: true,
      zoom: true,
      replies: [first, close(inMiddle), checked(0.95)],
    });
    await none.client.ask("press play");
    assert.equal(none.log.zooms, undefined);
    assert.deepEqual(none.log.pictures, [shot(1)]);
    assert.equal(none.log.sent.length, 1);
    assert.deepEqual(none.log.acts, []);
    assert.equal(none.log.errors.length, 1);
    assert.match(none.log.errors[0], /Nothing was done/);
  }
});

test("close-up: a box too big for one is decided by the first look, as before", async () => {
  // A text field 840 of 1000 wide. No close-up is that wide.
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [wide(), checked(0.95)],
  });
  await client.ask(typed);
  assert.equal(log.zooms, undefined);
  assert.deepEqual(log.acts, [
    {
      frame: shot(1),
      steps: [
        { action: "click", x: 500, y: 425 },
        { action: "type", text: "hello world" },
      ],
    },
  ]);
  assert.deepEqual(log.pictures, [shot(1), shot(2)]);
  // A wide thing to click is still turned away.
  const clicking = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [wide("CLICK")],
  });
  await clicking.client.ask('press the "File" menu');
  assert.equal(clicking.log.zooms, undefined);
  assert.deepEqual(clicking.log.acts, []);
});

test("close-up: none, and no picture, for names only or a listed control", async () => {
  const names = app({ zoom: true, replies: [reply("LOOK")] });
  await names.client.ask("press play");
  assert.equal(names.log.zooms, undefined);
  assert.equal(names.log.pictures, undefined);
  assert.equal(names.log.sent.length, 1);
  assert.equal(names.log.sent[0].body.assets, undefined);
  assert.match(names.log.errors[0], /isn’t in the list/);
  const none = app({ zoom: true, screens: empty });
  await none.client.ask("press play");
  assert.deepEqual(none.log.sent, []);
  assert.equal(none.log.zooms, undefined);
  const listed = app({
    sight: true,
    zoom: true,
    replies: [reply("CLICK", "2"), reply("DONE")],
  });
  await listed.client.ask("turn on dark mode");
  assert.equal(listed.log.zooms, undefined);
  assert.equal(listed.log.pictures, undefined);
  assert.ok(listed.log.sent.every((s) => !s.body.assets));
  assert.deepEqual(listed.log.acts, [
    {
      frame: shot(1),
      steps: [{ action: "click", x: 350, y: 120, effect: "none" }],
    },
  ]);
  assert.deepEqual(listed.log.done, ["Done"]);
});

test("close-up: a stop at any pause ends the turn silently", async () => {
  for (const [request, script, count] of [
    // A picture, its list, its copy and a request. The close-up, its copy
    // and a request. The click. Then a picture, its list, its copy and a
    // request for the check.
    ["press play", () => [found(), close(inMiddle), checked(0.95)], 12],
    // Typing also reads the controls of the close-up's picture.
    [typed, () => [field(), fieldClose(), checked(0.95)], 13],
  ]) {
    const whole = app({
      screens: empty,
      sight: true,
      zoom: true,
      replies: script(),
    });
    await whole.client.ask(request);
    assert.deepEqual(whole.log.done, ["Done"]);
    assert.equal(whole.log.pauses, count);
    for (const stop of ["interrupt", "close"])
      for (let n = 1; n <= count; n++) {
        let seen;
        const { client, log } = app({
          screens: empty,
          sight: true,
          zoom: true,
          replies: script(),
          at: (pauses, c) => {
            if (pauses !== n) return;
            seen = [
              log.acts.length,
              log.sent.length,
              log.pictures?.length,
              log.zooms?.length,
              log.frames.length,
            ];
            c[stop]();
          },
        });
        await client.ask(request);
        const where = stop + " at pause " + n;
        // No further input, request, picture or close-up.
        assert.deepEqual(
          [
            log.acts.length,
            log.sent.length,
            log.pictures?.length,
            log.zooms?.length,
            log.frames.length,
          ],
          seen,
          where,
        );
        assert.equal(log.pauses, n, where);
        assert.deepEqual(log.done, [], where);
        assert.deepEqual(log.errors, [], where);
      }
  }
});

test("close-up: nothing is typed onto a listed control at the final spot", async () => {
  // Save is listed at 100 to 200 across and 100 to 140 down. The first look
  // boxed a spot beside it, and the close-up's answer lands on the button:
  // 25 + 0.5 * 300 = 175 across and 0 + 0.3 * 400 = 120 down.
  const beside = field();
  beside.answers.where.box = { left: 0.15, top: 0.15, right: 0.2, bottom: 0.2 };
  const onSave = fieldClose();
  onSave.answers.where.box = {
    left: 0.45,
    top: 0.25,
    right: 0.55,
    bottom: 0.35,
  };
  const { client, log } = app({
    sight: true,
    zoom: true,
    replies: [chooseType(), beside, onSave],
  });
  await client.ask(typed);
  assert.deepEqual(log.zooms[0].box, { x: 25, y: 0, w: 300, h: 400 });
  assert.deepEqual(log.acts, []);
  assert.match(log.errors[0], /isn’t a text field/);
  // A control that is listed only for the close-up's picture counts too.
  const appeared = app({
    screens: [window(), window(control("a", "Save"))],
    sight: true,
    zoom: true,
    replies: [beside, onSave],
  });
  await appeared.client.ask(typed);
  assert.deepEqual(appeared.log.acts, []);
  assert.match(appeared.log.errors[0], /isn’t a text field/);
  // A plain click there is fine: it is one the app can name.
  const click = app({
    screens: [window(), window(control("a", "Save"))],
    sight: true,
    zoom: true,
    replies: [beside, onSave, checked(0.95)],
  });
  await click.client.ask("press save");
  assert.deepEqual(click.log.acts[0].steps, [
    { action: "click", x: 175, y: 120 },
  ]);
});

test("close-up: a refused click ends the request without another picture", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [found(), close(inMiddle), checked(0.95)],
    run: () => {
      throw Error("Paused · You took control");
    },
  });
  await client.ask("press play");
  assert.deepEqual(log.errors, ["Paused · You took control"]);
  assert.deepEqual(log.done, []);
  assert.equal(log.acts.length, 1);
  assert.equal(log.sent.length, 2);
  assert.deepEqual(log.pictures, [shot(1), cut(1)]);
});

test("close-up: a step the check says didn't work stops after one click", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [
      found(),
      close(inMiddle),
      failedCheck(),
      found(),
      close(inMiddle),
    ],
  });
  await client.ask("press play");
  assert.equal(log.acts.length, 1);
  assert.equal(log.zooms.length, 1);
  assert.deepEqual(log.done, []);
  assert.match(log.errors[0], /can’t see that the request is finished/);
  assert.equal(log.sent.length, 3);
  assert.deepEqual(log.enlarged, [cut(1)]);
  assert.deepEqual(Object.keys(log.sent[2].body.questions), [
    "happened",
    "finished",
  ]);
});

test("close-up: after one step worked, it looks again and can click again", async () => {
  const second = found();
  second.answers.where.box = {
    left: 0.6,
    top: 0.5,
    right: 0.7,
    bottom: 0.55,
  };
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [
      found(),
      close(inMiddle),
      checked(0.2),
      second,
      close(inMiddle),
      checked(0.95),
    ],
  });
  await client.ask("press seven and then plus");
  assert.equal(log.acts.length, 2);
  assert.equal(log.zooms.length, 2);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  assert.equal(log.sent.length, 6);
  // The first check knows what was just done.
  assert.deepEqual(log.sent[2].body.state.recent_actions, [
    { action: "click", label: "the spot found by sight" },
  ]);
  assert.match(
    log.sent[2].body.questions.finished.instructions,
    /press seven and then plus/,
  );
  // The second look sees the first click in its history.
  assert.deepEqual(log.sent[3].body.state.recent_actions, [
    { action: "click", label: "the spot found by sight" },
  ]);
  assert.equal(log.sent[4].body.state.recent_actions.length, 1);
});

test("close-up: the point is mapped through the area the app really cut", async () => {
  // Asked for 300 to 600 across, the app cut 300.5 to 599.5.
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: { region: { x: 300.5, y: 25, w: 299, h: 400 } },
    replies: [found(), close(inMiddle), checked(0.95)],
  });
  await client.ask("press play");
  // 300.5 + 0.55 * 299 across.
  assert.deepEqual(log.acts[0].steps, [{ action: "click", x: 464.95, y: 125 }]);
  // An area that isn't the one asked for is refused by the app's own check.
  const other = app({
    screens: empty,
    sight: true,
    zoom: { region: { x: 100, y: 25, w: 300, h: 400 } },
    replies: [found(), close(inMiddle), checked(0.95)],
  });
  await other.client.ask("press play");
  assert.deepEqual(other.log.acts, []);
  assert.deepEqual(other.log.errors, ["Invalid region"]);
  assert.equal(other.log.sent.length, 1);
});

test("close-up: a control that fills most of its close-up is still one control", async () => {
  // Two thirds of the close-up across, which is a fifth of the screen.
  const { client, log } = app({
    screens: empty,
    sight: true,
    zoom: true,
    replies: [
      found(),
      close({ left: 0.2, top: 0.2, right: 0.87, bottom: 0.3 }),
      checked(0.95),
    ],
  });
  await client.ask("press play");
  // 300 + 0.535 * 300 across.
  assert.deepEqual(log.acts[0].steps, [{ action: "click", x: 460.5, y: 125 }]);
});

// A reply when the app list is offered. The offered operation names include
// SWITCH_APP; app_target names one of the offered app identifiers.
const appOps = [...ops, "SWITCH_APP"];
const switchReply = (apps, target, p = 0.95) => ({
  answers: {
    operation: pick(appOps, "SWITCH_APP", p),
    app_target: pick(
      apps.map((app) => app.id),
      target,
      p,
    ),
  },
});

test("apps: Jev switches to Calculator as one step, then presses seven by sight", async () => {
  const options = [
    { id: "open:Calculator", name: "Calculator" },
    { id: "known:notes", name: "Notes" },
  ];
  const statuses = [];
  const events = [];
  const { client, log } = app({
    screens: [settings, empty],
    sight: true,
    status: (text) => {
      statuses.push(text);
      events.push(text);
    },
    apps: (log) =>
      log.switches?.length
        ? {
            current: "Calculator",
            options: [{ id: "known:notes", name: "Notes" }],
          }
        : { current: "Notes", options },
    switchApp: (id) => {
      assert.equal(id, "open:Calculator");
      events.push("SWITCH:" + id);
    },
    replies: [
      switchReply(options, "open:Calculator"),
      {
        answers: {
          operation: pick(
            [
              "SCROLL_DOWN",
              "SCROLL_UP",
              "WAIT",
              "LOOK",
              "SWITCH_APP",
              "DONE",
              "BLOCKED",
            ],
            "LOOK",
          ),
        },
      },
      found(),
      checked(0.95),
    ],
  });
  await client.ask("open Calculator and press seven");
  assert.deepEqual(log.switches, ["open:Calculator"]);
  // The switch is announced before it happens.
  assert.ok(statuses.includes("Jev chose: switch to Calculator"));
  assert.ok(
    events.indexOf("Jev chose: switch to Calculator") <
      events.indexOf("SWITCH:open:Calculator"),
  );
  assert.deepEqual(log.acts, [
    { frame: "frame-2", steps: [{ action: "click", x: 450, y: 225 }] },
  ]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  const first = log.sent[0].body;
  assert.ok(first.questions.operation.criteria.SWITCH_APP);
  assert.deepEqual(Object.values(first.questions.app_target.criteria), [
    "Calculator",
    "Notes",
  ]);
  assert.equal(first.state.current_app, "Notes");
  assert.deepEqual(first.state.apps, [
    { name: "Calculator", open: true },
    { name: "Notes", open: false },
  ]);
  // After the switch the new window is read. Its empty control list can still
  // choose LOOK, and the switch is in the history of the next questions.
  const second = log.sent[1].body;
  assert.equal(second.state.current_app, "Calculator");
  assert.deepEqual(second.state.recent_actions, [
    { action: "switch", label: "Calculator" },
  ]);
  assert.equal(second.questions.operation.criteria.CLICK, undefined);
  assert.deepEqual(log.sent[2].body.state.recent_actions, [
    { action: "switch", label: "Calculator" },
  ]);
  assert.deepEqual(log.sent[3].body.state.recent_actions, [
    { action: "switch", label: "Calculator" },
    { action: "click", label: "the spot found by sight", app: "Calculator" },
  ]);
});

test("apps: a switch that fails ends the request without input", async () => {
  const options = [
    { id: "known:excel", name: "Excel" },
    { id: "known:word", name: "Word" },
  ];
  const { client, log } = app({
    apps: { current: "Notes", options },
    switchApp: () => {
      throw Error("Could not open Excel.");
    },
    replies: [switchReply(options, "known:excel")],
  });
  await client.ask("open Excel");
  assert.deepEqual(log.switches, ["known:excel"]);
  assert.deepEqual(log.acts, []);
  assert.deepEqual(log.done, []);
  assert.deepEqual(log.errors, ["Could not open Excel."]);
});

test("by sight: after one step worked, Jev looks again with that step in history", async () => {
  const second = found();
  second.answers.where.box = {
    left: 0.6,
    top: 0.5,
    right: 0.7,
    bottom: 0.55,
  };
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [found(), checked(0.2), second, checked(0.95)],
  });
  await client.ask("press seven and then plus");
  assert.deepEqual(
    log.acts.map((entry) => entry.steps),
    [
      [{ action: "click", x: 450, y: 225 }],
      [{ action: "click", x: 650, y: 525 }],
    ],
  );
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  assert.equal(log.sent.length, 4);
  // The check after the first click, the next sight question and the last
  // check all carry the actions already done.
  assert.deepEqual(log.sent[1].body.state.recent_actions, [
    { action: "click", label: "the spot found by sight" },
  ]);
  assert.equal(log.sent[2].body.state.request, "press seven and then plus");
  assert.deepEqual(log.sent[2].body.state.recent_actions, [
    { action: "click", label: "the spot found by sight" },
  ]);
  assert.deepEqual(log.sent[3].body.state.recent_actions, [
    { action: "click", label: "the spot found by sight" },
    { action: "click", label: "the spot found by sight" },
  ]);
});

test("by sight: the same spot is not clicked a third time in a row", async () => {
  const { client, log } = app({
    screens: empty,
    sight: true,
    replies: [
      found(),
      checked(0.2),
      found(),
      checked(0.2),
      found(),
      checked(0.95),
    ],
  });
  await client.ask("press seven over and over");
  assert.equal(log.acts.length, 2);
  assert.deepEqual(log.done, []);
  assert.match(log.errors[0], /same spot three times in a row/);
  assert.equal(log.sent.length, 5);
});

test("typing: the one quoted text is offered only once across sight steps", async () => {
  const { client, log } = app({
    screens: [empty, settings],
    sight: true,
    replies: [field(), checked(0.2), reply("DONE")],
  });
  await client.ask(typed);
  assert.equal(log.acts.length, 1);
  assert.deepEqual(log.acts[0].steps, [
    { action: "click", x: 450, y: 225 },
    { action: "type", text: "hello world" },
  ]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  // After the text went out, the next decision no longer offers typing.
  assert.equal(
    log.sent[2].body.questions.operation.criteria.TYPE_TEXT,
    undefined,
  );
  assert.deepEqual(log.sent[2].body.state.recent_actions, [
    { action: "click", label: "the spot found by sight" },
    { action: "type", label: "the quoted text" },
  ]);
});

test("planner: a short request is left to Jev and never planned", async () => {
  const { client, log } = app({
    plan: () => assert.fail("planned a short request"),
    replies: [reply("DONE")],
  });
  await client.ask("save");
  assert.deepEqual(log.plans, undefined);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
});

test("planner: a longer request is split first, then Jev does each step", async () => {
  const longRequest =
    "Open Calculator, clear it with the C button, then press one, two, three, plus, four, five, six, and equals.";
  const options = [
    { id: "open:Calculator", name: "Calculator" },
    { id: "known:notes", name: "Notes" },
  ];
  const noClick = appOps.filter((op) => op !== "CLICK");
  const statuses = [];
  const { client, log } = app({
    screens: [settings, empty],
    sight: true,
    status: (text) => statuses.push(text),
    apps: (log) => ({
      current: log.switches?.length ? "Calculator" : "Notes",
      options,
    }),
    switchApp: (id) => assert.equal(id, "open:Calculator"),
    plan: (text) => {
      assert.equal(text, longRequest);
      return { steps: ["Open Calculator", "Press seven", "Press eight"] };
    },
    replies: [
      switchReply(options, "open:Calculator"),
      { answers: { operation: pick(noClick, "DONE") } },
      { answers: { operation: pick(noClick, "LOOK") } },
      found(),
      checked(0.95),
      { answers: { operation: pick(noClick, "LOOK") } },
      found(),
      checked(0.95),
    ],
  });
  await client.ask(longRequest);
  assert.equal(log.plans.length, 1);
  assert.equal(log.plans[0].text, longRequest);
  assert.ok(log.plans[0].signal instanceof AbortSignal);
  assert.deepEqual(log.switches, ["open:Calculator"]);
  assert.equal(log.acts.length, 2);
  // The whole request reports Done once, after every planned step.
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  assert.ok(statuses.includes("Planning the request…"));
  assert.ok(statuses.includes("Plan 1 of 3: Open Calculator"));
  assert.ok(statuses.includes("Plan 2 of 3: Press seven"));
  assert.ok(statuses.includes("Plan 3 of 3: Press eight"));
  // Each planned step is a fresh Jev turn. The first one switches apps; the
  // next two each find one control by sight and check the result.
  assert.deepEqual(log.frames, [
    "frame-1",
    "frame-2",
    "frame-3",
    "frame-4",
    "frame-5",
    "frame-6",
  ]);
  const goals = log.sent
    .filter((entry) => entry.body.questions?.operation)
    .map((entry) => entry.body.questions.operation.instructions.goal);
  assert.deepEqual(goals, [
    "Open Calculator",
    "Open Calculator",
    "Press seven",
    "Press eight",
  ]);
  // Completed planned steps stay in the history the checks and later
  // decisions see, so Jev knows what was already done.
  const checks = log.sent.filter((entry) => entry.body.questions?.happened);
  assert.deepEqual(checks[0].body.state.recent_actions, [
    { action: "switch", label: "Calculator" },
    { action: "completed", label: "Open Calculator" },
    { action: "click", label: "the spot found by sight", app: "Calculator" },
  ]);
  const lastDecision = log.sent.filter(
    (entry) =>
      entry.body.questions?.operation?.instructions?.goal === "Press eight",
  );
  assert.deepEqual(lastDecision[0].body.state.recent_actions, [
    { action: "switch", label: "Calculator" },
    { action: "completed", label: "Open Calculator" },
    { action: "click", label: "the spot found by sight", app: "Calculator" },
    { action: "completed", label: "Press seven" },
  ]);
});

test("planner: an impossible request stops before any screen read or input", async () => {
  const longRequest =
    "Copy the total from the spreadsheet into the email and then send it to my manager.";
  const { client, log } = app({
    plan: () => {
      throw Error(
        "The planner can’t do this: it needs a value read from the screen.",
      );
    },
    replies: [],
  });
  await client.ask(longRequest);
  assert.equal(log.plans.length, 1);
  assert.deepEqual(log.frames, []);
  assert.deepEqual(log.sent, []);
  assert.deepEqual(log.acts, []);
  assert.deepEqual(log.done, []);
  assert.match(log.errors[0], /needs a value read from the screen/);
});

test("planner: an empty plan ends the request without input", async () => {
  const longRequest =
    "Open Calculator, clear it with the C button, then press one, two, three, plus, four, five, six, and equals.";
  const { client, log } = app({
    plan: { steps: [] },
    replies: [],
  });
  await client.ask(longRequest);
  assert.deepEqual(log.frames, []);
  assert.deepEqual(log.acts, []);
  assert.deepEqual(log.done, []);
  assert.match(log.errors[0], /didn’t split this request/);
});

test("planner: stopping while the planner is working sends no input", async () => {
  const longRequest =
    "Open Calculator, clear it with the C button, then press one, two, three, plus, four, five, six, and equals.";
  let release;
  const waiting = new Promise((resolve) => (release = resolve));
  const { client, log } = app({
    plan: () => waiting,
    at: (count, c) => {
      if (count === 1) c.interrupt();
    },
    replies: [],
  });
  const pending = client.ask(longRequest);
  await new Promise((resolve) => setImmediate(resolve));
  release({ steps: ["Press seven"] });
  await pending;
  assert.equal(log.plans.length, 1);
  assert.deepEqual(log.frames, []);
  assert.deepEqual(log.sent, []);
  assert.deepEqual(log.acts, []);
  assert.deepEqual(log.done, []);
  assert.deepEqual(log.errors, []);
});

// With “Plan from a picture” on: a vision model plans, Jev does the steps.
const example = "search for 10 lofi beats in youtube";
const chrome = [{ id: "known:chrome", name: "Chrome" }];
const offered = { current: "Notes", options: chrome };
const appReply = (op, target = "1") => ({
  answers: {
    operation: pick(appOps, op),
    click_target: pick(["1", "2"], target),
    effect_1: pick(effects, "none"),
    effect_2: pick(effects, "none"),
  },
});

test("hybrid: unquoted text is planned from one picture, then Jev does each step and the text is typed", async () => {
  const statuses = [];
  const { client, log } = app({
    apps: offered,
    switchApp: () => {},
    status: (text) => statuses.push(text),
    plan: () => assert.fail("the local planner ran"),
    planner: {
      steps: [
        "Open Chrome",
        "Click the Dark mode button",
        'Type "10 lofi beats"',
        "Press Enter",
      ],
    },
    replies: [
      {
        answers: {
          ...appReply("SWITCH_APP").answers,
          ...switchReply(chrome, "known:chrome", 1).answers,
        },
      },
      appReply("DONE"),
      appReply("CLICK", "2"),
      appReply("DONE"),
    ],
  });
  await client.ask(example);
  // One plan, from the first picture, before Jev was asked anything.
  assert.equal(log.planned.length, 1);
  assert.equal(log.planned[0].text, example);
  assert.equal(log.planned[0].frame, "frame-1");
  assert.equal(log.planned[0].asked, 0);
  assert.ok(log.planned[0].signal instanceof AbortSignal);
  assert.deepEqual(log.switches, ["known:chrome"]);
  // The click is Jev's. The typing and Enter are Opensky's own steps, each
  // through the binding of a new picture, with no effect claimed for them.
  assert.deepEqual(
    log.acts.map((act) => act.steps),
    [
      [{ action: "click", x: 350, y: 120, effect: "none" }],
      [{ action: "type", text: "10 lofi beats" }],
      [{ action: "press", text: "enter" }],
    ],
  );
  for (const { steps } of log.acts)
    assert.doesNotThrow(() => validate(steps.map((s) => ({ ...s }))));
  assert.equal(new Set(log.acts.map((act) => act.frame)).size, 3);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  // Jev was asked about the first two steps only, one step at a time.
  const goals = log.sent.map(
    (entry) => entry.body.questions.operation.instructions.goal,
  );
  assert.deepEqual(goals, [
    "Open Chrome",
    "Open Chrome",
    "Click the Dark mode button",
    "Click the Dark mode button",
  ]);
  assert.ok(statuses.includes("Asking OpenRouter…"));
  assert.ok(statuses.includes("Plan 3 of 4: Type “10 lofi beats”"));
  assert.ok(statuses.includes("Plan 4 of 4: Press Enter"));
});

test("hybrid: a long request goes to the picture planner, not the local one", async () => {
  const long =
    "Open Calculator, clear it with the C button, then press one, two, three, plus, four, five, six, and equals.";
  const { client, log } = app({
    plan: () => assert.fail("the local planner ran"),
    planner: { steps: ["Click the Save button"] },
    replies: [reply("CLICK", "1"), reply("DONE")],
  });
  await client.ask(long);
  assert.equal(log.planned.length, 1);
  assert.deepEqual(log.done, ["Done"]);
});

test("hybrid: the fast path never asks the planner", async () => {
  const { client, log } = app({
    planner: () => assert.fail("planned a request Jev could do"),
    replies: [reply("CLICK", "2"), reply("DONE")],
  });
  await client.ask("turn on dark mode");
  assert.equal(log.planned, undefined);
  assert.equal(log.acts.length, 1);
  assert.deepEqual(log.done, ["Done"]);
  // The one thing in quotes is Jev's to type, so that isn't planned either.
  const quoted = app({
    sight: true,
    planner: () => assert.fail("planned a request Jev could do"),
    replies: [chooseType(), field(), checked(0.95)],
  });
  await quoted.client.ask(typed);
  assert.equal(quoted.log.planned, undefined);
  assert.deepEqual(quoted.log.done, ["Done"]);
});

test("hybrid: when Jev misses, the planner is tried once and its plan is run", async () => {
  const unsure = {
    answers: {
      operation: pick(ops, "CLICK", 0.3),
      click_target: pick(["1", "2"], "1"),
      effect_1: pick(effects, "none"),
      effect_2: pick(effects, "none"),
    },
  };
  for (const miss of [reply("LOOK"), unsure]) {
    const { client, log } = app({
      planner: { steps: ["Click the Dark mode button"] },
      replies: [miss, reply("CLICK", "2"), reply("DONE")],
    });
    await client.ask("make it easier on my eyes");
    assert.equal(log.planned.length, 1);
    assert.equal(log.planned[0].text, "make it easier on my eyes");
    // Jev was asked first, and nothing was clicked before the plan.
    assert.equal(log.planned[0].asked, 1);
    assert.equal(log.acts.length, 1);
    assert.deepEqual(log.done, ["Done"]);
    assert.deepEqual(log.errors, []);
  }
  // A window with no readable controls is a miss too.
  const blank = app({
    screens: [window(), settings],
    planner: { steps: ["Click the Save button"] },
    replies: [reply("CLICK", "1"), reply("DONE")],
  });
  await blank.client.ask("save it");
  assert.equal(blank.log.planned.length, 1);
  assert.deepEqual(blank.log.done, ["Done"]);
});

test("hybrid: a miss inside the plan stops there, and the planner isn’t asked twice", async () => {
  const { client, log } = app({
    planner: { steps: ["Click the Save button", "Click the Play button"] },
    replies: [reply("LOOK"), reply("CLICK", "1"), reply("DONE"), reply("LOOK")],
  });
  await client.ask("play the next song");
  assert.equal(log.planned.length, 1);
  assert.equal(log.acts.length, 1);
  assert.deepEqual(log.done, []);
  assert.equal(log.errors.length, 1);
  const stop = planStopped(log.errors[0]);
  assert.deepEqual(
    { index: stop.index, total: stop.total, step: stop.step },
    { index: 2, total: 2, step: "Click the Play button" },
  );
  assert.match(stop.reason, /isn’t in the list Opensky can read/);
  assert.match(log.errors[0], /Nothing more was done\.$/);
});

test("hybrid: after Jev has clicked, a miss ends the request without a plan", async () => {
  const { client, log } = app({
    planner: () => assert.fail("planned over a half-done request"),
    replies: [reply("CLICK", "2"), reply("LOOK")],
  });
  await client.ask("turn on dark mode and play");
  assert.equal(log.planned, undefined);
  assert.equal(log.acts.length, 1);
  assert.match(log.errors[0], /isn’t in the list/);
  assert.equal(planStopped(log.errors[0]), null);
});

test("hybrid: a plan stops at the first step that fails, and says which", async () => {
  const { client, log } = app({
    planner: {
      steps: [
        "Click the Save button",
        "Click the Play button",
        'Type "10 lofi beats"',
        "Press Enter",
      ],
    },
    replies: [reply("CLICK", "1"), reply("DONE"), reply("LOOK")],
  });
  await client.ask(example);
  assert.equal(log.acts.length, 1);
  assert.deepEqual(log.done, []);
  assert.equal(log.errors.length, 1);
  const stop = planStopped(log.errors[0]);
  assert.equal(stop.index, 2);
  assert.equal(stop.total, 4);
  assert.equal(stop.step, "Click the Play button");
  // Nothing was typed or pressed after the step that failed.
  assert.ok(!JSON.stringify(log.acts).includes("lofi"));
  assert.ok(!JSON.stringify(log.acts).includes("enter"));
});

test("hybrid: taking over during a planned step pauses as it always does", async () => {
  const { client, log } = app({
    planner: { steps: ["Click the Save button", 'Type "10 lofi beats"'] },
    replies: [reply("CLICK", "1"), reply("DONE")],
    run: (steps) => {
      if (steps[0].action === "type") throw Error("Paused · You took control");
    },
  });
  await client.ask(example);
  assert.deepEqual(log.errors, ["Paused · You took control"]);
  assert.deepEqual(log.done, []);
});

test("hybrid: a plan that is refused, empty or stopped sends no input", async () => {
  const refused = app({
    planner: () => {
      throw Error(
        "The planner suggested a step Jev can’t carry out. Nothing was done.",
      );
    },
  });
  await refused.client.ask(example);
  assert.deepEqual(refused.log.sent, []);
  assert.deepEqual(refused.log.acts, []);
  assert.match(refused.log.errors[0], /can’t carry out/);
  assert.equal(planStopped(refused.log.errors[0]), null);
  const none = app({ planner: { steps: [] } });
  await none.client.ask(example);
  assert.deepEqual(none.log.acts, []);
  assert.match(none.log.errors[0], /Nothing was done/);
  let release;
  const waiting = new Promise((resolve) => (release = resolve));
  const stopped = app({
    planner: () => waiting,
    at: (count, c) => {
      // The picture is the first wait, the planner the second.
      if (count === 2) c.interrupt();
    },
  });
  const pending = stopped.client.ask(example);
  await new Promise((resolve) => setImmediate(resolve));
  release({ steps: ["Click the Save button"] });
  await pending;
  assert.equal(stopped.log.planned.length, 1);
  assert.deepEqual(stopped.log.sent, []);
  assert.deepEqual(stopped.log.acts, []);
  assert.deepEqual(stopped.log.errors, []);
  assert.deepEqual(stopped.log.done, []);
});

test("hybrid: without the switch there is no planner, and everything is as before", async () => {
  // Unquoted text stays with Jev, which can’t write it.
  const { client, log } = app({ replies: [reply("LOOK")] });
  await client.ask(example);
  assert.equal(log.planned, undefined);
  assert.deepEqual(log.acts, []);
  assert.match(log.errors[0], /isn’t in the list/);
  assert.equal(planStopped(log.errors[0]), null);
});

test("by sight: when Jev is unsure from the names, it looks instead of giving up", async () => {
  const doubt = () => {
    const answer = reply("CLICK", "1");
    answer.answers.operation = { ...answer.answers.operation, confidence: 0.3 };
    return answer;
  };
  // Allowed to look: one picture, one click where Jev found it.
  const looks = app({ sight: true, replies: [doubt(), found(), checked(0.9)] });
  await looks.client.ask("click the search box");
  assert.deepEqual(looks.log.errors, []);
  assert.equal(looks.log.acts.length, 1);
  assert.equal(looks.log.acts[0].steps[0].action, "click");
  assert.deepEqual(looks.log.pictures, ["frame-1", "frame-2"]);
  // Not allowed to look: it stops as before, and no picture is made.
  const blind = app({ replies: [doubt()] });
  await blind.client.ask("click the search box");
  assert.match(blind.log.errors[0], /wasn’t sure/);
  assert.equal(blind.log.pictures, undefined);
  assert.deepEqual(blind.log.acts, []);
});
