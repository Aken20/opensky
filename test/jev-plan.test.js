const test = require("node:test");
const assert = require("node:assert/strict");
const {
  localBase,
  maxPlanSteps,
  needsPlan,
  plan,
  plannerPrompt,
  planRequest,
  readPlan,
} = require("../app/jev-plan");

const apps = [
  "Calculator",
  "Notes",
  "Chrome",
  "Browser",
  "Edge",
  "Word",
  "Excel",
  "VS Code",
  "WhatsApp",
  "Teams",
];
const longRequest =
  "Open Calculator, clear it with the C button, then press one, two, three, plus, four, five, six, and equals.";

test("only longer requests go to the planner", () => {
  for (const short of [
    "press seven",
    "press seven then plus",
    "open Calculator and press seven",
    'open Notes and type "hello world"',
    "turn on dark mode",
    "",
    null,
  ])
    assert.equal(needsPlan(short), false, String(short));
  for (const long of [
    longRequest,
    "Copy the total from Excel into the email",
    "Open Calculator and press one, two, three, four, five, six, seven, eight, nine.",
    "Open Excel, find the total, copy it, open the email, paste it, write a subject, and send it.",
  ])
    assert.equal(needsPlan(long), true, long);
});

test("the planner sees the request and app names, never desktop details", () => {
  const prompt = plannerPrompt({ apps, current: "Notes" });
  for (const name of apps) assert.ok(prompt.includes(name), name);
  assert.match(prompt, /The app in front now is Notes/);
  assert.match(prompt, /Reply with JSON only/);
  const body = planRequest({
    goal: 'type "hello world"',
    apps,
    current: "Notes",
  });
  assert.equal(body.model, "qwen3-vl-2b");
  assert.equal(body.temperature, 0);
  assert.equal(body.stream, false);
  assert.equal(body.response_format.json_schema.name, "plan");
  assert.equal(
    body.response_format.json_schema.schema.properties.steps.maxItems,
    maxPlanSteps,
  );
  assert.deepEqual(
    body.messages.map((m) => m.role),
    ["system", "user"],
  );
  assert.equal(body.messages[1].content, 'type "hello world"');
  assert.match(body.messages[0].content, /impossible/);
  assert.match(body.messages[0].content, /copy the total/);
  assert.ok(!/C:\\\\|\.exe|window title/i.test(JSON.stringify(body)));
});

test("a plan is only tiny steps the operator can carry out", () => {
  const clean = readPlan(
    JSON.stringify({
      possible: true,
      steps: [
        "Open Calculator",
        "Click the C button",
        "Press one",
        "Press +",
        "Press equals",
        'Type "hello  world"',
        "Scroll down",
        "Switch to Notes",
      ],
    }),
    { apps },
  );
  assert.deepEqual(clean.steps, [
    "Open Calculator",
    "Click the C button",
    "Press one",
    "Press +",
    "Press equals",
    'Type "hello  world"',
    "Scroll down",
    "Switch to Notes",
  ]);
  // Whitespace between words is tidied; quoted text is kept exactly.
  assert.deepEqual(
    readPlan(
      '```json\n{"possible":true,"steps":["  Type   \\"hello  world\\"  "]}\n```',
      { apps },
    ),
    { steps: ['Type "hello  world"'] },
  );
  assert.deepEqual(
    readPlan({ possible: true, steps: ["Type 'hello  world'"] }, { apps }),
    {
      steps: ["Type 'hello  world'"],
    },
  );
});

test("an impossible or unsupported plan stops before input", () => {
  assert.throws(
    () =>
      readPlan(
        JSON.stringify({
          possible: false,
          steps: [],
          reason: "the total is not given in the request",
        }),
        { apps },
      ),
    /planner can’t do this: the total is not given/,
  );
  for (const steps of [
    ["Open Excel", "Get the total from the spreadsheet"],
    ["Open Excel", "Read the total"],
    ["Open Excel", "Copy the total"],
    ["Open Excel", "Remember the number"],
    ["Open Calculator", "Open Calculator and press seven"],
    ["Open Calculator", "Clear Calculator by pressing escape"],
    ["Open Calculator", "Press escape"],
    ["Open Calculator", "Press the enter key"],
    ["Open Calculator", "Press 7 then 8"],
    ["Open Calculator", "Press 7 and 8"],
    ["Open Calculator", "Press 7, 8"],
    ["Open Calculator", "Type the total into the box"],
    ["Open Unlisted App"],
    ["Open Calculator", 7],
    ["Open Calculator", ""],
    ["Open Calculator", "Press 7\nPress 8"],
    [],
    Array.from({ length: maxPlanSteps + 1 }, () => "Press 7"),
  ])
    assert.throws(
      () => readPlan({ possible: true, steps }, { apps }),
      Error,
      JSON.stringify(steps),
    );
  for (const bad of ["", "not json", "[]", "{}", { possible: true }])
    assert.throws(() => readPlan(bad, { apps }), Error);
});

test("planning only talks to a local server and keeps failures safe", async () => {
  for (const url of [
    "https://example.com",
    "http://192.168.1.4:8199",
    "file:///C:/secret",
    "not a url",
  ])
    assert.throws(() => localBase(url), Error);
  assert.equal(localBase("http://127.0.0.1:8199/"), "http://127.0.0.1:8199");
  assert.equal(localBase("http://localhost:8199"), "http://localhost:8199");

  const seen = [];
  const reply = (content) => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] }),
  });
  const out = await plan(longRequest, {
    baseUrl: "http://127.0.0.1:8199",
    apps,
    current: "Notes",
    fetch: async (url, options) => {
      seen.push({ url, options });
      return reply(
        JSON.stringify({
          possible: true,
          steps: ["Open Calculator", "Press one", "Press +", "Press equals"],
        }),
      );
    },
  });
  assert.deepEqual(out.steps, [
    "Open Calculator",
    "Press one",
    "Press +",
    "Press equals",
  ]);
  assert.equal(seen[0].url, "http://127.0.0.1:8199/v1/chat/completions");
  assert.equal(seen[0].options.method, "POST");
  assert.equal(seen[0].options.redirect, "error");
  assert.ok(seen[0].options.signal instanceof AbortSignal);
  const sent = JSON.parse(seen[0].options.body);
  assert.equal(sent.messages[1].content, longRequest);
  assert.match(sent.messages[0].content, /Calculator/);

  for (const [fake, message] of [
    [
      async () => {
        throw Error("ECONNREFUSED at C:\\private");
      },
      /planner couldn’t split this request. Nothing was done/,
    ],
    [async () => ({ ok: false, status: 500 }), /planner couldn’t split/],
    [async () => ({ ok: true, json: async () => ({}) }), /unreadable plan/],
    [
      async () => ({
        ok: true,
        json: async () => {
          throw Error("private");
        },
      }),
      /unreadable plan/,
    ],
  ])
    await assert.rejects(
      plan(longRequest, {
        baseUrl: "http://127.0.0.1:8199",
        apps,
        fetch: fake,
      }),
      (error) =>
        message.test(error.message) && !error.message.includes("private"),
    );
  // Stop during planning ends quietly.
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(
    plan(longRequest, {
      baseUrl: "http://127.0.0.1:8199",
      apps,
      signal: stop.signal,
      fetch: async () => {
        throw Error("aborted");
      },
    }),
    /Planning was stopped/,
  );
});
