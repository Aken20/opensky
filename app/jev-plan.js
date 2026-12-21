// A small planning model splits a longer request into tiny, ordered steps.
// Jev still makes every on-screen choice and Opensky still sends all input.
// The planner runs on this computer. It is given the request and app names,
// never a picture, window title, control name or credential.
const { quoted } = require("./jev");

const maxPlanSteps = 16;
const planTimeout = 60000;
const defaultModel = "qwen3-vl-2b";
const actionWords = new Set([
  "open",
  "launch",
  "start",
  "switch",
  "click",
  "press",
  "type",
  "enter",
  "scroll",
  "select",
  "choose",
  "close",
  "copy",
  "paste",
  "read",
  "write",
  "drag",
  "move",
  "search",
  "save",
  "delete",
  "send",
]);
// Moving a changing value between apps needs reading or writing text that
// isn't quoted in the request. The planner decides whether it can be split.
const transferWords =
  /\b(?:copy|paste|read|write|remember|extract|compare|summarize|calculate|compute|look up)\b/i;

// Short chains are left to Jev's own step history. A request gets the planner
// when it is long, names many actions or has many clauses.
function needsPlan(text) {
  if (typeof text !== "string") return false;
  const plain = text.replace(/"[^"]*"|\u201c[^\u201d]*\u201d|'[^']*'/g, " ");
  const words = plain.toLowerCase().match(/[a-z]+/g) ?? [];
  const verbs = words.filter((word) => actionWords.has(word)).length;
  const joins = (plain.match(/[,;]|\b(?:then|and)\b/gi) ?? []).length;
  return (
    transferWords.test(plain) || text.length > 90 || verbs >= 4 || joins >= 4
  );
}

// A request that needs words written which Jev can't take from quote marks:
// “search for 10 lofi beats”, “type hello”. With exactly one thing in
// quotes Jev types it itself, and no picture has to go anywhere.
const writes =
  /\b(?:type|write|enter|input|search\s+(?:for|up)|search\s+\S+\s+for|look\s+up|google)\s+\S/i;
function wantsText(text) {
  return typeof text === "string" && !quoted(text) && writes.test(text);
}
// Which requests a planner that can write takes before Jev is asked at all.
const plansFirst = (text) => needsPlan(text) || wantsText(text);

const planSchema = {
  type: "object",
  properties: {
    possible: { type: "boolean" },
    steps: {
      type: "array",
      items: { type: "string" },
      maxItems: maxPlanSteps,
    },
    reason: { type: "string" },
  },
  required: ["possible", "steps"],
  additionalProperties: false,
};

const rules = [
  "You split a person's computer request into a short ordered plan of tiny steps.",
  "A fast operator carries out exactly ONE step at a time, then looks at the screen again.",
  "The operator can: switch to an open or known app; click one visible control by its name or picture; press one visible on-screen key or button; scroll; type only literal text that appears in quotes in the original request.",
  "The operator cannot understand a combined instruction, cannot read a changing value from the screen, cannot use the clipboard to move a value, and cannot invent or write text that is not quoted in the original request.",
  'If the request needs a value read from one app and typed into another, such as "copy the total from Excel into the email", it is impossible. Do not plan steps like get, read, copy or paste a value.',
  "Each step must be self-contained, short, plain English, and do only one action.",
  "Opening an app is its own step. Pressing each separate key or button is its own step. Keep any quoted text exactly as written.",
  "Only name a visible on-screen button or control. Do not ask the operator to press keyboard-only keys such as escape, enter, tab or arrow keys.",
];

function plannerPrompt({ apps = [], current = "" } = {}) {
  const names = [
    ...new Set(
      (Array.isArray(apps) ? apps : [])
        .filter((name) => typeof name === "string" && name.trim())
        .map((name) => name.trim().slice(0, 60)),
    ),
  ];
  return [
    ...rules,
    `Apps the operator can open or switch to: ${names.join(", ") || "none"}.`,
    ...(current ? [`The app in front now is ${current}.`] : []),
    'Reply with JSON only: {"possible":true,"steps":["first tiny step","second tiny step"]}. If impossible: {"possible":false,"steps":[],"reason":"why"}.',
  ].join(" ");
}

function planRequest({ goal, apps = [], current = "", model = defaultModel }) {
  return {
    model,
    stream: false,
    temperature: 0,
    max_tokens: 512,
    messages: [
      { role: "system", content: plannerPrompt({ apps, current }) },
      { role: "user", content: String(goal ?? "") },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "plan", strict: true, schema: planSchema },
    },
    chat_template_kwargs: { enable_thinking: false },
  };
}

const clean = (text) =>
  typeof text === "string"
    ? text.replace(/\s+/g, " ").trim().slice(0, 180)
    : "";

// Tidy spaces between words without touching text inside double quotes.
function cleanStep(text) {
  if (typeof text !== "string") return "";
  let out = "",
    quote = null;
  const chars = [...text.trim()];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "\u201c") {
      quote = ch === "\u201c" ? "\u201d" : '"';
      out += ch;
    } else if (
      ch === "'" &&
      (!out || out.endsWith(" ")) &&
      chars[i + 1] &&
      !/\s/.test(chars[i + 1])
    ) {
      quote = "'";
      out += ch;
    } else if (/\s/.test(ch)) {
      if (out && !out.endsWith(" ")) out += " ";
    } else out += ch;
  }
  return out.trim();
}

function parse(content) {
  if (typeof content !== "string") return null;
  let text = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{"),
      end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

const unsupported =
  "The planner suggested a step Jev can’t carry out. Nothing was done.";
const aliases = { "google chrome": "chrome", "microsoft edge": "edge" };
const keyboardOnly =
  /^(?:escape|esc|enter|return|tab|space|backspace|delete|home|end|page ?up|page ?down|arrow(?:s| up| down| left| right)?|ctrl\+.*|alt\+.*|shift\+.*)$/i;

function allowedOpen(step, apps) {
  const match =
    /^(?:open|switch to|go to)\s+(?:the\s+)?(.+?)(?:\s+app)?[.!]?$/i.exec(step);
  if (!match) return false;
  let name = match[1].trim().replace(/\s+/g, " ").toLowerCase();
  name = aliases[name] ?? name;
  return apps.some((app) => {
    const label = app.toLowerCase();
    return label === name || (aliases[label] ?? label) === name;
  });
}

// Fold case and spacing, so “10 Lofi  Beats” is still the person's words.
const fold = (text) => text.toLowerCase().replace(/\s+/g, " ").trim();
const enterStep = /^press\s+(?:the\s+)?enter(?:\s+key)?[.!]?$/i;
const typeOnly = /^type\s+(?:"[^"]*"|\u201c[^\u201d]*\u201d)[.!]?$/i;
const clicks = /^(?:click|select|choose)\b/i;
// “Search … in youtube” needs youtube.com typed, which the person didn't
// write out. Only the plain address of a site they named by its own word,
// at one of three common endings: no path, no other host around it.
// A short fixed list, so no other word of the request and no other ending
// can become an address.
const sites = {
  youtube: "youtube.com",
  google: "google.com",
  github: "github.com",
  wikipedia: "wikipedia.org",
  reddit: "reddit.com",
  amazon: "amazon.com",
  bing: "bing.com",
  linkedin: "linkedin.com",
  facebook: "facebook.com",
  instagram: "instagram.com",
};
// The person's words, as whole words: “y” is not in “youtube”.
function whole(said, wanted) {
  for (
    let at = said.indexOf(wanted);
    at >= 0;
    at = said.indexOf(wanted, at + 1)
  ) {
    const before = said[at - 1] ?? " ";
    const after = said[at + wanted.length] ?? " ";
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
  }
  return false;
}
function asked(said, text) {
  const wanted = fold(text);
  if (!wanted) return false;
  if (whole(said, wanted)) return true;
  const address = wanted.replace(/^www\./, "");
  return Object.entries(sites).some(
    ([name, host]) => host === address && whole(said, name),
  );
}

// Read only tiny, one-action steps the operator can actually carry out. A
// plan that asks it to read, remember, copy or type an unquoted value is
// rejected before any input is sent.
//
// A planner that saw the screen can write, and the screen can lie to it. So
// with `request`, the person's own words, its plan is held to more: a typing
// step is the quoted text and nothing else, the text has to be in the
// request or be the address of a site it names, and the step before it has
// to click, because the keys go wherever that click put the keyboard. `enter` lets it press Enter, and no other key.
function readPlan(content, { apps = [], request, enter = false } = {}) {
  const said = typeof request === "string" ? fold(request) : null;
  const data = typeof content === "string" ? parse(content) : content;
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("The planner sent an unreadable plan. Nothing was done.");
  if (data.possible === false) {
    const why = clean(data.reason);
    throw Error(
      why
        ? `The planner can’t do this: ${why}`
        : "The planner can’t do this. Nothing was done.",
    );
  }
  if (data.possible !== true || !Array.isArray(data.steps))
    throw Error("The planner sent an unreadable plan. Nothing was done.");
  if (!data.steps.length || data.steps.length > maxPlanSteps)
    throw Error(
      "The planner sent an unusable number of steps. Nothing was done.",
    );
  const names = (Array.isArray(apps) ? apps : []).filter(
    (name) => typeof name === "string" && name.trim(),
  );
  const steps = [];
  for (const raw of data.steps) {
    if (typeof raw !== "string") throw Error(unsupported);
    const step = cleanStep(raw);
    if (!step || step.length > 180 || /[\u0000-\u001f\u007f]/.test(raw))
      throw Error(unsupported);
    if (/^(?:open|switch to|go to)\b/i.test(step)) {
      if (!allowedOpen(step, names)) throw Error(unsupported);
      steps.push(step);
      continue;
    }
    if (!/^(?:click|press|type|scroll|select|choose)\b/i.test(step))
      throw Error(unsupported);
    const outside = step.replace(
      /"[^"]*"|\u201c[^\u201d]*\u201d|'[^']*'/g,
      " ",
    );
    if (
      /\b(?:and then|then|after that|afterwards|followed by)\b|;/i.test(outside)
    )
      throw Error(unsupported);
    if (enter && enterStep.test(step)) {
      // Only to send what the step before typed. Never by itself, where it
      // would press whatever button a window happens to offer.
      if (said !== null && !/^type\b/i.test(steps.at(-1) ?? ""))
        throw Error(unsupported);
      steps.push("Press Enter");
      continue;
    }
    // Only a typing step may carry words to type. Anywhere else a quoted
    // span, or a second action after “and”, could become typed text.
    if (
      said !== null &&
      !/^type\b/i.test(step) &&
      (/["\u201c\u201d'\u2018\u2019]/.test(step) || /\band\b/i.test(step))
    )
      throw Error(unsupported);
    if (/^press\b/i.test(step)) {
      const key = step
        .replace(/^press\s+(?:the\s+)?/i, "")
        .replace(/\s+(?:button|key)$/i, "")
        .trim();
      if (!key || keyboardOnly.test(key) || /,|\band\b/i.test(key))
        throw Error(unsupported);
    }
    if (/^type\b/i.test(step)) {
      const text = quoted(step);
      if (!text) throw Error(unsupported);
      if (
        said !== null &&
        (!typeOnly.test(step) ||
          !asked(said, text) ||
          !clicks.test(steps.at(-1) ?? ""))
      )
        throw Error(unsupported);
    }
    steps.push(step);
  }
  return { steps };
}

function localBase(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw Error("The planner’s local address isn’t valid.");
  }
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname)
  )
    throw Error("The planner only runs on this computer.");
  return url.replace(/\/+$/, "");
}

async function plan(
  goal,
  {
    baseUrl,
    apps = [],
    current = "",
    model = defaultModel,
    fetch: send = fetch,
    signal,
    timeout = planTimeout,
  } = {},
) {
  const url = localBase(baseUrl) + "/v1/chat/completions";
  const body = JSON.stringify(planRequest({ goal, apps, current, model }));
  const limit = AbortSignal.timeout(timeout);
  let response;
  try {
    response = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch {
    if (signal?.aborted) throw Error("Planning was stopped.");
    throw Error("The planner couldn’t split this request. Nothing was done.");
  }
  if (!response.ok)
    throw Error("The planner couldn’t split this request. Nothing was done.");
  let data;
  try {
    data = await response.json();
  } catch {
    if (signal?.aborted) throw Error("Planning was stopped.");
    throw Error("The planner sent an unreadable plan. Nothing was done.");
  }
  if (signal?.aborted) throw Error("Planning was stopped.");
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string")
    throw Error("The planner sent an unreadable plan. Nothing was done.");
  return readPlan(content, { apps });
}

module.exports = {
  defaultModel,
  enterStep,
  localBase,
  maxPlanSteps,
  needsPlan,
  plan,
  plansFirst,
  wantsText,
  plannerPrompt,
  planRequest,
  readPlan,
};
