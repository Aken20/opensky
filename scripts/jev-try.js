// Ask Jev one question with sample data and print what Opensky would do.
// It sends nothing to the desktop. This makes a real, billed TypeSafe call.
//
//   node scripts/jev-try.js "turn on dark mode"
//   node scripts/jev-try.js --image shot.png "the Play button"
//
// The key is read from TYPESAFE_API_KEY. A picture must already fit Jev's
// limits: PNG or JPEG, 280 to 1568 pixels on each side.
const fs = require("node:fs");
const path = require("node:path");
const jev = require("../app/jev");

const sample = [
  ["button", "Save"],
  ["button", "Delete draft"],
  ["switch", "Dark mode"],
  ["checkbox", "Remember me"],
  ["tab", "Appearance"],
  ["tab", "Privacy"],
  ["link", "Help"],
].map(([role, name], i) => ({ role, name, x: 500, y: 100 + i * 100 }));

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--image");
  const file = at < 0 ? null : args.splice(at, 2)[1];
  const goal = args.join(" ").trim();
  const key = process.env.TYPESAFE_API_KEY;
  if (!goal || (at >= 0 && !file)) {
    console.error('Usage: node scripts/jev-try.js [--image file.png] "goal"');
    return 2;
  }
  if (!key) {
    console.error("Set TYPESAFE_API_KEY first.");
    return 2;
  }
  if (file) {
    const format = path.extname(file).slice(1).toLowerCase();
    if (!["png", "jpg", "jpeg"].includes(format)) {
      console.error("Use a PNG or JPEG picture.");
      return 2;
    }
    const image = { format, base64: fs.readFileSync(file).toString("base64") };
    const reply = await jev.ask(jev.locateRequest({ target: goal, image }), {
      key,
      timeout: 20000,
    });
    console.log(
      JSON.stringify(
        {
          point: jev.readLocation(reply.answers),
          answers: reply.answers,
          model: reply.model,
          usage: reply.usage,
          ms: reply.ms,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  const request = jev.decisionRequest({ goal, items: sample });
  const reply = await jev.ask(request, {
    key,
    timeout: 20000,
  });
  const { item, ...decision } = jev.readDecision(
    request,
    reply.answers,
    sample,
  );
  console.log(
    JSON.stringify(
      {
        decision,
        control: item ? `${item.role} · ${item.name}` : null,
        operation: reply.answers.operation,
        model: reply.model,
        usage: reply.usage,
        ms: reply.ms,
      },
      null,
      2,
    ),
  );
  return 0;
}

main().then(
  (code) => (process.exitCode = code),
  (error) => {
    console.error(error.message);
    process.exitCode = 1;
  },
);
