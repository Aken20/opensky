const test = require("node:test");
const assert = require("node:assert/strict");
const { OpenRouter, OpenRouterText, routes } = require("../app/openrouter");
const { defaults } = require("../app/providers");

const options = (Client, model) => Client.prototype.options.call({ model });

test("the default OpenRouter model goes through DeepInfra only", () => {
  assert.equal(defaults.openrouter, "thinkingmachines/inkling-2-mini");
  for (const Client of [OpenRouter, OpenRouterText])
    assert.deepEqual(options(Client, defaults.openrouter), {
      reasoning: { effort: "low" },
      provider: { only: ["deepinfra"] },
    });
  assert.deepEqual(routes, {
    "thinkingmachines/inkling-2-mini": ["deepinfra"],
  });
});

test("other models keep OpenRouter's own routing", () => {
  for (const Client of [OpenRouter, OpenRouterText]) {
    assert.deepEqual(options(Client, "openai/gpt-6.1-terra"), {
      reasoning: { effort: "low" },
    });
    assert.deepEqual(options(Client, "anthropic/claude-haiku-5.5"), {});
    // A model id can't reach a built-in property.
    assert.deepEqual(options(Client, "constructor"), {});
  }
});
