const ChatCompletions = require("./chat-completions");
const { WhisperGateway } = require("./vercel");
const { routerModels } = require("./providers");

async function catalog(request = fetch) {
  const response = await request("https://openrouter.ai/api/v1/models", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("OpenRouter model list unavailable.");
  return routerModels((await response.json()).data);
}

// Short answers matter more than long thinking for one click at a time.
const quick = (model) =>
  [
    "google/gemini-3.5-flash",
    "google/gemini-4-neon",
    "thinkingmachines/inkling-2-mini",
  ].includes(model) || model.startsWith("openai/gpt-6")
    ? { reasoning: { effort: "low" } }
    : {};

// OpenRouter may send one model to any of several companies. For a model
// named here, only these may receive the request, so the screenshot goes to a
// known place and the speed and price stay the same. If none is available the
// request fails. It doesn't move on to another company.
const routes = { "thinkingmachines/inkling-2-mini": ["deepinfra"] };
const settings = (model) => ({
  ...quick(model),
  ...(Object.hasOwn(routes, model)
    ? { provider: { only: routes[model] } }
    : {}),
});

class OpenRouter extends ChatCompletions {
  static stream = true;
  static label = "OpenRouter";
  static endpoint = "https://openrouter.ai/api/v1/chat/completions";
  static headers = { "X-Title": "Opensky" };
  static rate = 24000;
  options() {
    return settings(this.model);
  }
  async voiceReady() {
    if (!this.audioEnabled)
      throw Error("Choose an OpenRouter model with audio input in Settings.");
  }
}
// The same service, with speech turned into text on this computer. It works
// with every model that can see the screen, not only those that hear audio.
class OpenRouterText extends WhisperGateway {
  static stream = true;
  static label = OpenRouter.label;
  static endpoint = OpenRouter.endpoint;
  static headers = OpenRouter.headers;
  options() {
    return settings(this.model);
  }
}
module.exports = { OpenRouter, OpenRouterText, catalog, routes, settings };
