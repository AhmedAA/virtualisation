import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

const MAX_TOOL_CALLS = 200;     // Hard cap per prompt (raised 20 -> 200: was aborting legitimate subagent runs mid-task)
const MAX_IDENTICAL_CALLS = 3;  // Break if same tool+args repeats 3x

export default function (pi: ExtensionAPI) {
  let toolCount = 0;
  let lastSignature = "";
  let repeatCount = 0;

  // Reset counters at the start of each new user prompt
  pi.on("agent_start", () => {
    toolCount = 0;
    lastSignature = "";
    repeatCount = 0;
  });

  // Intercept every tool call before it executes
  pi.on("tool_call", (event, ctx) => {
    toolCount += 1;

    const signature = `${event.toolName}:${JSON.stringify(event.input ?? {})}`;
    if (signature === lastSignature) {
      repeatCount += 1;
    } else {
      lastSignature = signature;
      repeatCount = 1;
    }

    if (repeatCount >= MAX_IDENTICAL_CALLS) {
      ctx.ui.notify(
        `Loop guard tripped: "${event.toolName}" repeated ${repeatCount}x with identical input. Stopping run.`,
        "warning"
      );
      ctx.abort();
      return {
        block: true,
        reason: "Loop detected: identical tool call repeated. Stop and ask the user for guidance.",
      };
    }

    if (toolCount > MAX_TOOL_CALLS) {
      ctx.ui.notify(
        `Loop guard tripped: exceeded ${MAX_TOOL_CALLS} tool calls in one turn. Stopping run.`,
        "warning"
      );
      ctx.abort();
      return {
        block: true,
        reason: `Step limit (${MAX_TOOL_CALLS}) reached. Summarize progress and stop.`,
      };
    }
  });
}
