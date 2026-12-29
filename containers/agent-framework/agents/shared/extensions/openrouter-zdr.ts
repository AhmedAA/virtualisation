import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
  };
  pricing?: {
    prompt?: string;
    completion?: string;
    input_cache_read?: string;
    input_cache_write?: string;
  };
  top_provider?: {
    max_completion_tokens?: number;
  };
  supported_parameters?: string[];
}

interface FilterState {
  tools: boolean;
  freeOnly: boolean;
  reasoning: boolean;
  vision: boolean;
  query: string;
}

const DEFAULT_FILTERS: FilterState = {
  tools: true, // Default to tool-capable models for Pi
  freeOnly: false,
  reasoning: false,
  vision: false,
  query: "",
};

function toPerMillion(perToken?: string): number {
  const val = Number(perToken);
  return Number.isFinite(val) && val >= 0 ? val * 1_000_000 : Number.POSITIVE_INFINITY;
}

function isTextOutput(m: OpenRouterModel): boolean {
  const outputs = m.architecture?.output_modalities;
  return !outputs || outputs.includes("text");
}

function hasParam(m: OpenRouterModel, param: string): boolean {
  return Array.isArray(m.supported_parameters) && m.supported_parameters.includes(param);
}

function toPiModel(m: OpenRouterModel) {
  const inputCost = toPerMillion(m.pricing?.prompt);
  const outputCost = toPerMillion(m.pricing?.completion);

  return {
    id: m.id,
    name: m.name || m.id,
    reasoning: hasParam(m, "reasoning"),
    input: m.architecture?.input_modalities?.includes("image")
      ? (["text", "image"] as const)
      : (["text"] as const),
    cost: {
      input: Number.isFinite(inputCost) ? inputCost : 0,
      output: Number.isFinite(outputCost) ? outputCost : 0,
      cacheRead: Number.isFinite(toPerMillion(m.pricing?.input_cache_read))
        ? toPerMillion(m.pricing?.input_cache_read)
        : 0,
      cacheWrite: Number.isFinite(toPerMillion(m.pricing?.input_cache_write))
        ? toPerMillion(m.pricing?.input_cache_write)
        : 0,
    },
    contextWindow: m.context_length ?? 128000,
    maxTokens: m.top_provider?.max_completion_tokens ?? 16384,
    compat: {
      openRouterRouting: {
        zdr: true,
      },
    },
  };
}

export default async function (pi: ExtensionAPI) {
  let rawUserCatalog: OpenRouterModel[] = [];
  let activeFilters: FilterState = { ...DEFAULT_FILTERS };

  async function fetchUserCatalog(): Promise<OpenRouterModel[]> {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      throw new Error("OPENROUTER_API_KEY is not set; cannot query /api/v1/models/user");
    }

    // /api/v1/models/user returns only models allowed by your OpenRouter
    // account privacy, ZDR/Safety Retention, and guardrail settings.
    const res = await fetch("https://openrouter.ai/api/v1/models/user", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (!res.ok) {
      throw new Error(`OpenRouter /models/user failed: HTTP ${res.status}`);
    }

    const payload = (await res.json()) as { data?: OpenRouterModel[] };
    rawUserCatalog = (payload.data ?? []).filter(isTextOutput);
    return rawUserCatalog;
  }

  function getFilteredRawModels(): OpenRouterModel[] {
    const q = activeFilters.query.trim().toLowerCase();

    return rawUserCatalog
      .filter((m) => {
        const promptCost = toPerMillion(m.pricing?.prompt);
        const completionCost = toPerMillion(m.pricing?.completion);

        // Exclude "-1" dynamic/unknown pricing routers
        if (!Number.isFinite(promptCost) || !Number.isFinite(completionCost)) return false;

        if (activeFilters.tools && !hasParam(m, "tools")) return false;
        if (activeFilters.freeOnly && (promptCost > 0 || completionCost > 0)) return false;
        if (activeFilters.reasoning && !hasParam(m, "reasoning")) return false;
        if (activeFilters.vision && !m.architecture?.input_modalities?.includes("image")) {
          return false;
        }
        if (q) {
          const haystack = `${m.id} ${m.name ?? ""}`.toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
      // Always sort free/cheapest first
      .sort((a, b) => {
        const costA = toPerMillion(a.pricing?.prompt) + toPerMillion(a.pricing?.completion);
        const costB = toPerMillion(b.pricing?.prompt) + toPerMillion(b.pricing?.completion);
        return costA - costB;
      });
  }

  function applyProviderRegistration() {
    const models = getFilteredRawModels().map(toPiModel);

    pi.registerProvider("openrouter", {
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "OPENROUTER_API_KEY",
      api: "openai-completions",
      models,
      refreshModels: async () => {
        await fetchUserCatalog();
        return getFilteredRawModels().map(toPiModel);
      },
    });

    return models;
  }

  // 1. Initial load at startup
  try {
    await fetchUserCatalog();
    applyProviderRegistration();
  } catch (err) {
    console.warn(
      "[openrouter-zdr] Startup fetch failed:",
      err instanceof Error ? err.message : err
    );
  }

  // 2. On-demand slash command: /or-filter
  pi.registerCommand("or-filter", {
    description:
      "Filter OpenRouter models live: /or-filter [tools|notools] [free|paid] [reasoning] [vision] [q=<text>] [refresh] [reset]",
    handler: async (args, ctx) => {
      const tokens = args.trim().split(/\s+/).filter(Boolean);

      if (tokens.length === 0) {
        const count = getFilteredRawModels().length;
        ctx.ui.notify(
          `Active OpenRouter filter (${count} models): ${JSON.stringify(activeFilters)}`,
          "info"
        );
        return;
      }

      for (const token of tokens) {
        const lower = token.toLowerCase();
        if (lower === "reset") {
          activeFilters = { ...DEFAULT_FILTERS };
        } else if (lower === "all") {
          activeFilters = { tools: false, freeOnly: false, reasoning: false, vision: false, query: "" };
        } else if (lower === "tools") {
          activeFilters.tools = true;
        } else if (lower === "notools") {
          activeFilters.tools = false;
        } else if (lower === "free") {
          activeFilters.freeOnly = true;
        } else if (lower === "paid" || lower === "nofree") {
          activeFilters.freeOnly = false;
        } else if (lower === "reasoning") {
          activeFilters.reasoning = true;
        } else if (lower === "noreasoning") {
          activeFilters.reasoning = false;
        } else if (lower === "vision") {
          activeFilters.vision = true;
        } else if (lower === "novision") {
          activeFilters.vision = false;
        } else if (lower === "refresh") {
          await fetchUserCatalog();
        } else if (lower.startsWith("q=")) {
          activeFilters.query = token.slice(2);
        }
      }

      const updated = applyProviderRegistration();
      ctx.ui.notify(
        `OpenRouter /model list updated: ${updated.length} models match (${JSON.stringify(activeFilters)})`,
        "info"
      );
    },
  });

  // 3. Agent tool: inspect the currently filtered models (sorted cheapest-first)
  pi.registerTool({
    name: "list_filtered_openrouter_models",
    label: "List Filtered OpenRouter Models",
    description:
      "Lists OpenRouter models matching the user's account privacy settings and current /or-filter, sorted cheapest/free first.",
    parameters: Type.Object({
      limit: Type.Optional(
        Type.Number({ description: "Max number of cheapest models to return (default 25)" })
      ),
    }),
    async execute(_toolCallId, params) {
      const limit = params.limit ?? 25;
      const models = getFilteredRawModels().slice(0, limit).map((m) => ({
        id: m.id,
        inputPerM: toPerMillion(m.pricing?.prompt),
        outputPerM: toPerMillion(m.pricing?.completion),
        contextWindow: m.context_length ?? 128000,
        tools: hasParam(m, "tools"),
        reasoning: hasParam(m, "reasoning"),
        vision: Boolean(m.architecture?.input_modalities?.includes("image")),
      }));

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { activeFilters, totalMatching: getFilteredRawModels().length, models },
              null,
              2
            ),
          },
        ],
        details: {},
      };
    },
  });

  // 4. Agent tool: switch Pi's active session model to one from the filtered list
  pi.registerTool({
    name: "select_openrouter_model",
    label: "Select OpenRouter Model",
    description:
      "Switches the active Pi session to a specific OpenRouter model ID from the currently filtered list.",
    parameters: Type.Object({
      modelId: Type.String({ description: "Exact OpenRouter model ID to switch to" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const allowed = getFilteredRawModels().some((m) => m.id === params.modelId);
      if (!allowed) {
        return {
          content: [
            {
              type: "text",
              text: `Model "${params.modelId}" is not in the currently filtered OpenRouter list.`,
            },
          ],
          details: {},
        };
      }

      const model = ctx.modelRegistry.find("openrouter", params.modelId);
      if (!model) {
        return {
          content: [{ type: "text", text: `Model "${params.modelId}" not found in modelRegistry.` }],
          details: {},
        };
      }

      const ok = await pi.setModel(model);
      return {
        content: [
          {
            type: "text",
            text: ok
              ? `Switched active model to openrouter/${params.modelId}.`
              : `Failed to switch to openrouter/${params.modelId} (check API key).`,
          },
        ],
        details: {},
      };
    },
  });
}
