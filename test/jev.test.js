const test = require("node:test");
const assert = require("node:assert/strict");
const jev = require("../app/jev");
const { controlMap } = require("../app/controls/map");
const { validateModel } = require("../app/commands");
const { effects } = require("../app/controls/cost");

const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const control = (id, role, name, x, y) => ({
  id,
  role,
  name,
  x,
  y,
  width: 100,
  height: 40,
});
const items = controlMap(
  {
    window: "w1",
    controls: [
      control("a", "button", "Save", 100, 100),
      control("b", "button", "Delete draft", 300, 100),
      control("c", "checkbox", "Remember me", 100, 300),
    ],
  },
  bounds,
);

// A well-formed choice that puts `p` on `pick` and shares the rest.
function pick(ids, chosen, p = 0.9, confidence = p) {
  const rest = (1 - p) / (ids.length - 1 || 1);
  return {
    type: "choice",
    choice: chosen,
    confidence,
    probabilities: Object.fromEntries(
      ids.map((id) => [id, id === chosen ? p : rest]),
    ),
  };
}
const ops = [
  "CLICK",
  "SCROLL_DOWN",
  "SCROLL_UP",
  "WAIT",
  "LOOK",
  "DONE",
  "BLOCKED",
];
const rows = ["1", "2", "3"];
// Read a reply against the request built from the same list.
const read = (reply, list, options) =>
  jev.readDecision(
    jev.decisionRequest({ goal: "g", items: list }),
    reply,
    list,
    options,
  );
const answers = (op, target = "1", effect = "none") => ({
  operation: pick(ops, op),
  click_target: pick(rows, target),
  ...Object.fromEntries(
    rows.map((row) => [`effect_${row}`, pick(effects, effect)]),
  ),
});

test("the request offers only the listed controls and no positions", () => {
  const body = jev.decisionRequest({
    goal: "save it",
    items,
    history: [{ action: "click", label: "Open", changed: true, x: 5 }],
  });
  assert.equal(body.model, jev.model);
  assert.deepEqual(Object.keys(body.questions.click_target.criteria), rows);
  assert.deepEqual(Object.keys(body.questions.effect_2.criteria), effects);
  assert.match(
    body.questions.effect_2.instructions,
    /"Delete draft" \(button\)/,
  );
  assert.equal(body.questions.effect, undefined);
  assert.deepEqual(body.state.controls[1], {
    index: "2",
    role: "button",
    label: "Delete draft",
  });
  assert.deepEqual(body.state.recent_actions, [
    { action: "click", label: "Open", changed: true },
  ]);
  const sent = JSON.stringify(body);
  assert.ok(!sent.includes('"x"') && !sent.includes("w1"));
  assert.equal(body.assets, undefined);
});

test("with no controls, a click isn't offered", () => {
  const body = jev.decisionRequest({ goal: "save it", items: [] });
  assert.equal(body.questions.operation.criteria.CLICK, undefined);
  assert.equal(body.questions.click_target, undefined);
  const noClick = ops.filter((op) => op !== "CLICK");
  assert.deepEqual(read({ operation: pick(noClick, "LOOK") }, []), {
    kind: "look",
    confidence: 0.9,
  });
  // A reply that still claims CLICK doesn't match what was offered.
  assert.equal(read({ operation: pick(ops, "CLICK") }, []).kind, "escalate");
});

test("a click takes its position from the control, in Opensky's own shape", () => {
  const out = read(answers("CLICK", "2", "delete"), items);
  assert.equal(out.kind, "step");
  assert.deepEqual(out.step, {
    action: "click",
    x: items[1].x,
    y: items[1].y,
    effect: "delete",
  });
  assert.equal(out.item, items[1]);
  assert.doesNotThrow(() => validateModel([{ ...out.step }]));
});

test("scroll, wait, done and blocked", () => {
  assert.deepEqual(read(answers("SCROLL_DOWN"), items).step, {
    action: "scroll",
    dy: 600,
    effect: "none",
  });
  assert.equal(read(answers("SCROLL_UP"), items).step.dy, -600);
  assert.equal(read(answers("WAIT"), items).kind, "wait");
  assert.equal(read(answers("DONE"), items).kind, "done");
  assert.deepEqual(read(answers("BLOCKED"), items), {
    kind: "escalate",
    reason: "blocked",
  });
});

test("an unsure answer escalates instead of clicking", () => {
  const unsure = answers("CLICK");
  unsure.click_target = pick(rows, "1", 0.4);
  assert.deepEqual(read(unsure, items), {
    kind: "escalate",
    reason: "unsure",
  });
  const vague = answers("CLICK");
  vague.operation = pick(ops, "CLICK", 0.3);
  assert.equal(read(vague, items).reason, "unsure");
});

test("a malformed reply never becomes a step", () => {
  const bad = (change) => {
    const a = answers("CLICK");
    change(a);
    return read(a, items);
  };
  const invalid = { kind: "escalate", reason: "invalid" };
  // A row that was never offered.
  assert.deepEqual(
    bad((a) => (a.click_target.choice = "4")),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.click_target.probabilities["9"] = 0)),
    invalid,
  );
  // A choice that disagrees with its own probabilities.
  assert.deepEqual(
    bad((a) => (a.click_target.choice = "3")),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.click_target.probabilities["1"] = 5)),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.operation.confidence = "high")),
    invalid,
  );
  // No readable effect means stop, not "none".
  assert.deepEqual(
    bad((a) => delete a.effect_1),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.effect_1.choice = "harmless")),
    invalid,
  );
  assert.deepEqual(read(undefined, items), invalid);
  assert.deepEqual(read({ operation: "CLICK" }, items), invalid);
});

test("a long list asks about the chosen control's effect afterwards", async () => {
  const many = Array.from({ length: 200 }, (_, i) => ({
    name: `Item ${i}`,
    role: "button",
    x: i,
    y: i,
  }));
  const body = jev.decisionRequest({ goal: "g", items: many });
  assert.equal(Object.keys(body.questions.click_target.criteria).length, 128);
  assert.deepEqual(Object.keys(body.questions), ["operation", "click_target"]);
  const ids = Array.from({ length: 128 }, (_, i) => String(i + 1));
  const waiting = jev.readDecision(
    body,
    { operation: pick(ops, "CLICK"), click_target: pick(ids, "128") },
    many,
  );
  assert.equal(waiting.kind, "effect");
  assert.equal(waiting.item, many[127]);
  assert.equal(waiting.step, undefined);
  const next = jev.effectRequest({ item: waiting.item });
  assert.deepEqual(next.state, {
    control: { role: "button", label: "Item 127" },
  });
  assert.deepEqual(Object.keys(next.questions), ["effect"]);
  const done = jev.withEffect(waiting, { effect: pick(effects, "pay") });
  assert.deepEqual(done.step, {
    action: "click",
    x: 127,
    y: 127,
    effect: "pay",
  });
  const invalid = { kind: "escalate", reason: "invalid" };
  assert.deepEqual(jev.withEffect(waiting, {}), invalid);
  assert.deepEqual(jev.withEffect(waiting, undefined), invalid);
  assert.deepEqual(
    jev.withEffect({ kind: "done" }, { effect: pick(effects, "none") }),
    invalid,
  );
  assert.deepEqual(
    jev.withEffect(
      { kind: "effect", item: { name: "x" } },
      { effect: pick(effects, "none") },
    ),
    invalid,
  );
});

test("a short list asks about every control's effect in the same request", () => {
  const list = Array.from({ length: jev.effectRows }, (_, i) => ({
    name: `Item ${i}`,
    role: "button",
    x: i,
    y: i,
  }));
  const body = jev.decisionRequest({ goal: "g", items: list });
  assert.equal(Object.keys(body.questions).length, jev.effectRows + 2);
  // The effect read is the chosen control's own, not a neighbour's.
  const reply = answers("CLICK", "2", "none");
  reply.effect_2 = pick(effects, "delete");
  assert.equal(read(reply, items).step.effect, "delete");
  reply.effect_2 = pick(effects, "none");
  reply.effect_1 = pick(effects, "delete");
  assert.equal(read(reply, items).step.effect, "none");
});

test("pictures are sized to Jev's limits", () => {
  assert.deepEqual(jev.fit(1280, 800), { width: 1280, height: 800 });
  assert.deepEqual(jev.fit(3840, 2160), { width: 1568, height: 882 });
  const square = jev.fit(3000, 3000);
  assert.ok(square.width * square.height <= 2_458_624);
  assert.equal(jev.fit(200, 200), null);
  assert.equal(jev.fit(8000, 300), null);
  assert.equal(jev.fit(0, 100), null);
  assert.equal(jev.fit(NaN, 100), null);
});

const image = { format: "png", base64: "AAAA" };
const box = (left, top, right, bottom, confidence = 0.9) => ({
  type: "box",
  box: { left, top, right, bottom },
  confidence,
});

test("finding by sight asks whether the target is there at all", () => {
  const body = jev.locateRequest({ target: "the Play button", image });
  assert.equal(body.questions.present.type, "noul");
  assert.equal(body.questions.where.type, "box");
  assert.deepEqual(Object.values(body.assets), [
    { type: "image", format: "png", data_base64: "AAAA" },
  ]);
  const jpeg = jev.locateRequest({
    target: "x",
    image: { format: "jpeg", base64: "AAAA" },
  });
  assert.equal(Object.values(jpeg.assets)[0].format, "jpg");
});

test("a box becomes a point only when the target is present and plausible", () => {
  const present = { type: "noul", noul: 0.95 };
  const at = jev.readLocation({ present, where: box(0.4, 0.2, 0.5, 0.25) });
  assert.equal(at.x, 450);
  assert.equal(at.y, 225);
  const none = (a) => assert.equal(jev.readLocation(a), null);
  none({ present: { noul: 0.5 }, where: box(0.4, 0.2, 0.5, 0.25) });
  none({ where: box(0.4, 0.2, 0.5, 0.25) });
  none({ present, where: box(0.4, 0.2, 0.5, 0.25, 0.2) });
  none({ present, where: box(0.5, 0.2, 0.4, 0.25) });
  none({ present, where: box(0, 0, 1, 1) });
  none({ present, where: box(0.4, 0.2, 0.401, 0.25) });
  none({ present, where: box(0.4, 0.2, 1.5, 0.25) });
  none({ present, where: { box: null } });
  none(undefined);
  // Box may give no confidence. The presence check then decides.
  assert.equal(
    jev.readLocation({ present, where: box(0.4, 0.2, 0.5, 0.25, null) })
      .confidence,
    null,
  );
});

test("the check reads the picture, and an odd reply is no verdict", () => {
  const body = jev.checkRequest({
    goal: "turn on dark mode",
    expected: "Dark mode is on",
    image,
  });
  assert.deepEqual(Object.keys(body.questions), ["happened", "finished"]);
  // Both questions carry the request, and neither needs a made-up result.
  for (const q of Object.values(body.questions))
    assert.match(q.instructions, /turn on dark mode/);
  assert.match(body.questions.finished.instructions, /nothing left to do/);
  assert.deepEqual(
    jev.readCheck({ happened: { noul: 0.93 }, finished: { noul: 0.39 } }),
    { happened: true, finished: false },
  );
  assert.equal(jev.readCheck({ happened: { noul: 0.93 } }), null);
  assert.equal(jev.readCheck({ happened: { noul: 2 }, finished: {} }), null);
});

function fakeFetch(reply, seen = []) {
  return async (url, options) => {
    seen.push({ url, options });
    if (reply instanceof Error) throw reply;
    return reply;
  };
}
const ok = (json) => ({ ok: true, status: 200, json: async () => json });

test("the image opt-in header is sent only with a picture", async () => {
  const seen = [];
  const fetch = fakeFetch(ok({ answers: { a: 1 }, model: "jev-1.14.0" }), seen);
  const text = jev.decisionRequest({ goal: "g", items });
  const out = await jev.ask(text, { key: "k-test", fetch });
  assert.deepEqual(out.answers, { a: 1 });
  assert.equal(seen[0].url, jev.endpoint);
  assert.equal(seen[0].options.headers.authorization, "Bearer k-test");
  assert.equal(seen[0].options.headers[jev.imageHeader], undefined);
  await jev.ask(jev.locateRequest({ target: "t", image }), {
    key: "k-test",
    fetch,
  });
  assert.equal(seen[1].options.headers[jev.imageHeader], "true");
});

test("a failed request says so without the key, and asks once", async () => {
  const body = jev.decisionRequest({ goal: "g", items });
  await assert.rejects(jev.ask(body, {}), /needs a TypeSafe key/);
  const seen = [];
  const down = fakeFetch(Error("connect k-test refused"), seen);
  await assert.rejects(jev.ask(body, { key: "k-test", fetch: down }), (e) => {
    assert.ok(!e.message.includes("k-test"));
    return /Nothing was done/.test(e.message);
  });
  assert.equal(seen.length, 1);
  const refused = fakeFetch({ ok: false, status: 429 }, seen);
  await assert.rejects(jev.ask(body, { key: "k-test", fetch: refused }), /429/);
  assert.equal(seen.length, 2);
  const garbled = fakeFetch({
    ok: true,
    json: async () => {
      throw Error("bad json");
    },
  });
  await assert.rejects(
    jev.ask(body, { key: "k-test", fetch: garbled }),
    /unreadable/,
  );
});

test('a weak or tied "none" becomes the likeliest costly effect', () => {
  const shares = (given) => ({
    choice: "none",
    confidence: 0.5,
    probabilities: Object.fromEntries(effects.map((e) => [e, given[e] ?? 0])),
  });
  const weak = answers("CLICK", "2");
  weak.effect_2 = shares({ none: 0.52, agree: 0.34, run: 0.14 });
  assert.equal(read(weak, items).step.effect, "agree");
  const tied = answers("CLICK", "2");
  tied.effect_2 = shares({ none: 0.5, delete: 0.5 });
  assert.equal(read(tied, items).step.effect, "delete");
  const sure = answers("CLICK", "2");
  sure.effect_2 = shares({ none: 0.7, delete: 0.3 });
  assert.equal(read(sure, items).step.effect, "none");
  // An odd threshold can't make a weak "none" count.
  assert.equal(read(weak, items, { minConfidence: NaN }).step.effect, "agree");
});

test("confidence can't outrun the answer's own probabilities", () => {
  const split = answers("CLICK");
  split.click_target = {
    choice: "3",
    confidence: 0.99,
    probabilities: { 1: 0.33, 2: 0.33, 3: 0.34 },
  };
  assert.deepEqual(read(split, items), { kind: "escalate", reason: "unsure" });
});

test("a control without a usable position is never clicked", () => {
  for (const odd of [
    { role: "button", name: "Save" },
    { role: "button", name: "Save", x: NaN, y: 5 },
    { role: "button", name: "Save", x: 5, y: 1001 },
    { role: "button", name: "Save", x: "5", y: 5 },
  ])
    assert.deepEqual(read(answers("CLICK", "1"), [odd, items[1], items[2]]), {
      kind: "escalate",
      reason: "invalid",
    });
});

test("an odd threshold falls back to the default instead of opening the gate", () => {
  const unsure = answers("CLICK");
  unsure.click_target = pick(rows, "1", 0.4);
  for (const minConfidence of [NaN, null, -1, 2, "0"])
    assert.equal(read(unsure, items, { minConfidence }).reason, "unsure");
  const present = { noul: 0.5 };
  const where = box(0.4, 0.2, 0.5, 0.25, 0.3);
  assert.equal(jev.readLocation({ present, where }, { minPresent: NaN }), null);
  assert.equal(
    jev.readLocation({ present: { noul: 0.9 }, where }, { minConfidence: NaN }),
    null,
  );
  assert.deepEqual(
    jev.readCheck(
      { happened: { noul: 0.39 }, finished: { noul: 0.39 } },
      { min: NaN, minFinished: NaN },
    ),
    { happened: false, finished: false },
  );
});

test("odd input from the caller escalates instead of throwing", () => {
  const invalid = { kind: "escalate", reason: "invalid" };
  assert.deepEqual(read(answers("CLICK"), undefined), invalid);
  assert.deepEqual(read(answers("CLICK"), [null, null, null]), invalid);
  assert.doesNotThrow(() =>
    jev.decisionRequest({ goal: "g", items, history: null }),
  );
  assert.doesNotThrow(() =>
    validateModel([read(answers("SCROLL_UP"), items).step]),
  );
});

test("the picture has its own name and only PNG or JPEG is sent", () => {
  const body = jev.locateRequest({ target: "the Full screen button", image });
  const [ref] = Object.keys(body.assets);
  assert.equal(body.state.screen, ref);
  const elsewhere = JSON.stringify(body.questions).split(ref).length - 1;
  assert.equal(elsewhere, 0);
  assert.throws(() =>
    jev.locateRequest({ target: "t", image: { format: "webp", base64: "AA" } }),
  );
  assert.throws(() =>
    jev.checkRequest({ goal: "g", expected: "e", image: { format: "png" } }),
  );
});

test("a request refuses redirects and blames only what it knows", async () => {
  const seen = [];
  const fetch = fakeFetch(ok({ answers: "x" }), seen);
  const out = await jev.ask(
    { assets: {}, questions: {} },
    { key: "k-test", fetch },
  );
  assert.deepEqual(out.answers, {});
  assert.equal(seen[0].options.redirect, "error");
  assert.equal(seen[0].options.headers[jev.imageHeader], undefined);
  await assert.rejects(
    jev.ask({ n: 1n }, { key: "k-test", fetch }),
    /couldn't be prepared/,
  );
  assert.equal(seen.length, 1);
});

test("a reply is read only against the list it was asked about", () => {
  const request = jev.decisionRequest({ goal: "g", items });
  const changed = { kind: "escalate", reason: "changed" };
  const reply = answers("CLICK", "1");
  assert.equal(jev.readDecision(request, reply, items).item, items[0]);
  // Same length, different order: row 1 is now another control.
  const moved = [items[2], items[1], items[0]];
  assert.deepEqual(jev.readDecision(request, reply, moved), changed);
  assert.deepEqual(
    jev.readDecision(request, reply, items.slice(0, 2)),
    changed,
  );
  assert.deepEqual(jev.readDecision(undefined, reply, items), changed);
  assert.deepEqual(jev.readDecision({ state: {} }, reply, items), changed);
});

test("stopping a request also stops waiting for Jev", async () => {
  const seen = [];
  const stop = new AbortController();
  const fetch = async (url, options) => {
    seen.push(options.signal);
    stop.abort();
    options.signal.throwIfAborted();
  };
  const body = jev.decisionRequest({ goal: "g", items });
  await assert.rejects(
    jev.ask(body, { key: "k-test", fetch, signal: stop.signal }),
    /Nothing was done/,
  );
  assert.equal(seen[0].aborted, true);
});

test("finding by sight can ask what the click would cause", () => {
  const plain = jev.locateRequest({ target: "the Play button", image });
  assert.deepEqual(Object.keys(plain.questions), ["present", "where"]);
  const body = jev.locateRequest({
    target: "the Play button",
    image,
    effect: true,
  });
  assert.deepEqual(Object.keys(body.questions), ["present", "where", "effect"]);
  assert.deepEqual(Object.keys(body.questions.effect.criteria), effects);
  assert.match(body.questions.effect.instructions, /the Play button/);
  // The same reading as for a listed control: a weak "none" isn't harmless.
  assert.equal(jev.readEffect(pick(effects, "none")), "none");
  assert.equal(jev.readEffect(pick(effects, "pay")), "pay");
  assert.equal(
    jev.readEffect({
      choice: "none",
      confidence: 0.5,
      probabilities: Object.fromEntries(
        effects.map((e) => [e, e === "none" || e === "send" ? 0.5 : 0]),
      ),
    }),
    "send",
  );
  assert.equal(jev.readEffect(undefined), null);
  assert.equal(jev.readEffect({ choice: "harmless" }), null);
  assert.equal(jev.readEffect(pick(effects, "none", 0.5), NaN), "pay");
});

test("the two check answers have their own bars", () => {
  const read = (happened, finished, options) =>
    jev.readCheck(
      { happened: { noul: happened }, finished: { noul: finished } },
      options,
    );
  // Measured on one picture of a finished request: "happened" stayed at 0.93
  // to 0.95, "finished" moved between 0.65 and 0.83 from run to run.
  for (const finished of [0.65, 0.77, 0.83])
    assert.deepEqual(read(0.94, finished), { happened: true, finished: true });
  // Requests that weren't done: at most 0.25 and 0.08. A real cross-app step
  // that worked scored 0.49 for the step and 0.54 for the whole request;
  // another scored 0.61 and 0.49.
  assert.deepEqual(read(0.25, 0.08), { happened: false, finished: false });
  assert.deepEqual(read(0.94, 0.39), { happened: true, finished: false });
  assert.deepEqual(read(0.39, 0.9), { happened: false, finished: true });
  assert.deepEqual(read(0.49, 0.54), { happened: true, finished: true });
  assert.deepEqual(read(0.61, 0.49), { happened: true, finished: true });
  assert.deepEqual(read(0.6, 0.9), { happened: true, finished: true });
  // Each bar can be set, and an odd one falls back.
  assert.equal(read(0.94, 0.65, { minFinished: 0.7 }).finished, false);
  assert.equal(read(0.94, 0.65, { minFinished: NaN }).finished, true);
  assert.equal(read(0.6, 0.9, { min: 0.7 }).happened, false);
  assert.equal(read(0.3, 0.9, { min: NaN }).happened, false);
});

test("the text to type is the one thing in quotes, and nothing else", () => {
  assert.equal(
    jev.quoted('type "hello world" in the search box'),
    "hello world",
  );
  assert.equal(
    jev.quoted("put \u201cQ3 report\u201d in the title"),
    "Q3 report",
  );
  assert.equal(
    jev.quoted("search for 'lighthouse keeper'"),
    "lighthouse keeper",
  );
  // It's and don't are not quotes.
  assert.equal(jev.quoted("it's what the user's file doesn't have"), "");
  for (const none of [
    "turn on dark mode",
    'type "a" then "b"',
    'type ""',
    'type "   "',
    'type "two\nlines" here',
    'type "' + "x".repeat(501) + '"',
    "",
    undefined,
    42,
  ])
    assert.equal(jev.quoted(none), "");
});

test("typing is offered only when asked for, and read only when offered", () => {
  const plain = jev.decisionRequest({ goal: "g", items });
  assert.equal(plain.questions.operation.criteria.TYPE_TEXT, undefined);
  const typing = jev.decisionRequest({ goal: "g", items, typing: true });
  assert.match(typing.questions.operation.criteria.TYPE_TEXT, /text/);
  const withType = [...ops, "TYPE_TEXT"];
  const reply = {
    operation: pick(withType, "TYPE_TEXT"),
    click_target: pick(rows, "1"),
  };
  assert.deepEqual(jev.readDecision(typing, reply, items), {
    kind: "type",
    confidence: 0.9,
  });
  // The same reply to a request that never offered it doesn't count.
  assert.deepEqual(jev.readDecision(plain, reply, items), {
    kind: "escalate",
    reason: "invalid",
  });
  // The other answers read as before.
  const click = {
    ...answers("CLICK", "2"),
    operation: pick(withType, "CLICK"),
  };
  assert.equal(jev.readDecision(typing, click, items).item, items[1]);
  // With no controls at all it can still be offered.
  const bare = jev.decisionRequest({ goal: "g", items: [], typing: true });
  assert.deepEqual(
    jev.readDecision(
      bare,
      {
        operation: pick(
          withType.filter((op) => op !== "CLICK"),
          "TYPE_TEXT",
        ),
      },
      [],
    ).kind,
    "type",
  );
});

test("by sight, Jev can say whether the spot is to be typed into", () => {
  const body = jev.locateRequest({
    target: "the search box",
    image,
    effect: true,
    typing: true,
  });
  assert.deepEqual(Object.keys(body.questions), [
    "present",
    "where",
    "effect",
    "act",
  ]);
  assert.deepEqual(Object.keys(body.questions.act.criteria), ["CLICK", "TYPE"]);
  assert.equal(
    jev.locateRequest({ target: "t", image }).questions.act,
    undefined,
  );
  const acts = ["CLICK", "TYPE"];
  assert.equal(jev.readAct(pick(acts, "TYPE")), "TYPE");
  assert.equal(jev.readAct(pick(acts, "CLICK")), "CLICK");
  // An unsure answer is no answer: nothing gets typed on a guess.
  assert.equal(jev.readAct(pick(acts, "TYPE", 0.55)), null);
  assert.equal(jev.readAct(undefined), null);
  assert.equal(jev.readAct({ choice: "PASTE" }), null);
  assert.equal(jev.readAct(pick(acts, "TYPE", 0.55), NaN), null);
});

test("a stray quote mark means there is nothing to type", () => {
  for (const odd of [
    'set width 5" and put "x" in the box',
    'he is 5\'11" tall, put "tall" in the box',
    'resize to 5" by 7" please',
    'put "a" b" in the box',
    "put \u201ca \u201cb\u201d c\u201d in the box",
    'put \u201cabc" in the box',
    'put "one\u2028two" in the box',
    'put "one\u2029two" in the box',
    'put "tab\there" in the box',
    'put "soft\u00adhyphen" in the box',
    'put "zero\u200bwidth" in the box',
  ])
    assert.equal(jev.quoted(odd), "", odd);
  // What is kept is kept exactly, spaces and all.
  assert.equal(jev.quoted('put "  two  spaces " in the box'), "  two  spaces ");
  assert.equal(jev.quoted("put 'a \"b\" c' in the box"), "");
  assert.equal(jev.quoted('put "it\'s fine" in the box'), "it's fine");
  assert.equal(jev.quoted("rock'n'roll and the user's 'x'"), "x");
  assert.equal(jev.quoted("say 'x'y"), "");
  assert.equal(jev.quoted("say z'x'"), "");
  assert.equal(
    jev.quoted('put "' + "\u00e9".repeat(500) + '" in'),
    "\u00e9".repeat(500),
  );
  // Whether a request tried to quote something at all.
  assert.equal(jev.quotes('resize to 5" by 7"'), true);
  assert.equal(jev.quotes("put \u201cx\u201d there"), true);
  assert.equal(jev.quotes("it's the user's 'thing'"), false);
  assert.equal(jev.quotes(undefined), false);
});

test("a wide box is a text field only when asked for one", () => {
  const present = { type: "noul", noul: 0.95 };
  const read = (l, t, r, b, options) =>
    jev.readLocation({ present, where: box(l, t, r, b) }, options);
  // For a plain click, the rule is as it was: nothing over 0.6 either way.
  assert.equal(read(0.08, 0.4, 0.92, 0.45), null);
  assert.equal(read(0.03, 0.02, 0.97, 0.06), null);
  assert.ok(read(0.2, 0.2, 0.7, 0.7));
  // For a field: nearly the full width, but about one line high.
  assert.deepEqual(
    [
      read(0.08, 0.4, 0.92, 0.45, { field: true }).x,
      read(0.08, 0.4, 0.92, 0.45, { field: true }).y,
    ],
    [500, 425],
  );
  assert.equal(read(0.03, 0.4, 0.98, 0.61, { field: true }), null);
  assert.equal(read(0.01, 0.4, 0.99, 0.45, { field: true }), null);
  assert.equal(read(0.2, 0.2, 0.7, 0.7, { field: true }), null);
  assert.ok(read(0.4, 0.4, 0.6, 0.45, { field: true }));
});

test("the check knows whether text was typed", () => {
  const clicked = jev.checkRequest({ goal: "g", image });
  const typed = jev.checkRequest({ goal: "g", image, typed: true });
  assert.match(
    clicked.questions.happened.instructions,
    /One click was just made as one step/,
  );
  assert.match(typed.questions.happened.instructions, /text was just typed/);
  assert.match(
    clicked.questions.happened.instructions,
    /regardless of whether the rest of the request is finished/,
  );
});

const { validRegion } = require("../app/zoom");
const rough = (left, top, w, h) => ({ left, top, w, h });

test("the area for a close-up holds the rough box with room to spare", () => {
  // A small box in the open: 300 by 400 around its middle, (450, 225).
  assert.deepEqual(jev.closeUp(rough(400, 200, 100, 50)), {
    x: 300,
    y: 25,
    w: 300,
    h: 400,
  });
  // The measured miss was up to 25 pixels of 1440, about 17 on the grid.
  // The real target is still at least 50 from every edge of the area.
  const area = jev.closeUp(rough(271, 544, 24, 26));
  assert.deepEqual(area, { x: 133, y: 357, w: 300, h: 400 });
  // At the edges of the screen the area moves in instead of shrinking.
  assert.deepEqual(jev.closeUp(rough(0, 0, 20, 20)), {
    x: 0,
    y: 0,
    w: 300,
    h: 400,
  });
  assert.deepEqual(jev.closeUp(rough(970, 980, 30, 20)), {
    x: 700,
    y: 600,
    w: 300,
    h: 400,
  });
  // A wider box gets a wider area, with 50 on each side.
  assert.deepEqual(jev.closeUp(rough(100, 100, 350.5, 50)), {
    x: 50,
    y: 0,
    w: 451,
    h: 400,
  });
  // The app takes no close-up larger than half the screen each way.
  assert.equal(jev.closeUp(rough(100, 100, 401, 50)), null);
  assert.equal(jev.closeUp(rough(100, 100, 50, 401)), null);
  // A button already 60 grid units on both sides is big enough without one.
  assert.equal(jev.closeUp(rough(690, 530, 70, 60)), null);
  assert.equal(jev.closeUp(rough(690, 530, 60, 60)), null);
  assert.ok(jev.closeUp(rough(750, 530, 80, 50)));
  for (const box of [
    rough(400, 200, 100, 50),
    rough(0, 0, 20, 20),
    rough(970, 980, 30, 20),
    rough(100, 100, 350.5, 50),
    rough(599.6, 599.6, 400, 50),
  ])
    assert.ok(validRegion(jev.closeUp(box)), JSON.stringify(box));
  for (const odd of [
    null,
    {},
    rough(NaN, 0, 10, 10),
    rough(0, 0, -5, 10),
    rough(990, 0, 20, 10),
    rough("1", 0, 10, 10),
  ])
    assert.equal(jev.closeUp(odd), null);
});

test("a close-up is enlarged, and still kept to Jev's limits", () => {
  // 432 by 324 is a 300 by 400 area of a 1440 by 810 picture.
  assert.deepEqual(jev.fit(432, 324, jev.closeUpSide), {
    width: 1296,
    height: 972,
  });
  // A sharper screen gives a bigger cut, which is brought to the same size.
  assert.deepEqual(jev.fit(1152, 864, jev.closeUpSide), {
    width: 1296,
    height: 972,
  });
  assert.deepEqual(jev.fit(324, 432, jev.closeUpSide), {
    width: 972,
    height: 1296,
  });
  // No size fits a strip, and an odd length changes nothing.
  assert.equal(jev.fit(1000, 100, jev.closeUpSide), null);
  for (const odd of [0, -1, NaN, 5000, "1296", null])
    assert.deepEqual(jev.fit(432, 324, odd), jev.fit(432, 324));
  assert.equal(jev.fit(200, 200), null);
});

test("in a close-up, a control is measured against the whole screen", () => {
  const answers = (box) => ({
    present: { noul: 0.95 },
    where: { box, confidence: 0.9 },
  });
  // Two thirds of a close-up that is 0.3 of the screen wide: 0.2 of the screen.
  const button = answers({ left: 0.2, top: 0.4, right: 0.87, bottom: 0.5 });
  assert.equal(jev.readLocation(button), null);
  const at = jev.readLocation(button, { of: { w: 300, h: 400 } });
  // The point stays on the close-up's own grid. The app maps it back.
  assert.equal(at.x, 535);
  assert.equal(at.y, 450);
  // All of the close-up is still not one control, nor is a sliver of it.
  const all = answers({ left: 0, top: 0, right: 1, bottom: 1 });
  assert.equal(jev.readLocation(all, { of: { w: 300, h: 400 } }), null);
  const sliver = answers({ left: 0.2, top: 0.4, right: 0.21, bottom: 0.5 });
  assert.equal(jev.readLocation(sliver, { of: { w: 300, h: 400 } }), null);
  // An odd size is no size: the picture's own measure is used.
  for (const of of [{ w: 0, h: 400 }, { w: 300 }, { w: 2000, h: 400 }, "x"])
    assert.equal(jev.readLocation(button, { of }), null);
});

test("apps: Jev can choose another app, by name only", () => {
  const apps = {
    current: "Chrome",
    options: [
      { id: "open:Calculator", name: "Calculator" },
      { id: "known:excel", name: "Excel" },
    ],
  };
  const body = jev.decisionRequest({
    goal: "open Calculator",
    items: [],
    apps,
  });
  const offered = Object.keys(body.questions.operation.criteria);
  assert.ok(offered.includes("SWITCH_APP"));
  assert.ok(!offered.includes("CLICK"));
  assert.deepEqual(Object.keys(body.questions.app_target.criteria), [
    "open:Calculator",
    "known:excel",
  ]);
  assert.deepEqual(Object.values(body.questions.app_target.criteria), [
    "Calculator",
    "Excel",
  ]);
  assert.equal(body.state.current_app, "Chrome");
  assert.deepEqual(body.state.apps, [
    { name: "Calculator", open: true },
    { name: "Excel", open: false },
  ]);
  // The process name, paths, handles and titles never reach the request.
  const sent = JSON.stringify(body);
  assert.ok(
    !/CalculatorApp\.exe|excel\.exe|handle|window title|C:\\\\/.test(sent),
  );
  const target = jev.readDecision(
    body,
    {
      operation: pick(offered, "SWITCH_APP"),
      app_target: pick(["open:Calculator", "known:excel"], "open:Calculator"),
    },
    [],
  );
  assert.deepEqual(target, {
    kind: "switch",
    app: "open:Calculator",
    confidence: 0.9,
  });
  // An unsure choice or one about an app not offered does nothing.
  const unsure = jev.readDecision(
    body,
    {
      operation: pick(offered, "SWITCH_APP", 0.3),
      app_target: pick(["open:Calculator", "known:excel"], "open:Calculator"),
    },
    [],
  );
  assert.deepEqual(unsure, { kind: "escalate", reason: "unsure" });
  const wrong = jev.readDecision(
    body,
    {
      operation: pick(offered, "SWITCH_APP"),
      app_target: pick(["open:Calculator", "known:excel"], "known:word"),
    },
    [],
  );
  assert.deepEqual(wrong, { kind: "escalate", reason: "invalid" });
  const noTarget = jev.readDecision(
    body,
    { operation: pick(offered, "SWITCH_APP") },
    [],
  );
  assert.deepEqual(noTarget, { kind: "escalate", reason: "invalid" });
});

test("apps: without an app list the choice is not offered", () => {
  const body = jev.decisionRequest({ goal: "save it", items });
  assert.equal(body.questions.operation.criteria.SWITCH_APP, undefined);
  assert.equal(body.questions.app_target, undefined);
  assert.equal(body.state.apps, undefined);
  assert.equal(body.state.current_app, undefined);
});

test("apps: odd entries are left out and only names are kept", () => {
  const rows = jev.appTable({
    current: "Chrome",
    options: [
      { id: "open:Calculator", name: " Calculator " },
      { id: "open:Calculator", name: "Duplicate" },
      { id: "", name: "No id" },
      { id: "known:word", name: "" },
      { id: "known:excel", name: "Excel", exe: "EXCEL.EXE", handle: 7 },
      null,
      { id: "x".repeat(101), name: "Too long id" },
    ],
  });
  assert.equal(rows.current, "Chrome");
  assert.deepEqual(rows.rows, [
    { id: "open:Calculator", name: "Calculator" },
    { id: "known:excel", name: "Excel" },
  ]);
});

test("history carries the app a step was taken in", () => {
  const body = jev.decisionRequest({
    goal: "press seven then plus",
    items,
    history: [
      { action: "switch", label: "Calculator" },
      { action: "click", label: "the spot found by sight", app: "Calculator" },
      { action: "type", label: "the quoted text", app: "Calculator", x: 9 },
    ],
  });
  assert.deepEqual(body.state.recent_actions, [
    { action: "switch", label: "Calculator" },
    { action: "click", app: "Calculator", label: "the spot found by sight" },
    { action: "type", app: "Calculator", label: "the quoted text" },
  ]);
});

test("sight questions carry the request and the actions already done", () => {
  const history = [
    { action: "switch", label: "Calculator" },
    { action: "click", label: "the spot found by sight", app: "Calculator" },
  ];
  const locate = jev.locateRequest({
    target: "the plus button",
    image,
    effect: true,
    goal: "press seven then plus",
    history,
  });
  assert.equal(locate.state.request, "press seven then plus");
  assert.deepEqual(locate.state.recent_actions, history);
  for (const question of Object.values(locate.questions))
    assert.match(question.instructions, /recent actions/);
  const plain = jev.locateRequest({ target: "x", image });
  assert.equal(plain.state.request, undefined);
  assert.equal(plain.state.recent_actions, undefined);
  const check = jev.checkRequest({
    goal: "press seven then plus",
    image,
    history,
  });
  assert.deepEqual(check.state.recent_actions, history);
  assert.equal(
    jev.checkRequest({ goal: "g", image }).state.recent_actions,
    undefined,
  );
});

test("a failed request says whether Jev was late or unreachable, and keeps only the reason", async () => {
  const body = jev.decisionRequest({ goal: "Save", items: [] });
  const late = Object.assign(Error("secret detail"), { name: "TimeoutError" });
  await assert.rejects(
    jev.ask(body, {
      key: "k",
      fetch: async () => {
        throw late;
      },
    }),
    (error) =>
      error.message === "Jev took too long to answer. Nothing was done." &&
      error.cause === "TimeoutError",
  );
  const down = Object.assign(TypeError("fetch failed"), {
    cause: { code: "ENOTFOUND", message: "secret detail" },
  });
  await assert.rejects(
    jev.ask(body, {
      key: "k",
      fetch: async () => {
        throw down;
      },
    }),
    (error) =>
      error.message === "The request to Jev failed. Nothing was done." &&
      error.cause === "TypeError ENOTFOUND",
  );
});
