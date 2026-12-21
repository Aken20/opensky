// Jev as a way to choose steps: read the controls the front app reports, ask
// Jev which one comes next, and hand at most one step at a time to the caller,
// which asks the person and sends the input. See docs/jev.md.
//
// When Jev is unsure, or the control isn't in the list, the request ends with
// a message. This never moves on to another model. It sends a picture of the
// screen only in the app, and only when the app was started for that.
//
// The command line has it read the controls itself. The desktop app gives it
// `listed`, the controls its guard read for a picture of the screen. A step
// then goes through that picture's one-use binding, so the guard checks the
// click against the very list Jev chose from. The picture stays on this
// computer unless the app also gives it `sight`, as bySight() explains.
const { setTimeout: sleep } = require("node:timers/promises");
const jev = require("./jev");
const { needsPlan } = require("./jev-plan");
const { controlMap, hit } = require("./controls/map");
const { View } = require("./zoom");

const maxSteps = 8;
const maxWaits = 3;
const reasons = {
  unsure: "Jev wasn’t sure what to do next. Nothing was done.",
  blocked: "Jev can’t do this with the controls it was given.",
  invalid: "Jev’s answer didn’t make sense. Nothing was done.",
  changed: "The controls changed while Jev was deciding. Ask again.",
  overlap:
    "The control Jev chose overlaps another one, so the click can’t be checked. Nothing was done.",
};

// Where each control is, to tell whether a scroll moved anything.
const layout = (items) =>
  JSON.stringify(items.map(({ role, name, x, y }) => [role, name, x, y]));

// The middle of the area the listed controls cover. A wheel turn lands under
// the pointer, so a scroll has to be placed inside the window that was read.
function middle(items) {
  const edge = (pick, side) => pick(...items.map(side));
  const left = edge(Math.min, (i) => i.left),
    right = edge(Math.max, (i) => i.left + i.w),
    top = edge(Math.min, (i) => i.top),
    bottom = edge(Math.max, (i) => i.top + i.h);
  const at = (a, b) => Math.min(1000, Math.max(0, Math.round((a + b) / 2)));
  return [left, right, top, bottom].every(Number.isFinite)
    ? { x: at(left, right), y: at(top, bottom) }
    : null;
}

class JevClient {
  static label = "Jev";
  constructor(
    key,
    callbacks,
    { access, ask = jev.ask, delay = sleep, lead = 3000, timeout = 12000 } = {},
  ) {
    Object.assign(this, callbacks);
    this.key = key;
    this.send = ask;
    this.delay = delay;
    this.lead = lead;
    this.timeout = timeout;
    this.access = access;
    // Close only what this client opened.
    this.owned = !access;
  }
  // What can be chosen from now, and how to act on it. `again` says whether
  // to read once more before input, which the app's guard does by itself.
  async see(view, alive) {
    if (typeof this.listed !== "function")
      return {
        items: await this.controls(),
        act: (steps) => this.act(steps),
        again: true,
      };
    const shot = await view.read(alive);
    if (!shot || !alive()) return null;
    const items = await this.listed(shot.image);
    return {
      items,
      frame: shot.image,
      act: (steps) => view.act(steps),
      again: false,
    };
  }
  // The list was empty or didn't have it. Where the app was started for it,
  // show Jev the picture, click where it found the target, then look at the
  // result. The check after the click says whether it worked and whether the
  // whole request is finished. If it worked but more is needed, the caller
  // reads the screen again and continues with this action in the history.
  //
  // Jev's word that a click is harmless isn't passed on. Its answers can't
  // see each other, so "harmless" may be about another control than the one
  // it boxed. The step then carries no effect, which the app reads as a click
  // nobody can name and asks about by hand, unless the person chose never to
  // be asked. A costly effect is passed on as it is.
  //
  // `quote` is the one thing the person put in quotes, if any. Jev then also
  // says whether the spot is a text field to type that into. If so the click
  // and the typing go out as one step, and the app asks about them together.
  //
  // Where the app can take a close-up, Jev looks twice. On the whole screen
  // a small control is too small to aim at, so the first look only chooses
  // the area: it has to say the target is there and box it with confidence,
  // and nothing else it says is used. The app then cuts that area out of a
  // new picture, through the one-use binding of the first, and Jev answers
  // every question again about the close-up. Those answers decide. The point
  // is mapped back by the app's own View, and the step runs through the
  // binding of the picture that came with the close-up. A box too big for a
  // close-up needs none, and the first look decides, as it does when the app
  // offers no close-up.
  async bySight(
    seen,
    text,
    view,
    options,
    alive,
    { quote, typing: canType, history, where, sights },
  ) {
    const copy = async (frame, closeUp) => {
      const image = await this.sight(frame, closeUp);
      if (alive() && !image)
        this.fail(
          "Opensky couldn’t prepare a picture for Jev. Nothing was done.",
        );
      return alive() ? image : null;
    };
    // A request can need several steps. Each look is for the next single
    // control only; the check afterwards says whether more are needed.
    const target =
      (canType
        ? `the next control or text field to click to carry out this request: ${text}`
        : `the next control to click to carry out this request: ${text}`) +
      ". Choose only the one control for the next single step now; later steps are asked separately." +
      (history.length
        ? " Earlier steps in recent_actions are already done. Do not do them again; choose only the next control."
        : "");
    const look = async (frame, closeUp = false) => {
      const image = await copy(frame, closeUp);
      if (!image) return null;
      this.status(
        closeUp ? "Showing Jev a close-up…" : "Showing Jev the screen…",
      );
      const { answers } = await this.send(
        jev.locateRequest({
          target,
          image,
          effect: true,
          typing: canType,
          goal: text,
          history,
          model: this.model,
        }),
        options,
      );
      return alive() ? (answers ?? {}) : null;
    };
    let answers = await look(seen.frame);
    if (!answers) return;
    const rough =
      typeof this.zoom === "function" ? jev.readLocation(answers) : null;
    const area = rough?.confidence == null ? null : jev.closeUp(rough);
    let near;
    if (area) {
      near = await view.read(alive, area);
      if (!alive() || !near) return;
      answers = await look(near.image, true);
      if (!answers) return;
    }
    const act = canType ? jev.readAct(answers.act) : "CLICK";
    const typing = act === "TYPE";
    const at = jev.readLocation(answers, {
      field: typing,
      ...(near ? { of: view.region } : {}),
    });
    const effect = jev.readEffect(answers.effect);
    // Here a box needs its own confidence, not only "it's there".
    if (!at || at.confidence == null || !effect)
      return this.fail(
        "Jev couldn’t find that on the screen. Nothing was done.",
      );
    if (!act)
      return this.fail(
        "Jev wasn’t sure whether to type there. Nothing was done.",
      );
    // A point in a close-up is on the close-up's own grid.
    const { x, y } = near
      ? view.resolve([{ action: "click", x: at.x, y: at.y, effect }]).steps[0]
      : at;
    // The list never holds a text field. So a spot on a listed control isn't
    // one, and a click there might not be asked about before the typing. The
    // guard checks the click against the controls of the close-up's picture,
    // so those count too.
    const items = [...seen.items];
    if (near && typing) {
      items.push(...(await this.listed(near.frame)));
      if (!alive()) return;
    }
    const listed = (item) =>
      x >= item.left &&
      x < item.left + item.w &&
      y >= item.top &&
      y < item.top + item.h;
    if (typing && items.some(listed))
      return this.fail(
        "The spot Jev found is a button or link, which isn’t a text field. Nothing was done.",
      );
    // The app's question about the click doesn't show the text, so say it.
    this.status(
      (typing
        ? `Jev found a text field and will type \u201c${quote}\u201d there`
        : "Jev found a spot on the screen") +
        (effect === "none" ? "" : ` (${effect})`),
    );
    // Nothing tells a switch that worked from one that still needs pressing.
    // Bound how often the exact same spot can be chosen in a row.
    const signature = `${typing ? "type" : "click"}:${Math.round(x)}:${Math.round(y)}`;
    if (sights.length > 1 && sights.slice(-2).every((s) => s === signature))
      return this.fail(
        "Jev chose the same spot three times in a row. Stopped.",
      );
    sights.push(signature);
    await seen.act([
      {
        action: "click",
        x,
        y,
        ...(effect === "none" ? {} : { effect }),
      },
      ...(typing ? [{ action: "type", text: quote }] : []),
    ]);
    if (!alive()) return;
    history.push({
      action: "click",
      label: "the spot found by sight",
      ...(where ? { app: where } : {}),
    });
    if (typing)
      history.push({
        action: "type",
        label: "the quoted text",
        ...(where ? { app: where } : {}),
      });
    this.status("Checking the screen…");
    const after = await this.see(view, alive);
    if (!alive() || !after) return;
    const next = await copy(after.frame);
    if (!next) return;
    const check = jev.readCheck(
      (
        await this.send(
          jev.checkRequest({
            goal: text,
            image: next,
            typed: typing,
            history,
            model: this.model,
          }),
          options,
        )
      ).answers,
    );
    if (!alive()) return;
    if (check?.happened && check.finished) return { done: true };
    if (check?.happened) return { done: false, typed: typing };
    this.fail(
      typing
        ? "Jev clicked and typed once and can’t see that the request is finished. Check the screen."
        : "Jev clicked once and can’t see that the request is finished. Check the screen.",
    );
    return null;
  }
  // The app sends what the microphone hears to every client. This one takes
  // typed requests only.
  audio() {}
  // The controls of the front window, placed on the 0–1000 grid.
  async controls() {
    this.access ??= require("./controls/platform").platformAccess();
    const snapshot = await this.access.run("snapshot", {});
    const bounds = snapshot && (await this.bounds?.());
    return bounds ? controlMap(snapshot, bounds) : [];
  }
  async ask(text) {
    if (this.closed) return;
    this.turn?.abort();
    const turn = (this.turn = new AbortController());
    const stopped = () => turn.signal.aborted;
    try {
      let goals = [text];
      if (typeof this.plan === "function" && needsPlan(text)) {
        this.status("Planning the request…");
        const planned = await this.plan(text, { signal: turn.signal });
        if (stopped()) return;
        if (!Array.isArray(planned?.steps) || !planned.steps.length)
          throw Error(
            "The planner didn’t split this request. Nothing was done.",
          );
        goals = planned.steps;
      }
      // Earlier planned steps stay in the history Jev sees, so a check knows
      // what was already done and a later step doesn't undo it.
      const history = [];
      for (let index = 0; index < goals.length; index++) {
        if (stopped()) return;
        if (goals.length > 1)
          this.status(`Plan ${index + 1} of ${goals.length}: ${goals[index]}`);
        const done = await this.runGoal(goals[index], turn, history);
        if (stopped() || !done) return;
        if (goals.length > 1)
          history.push({ action: "completed", label: goals[index] });
      }
      this.done("Done");
    } catch (e) {
      if (!stopped()) this.fail(e.message);
    }
  }
  async runGoal(text, turn, history = []) {
    if (this.closed) return false;
    const stopped = () => turn.signal.aborted;
    const alive = () => !stopped();
    const options = {
      key: this.key,
      signal: turn.signal,
      timeout: this.timeout,
    };
    const view = new View(this);
    // Typing needs a text field, which only a picture can find.
    const canSee = typeof this.sight === "function";
    const quote = canSee ? jev.quoted(text) : "";
    // Quote marks it can't use would otherwise turn a typing request into a
    // plain click on the field, with no word about the text.
    if (canSee && !quote && jev.quotes(text))
      return this.fail(
        "Jev can only type one thing in quotes, on one line. Nothing was done.",
      );
    let steps = 0,
      waits = 0,
      scrolled,
      typed = false;
    const sights = [];
    try {
      // A request is typed in a terminal, which is then the front window.
      // Moving the pointer or typing isn't watched until arm() below. The
      // app's bar steps aside by itself.
      if (this.lead > 0 && typeof this.listed !== "function") {
        const seconds = Math.round(this.lead / 1000);
        this.status(
          `Bring the window you want to the front. Reading its controls in ${seconds} seconds…`,
        );
        await this.delay(this.lead);
        if (stopped()) return;
      }
      for (;;) {
        this.arm();
        this.status("Reading the controls…");
        const seen = await this.see(view, alive);
        if (stopped() || !seen) return;
        const { items } = seen;
        // Only the app can offer a picture, and only when started for it.
        const sees = canSee && !!seen.frame;
        // Open apps and known apps, by name only. The callback keeps handles,
        // process names and window titles on this computer.
        let appState = null;
        if (typeof this.apps === "function") {
          try {
            appState = await this.apps();
          } catch {
            appState = null;
          }
          if (stopped()) return;
        }
        const appOptions = Array.isArray(appState?.options)
          ? appState.options.filter(
              (app) =>
                typeof app?.id === "string" &&
                app.id &&
                typeof app?.name === "string" &&
                app.name.trim(),
            )
          : [];
        const apps = appOptions.length
          ? {
              current:
                typeof appState.current === "string" ? appState.current : "",
              options: appOptions.map(({ id, name }) => ({ id, name })),
            }
          : undefined;
        const where = apps?.current ?? "";
        // Without a list of apps, an empty control list still goes straight
        // to sight, as before.
        if (!items.length && sees && !apps) {
          if (steps >= maxSteps)
            return this.fail("Jev didn’t finish in eight steps. Stopped.");
          steps++;
          const result = await this.bySight(seen, text, view, options, alive, {
            quote,
            typing: !!quote && !typed,
            history,
            where,
            sights,
          });
          if (stopped() || !result) return;
          if (result.done) return true;
          if (result.typed) typed = true;
          continue;
        }
        if (!items.length && !sees && !apps)
          return this.fail(
            "Opensky can’t read any controls in this window, so Jev has nothing to choose from.",
          );
        this.status("Asking Jev…");
        const request = jev.decisionRequest({
          goal: text,
          items,
          history,
          // The one quoted text can be typed once, in any step.
          typing: !!quote && !typed,
          apps,
          model: this.model,
        });
        const { answers } = await this.send(request, options);
        if (stopped()) return;
        let effect;
        const read = (list) => {
          const decision = jev.readDecision(request, answers, list);
          return decision.kind === "effect" && effect
            ? jev.withEffect(decision, effect)
            : decision;
        };
        let decision = read(items);
        if (decision.kind === "effect") {
          effect = (
            await this.send(
              jev.effectRequest({ item: decision.item, model: this.model }),
              options,
            )
          ).answers;
          if (stopped()) return;
          decision = read(items);
        }
        let now = items;
        if (decision.kind === "step" && seen.again) {
          // Deciding took a moment. Act on where things are now, and only if
          // the list still reads the same.
          now = await this.controls();
          if (stopped()) return;
          decision = read(now);
        }
        if (decision.kind === "done") return true;
        if (decision.kind === "switch") {
          if (steps >= maxSteps)
            return this.fail("Jev didn’t finish in eight steps. Stopped.");
          const target = appOptions.find((app) => app.id === decision.app);
          if (!target || typeof this.switchApp !== "function")
            return this.fail(
              "Opensky can’t switch apps here. Nothing was done.",
            );
          // Always say which app, before anything is brought forward or
          // started. A costly click in that app still asks separately.
          this.status(`Jev chose: switch to ${target.name}`);
          steps++;
          waits = 0;
          scrolled = undefined;
          await this.switchApp(target.id, options.signal);
          if (stopped()) return;
          history.push({ action: "switch", label: target.name });
          continue;
        }
        if (["look", "type"].includes(decision.kind) && sees) {
          if (steps >= maxSteps)
            return this.fail("Jev didn’t finish in eight steps. Stopped.");
          steps++;
          const result = await this.bySight(seen, text, view, options, alive, {
            quote,
            typing: !!quote && !typed,
            history,
            where,
            sights,
          });
          if (stopped() || !result) return;
          if (result.done) return true;
          if (result.typed) typed = true;
          continue;
        }
        if (decision.kind === "type")
          return this.fail(
            "Jev can’t type at this point in a request. Nothing more was done.",
          );
        if (decision.kind === "look")
          return this.fail(
            "The control for this isn’t in the list Opensky can read. Nothing was done.",
          );
        if (decision.kind === "wait") {
          if (++waits > maxWaits)
            return this.fail("The screen is still loading. Ask again.");
          await this.delay(400);
          if (stopped()) return;
          continue;
        }
        if (decision.kind !== "step")
          return this.fail(reasons[decision.reason] ?? reasons.invalid);
        if (steps >= maxSteps)
          return this.fail("Jev didn’t finish in eight steps. Stopped.");
        const { item } = decision;
        // Jev chooses by name and can't see what else is at that spot. Where
        // two controls share it, nothing can tell which one a click reaches,
        // and the app's guard couldn't name it to ask about it.
        if (item && hit(now, item.x, item.y) !== item)
          return this.fail(reasons.overlap);
        let { step } = decision;
        const label = item?.name;
        if (step.action === "scroll") {
          const at = middle(now);
          if (!at) return this.fail(reasons.invalid);
          if (scrolled === layout(now))
            return this.fail("Scrolling didn’t change anything. Stopped.");
          scrolled = layout(now);
          step = { ...step, ...at };
          this.status("Jev chose: scroll " + (step.dy > 0 ? "down" : "up"));
        } else {
          const same = (h) => h.action === step.action && h.label === label;
          if (history.length > 1 && history.slice(-2).every(same))
            return this.fail(
              "Jev chose the same control three times in a row. Stopped.",
            );
          scrolled = undefined;
          // The terminal's question shows only a position.
          this.status(
            `Jev chose: ${item.role} · ${label}` +
              (step.effect === "none" ? "" : ` (${step.effect})`),
          );
        }
        waits = 0;
        steps++;
        await seen.act([step]);
        if (stopped()) return;
        history.push({
          action: step.action,
          ...(label ? { label } : {}),
          ...(where ? { app: where } : {}),
        });
      }
    } catch (e) {
      if (!stopped()) this.fail(e.message);
      return false;
    }
  }
  interrupt() {
    this.turn?.abort();
    this.cancel();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.turn?.abort();
    if (this.owned) this.access?.close?.();
  }
  fail(message) {
    if (this.closed) return;
    this.close();
    this.error(message);
  }
}

module.exports = { JevClient, maxSteps };
