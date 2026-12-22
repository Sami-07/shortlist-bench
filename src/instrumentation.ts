import type { LangfuseSpanProcessor } from "@langfuse/otel";

declare global {
  // Langfuse's span processor once tracing is on, for the search route to flush when a search
  // ends. It is a global because Next.js loads this file apart from the routes, so a route that
  // imported it would get a second copy of the module, where nothing was ever registered.
  var langfuseSpanProcessor: LangfuseSpanProcessor | undefined;
}

// Switches tracing on when both Langfuse keys are set (docs/providers.md). Without them nothing
// is registered, and every observation the search creates is a no-op.
export async function register() {
  // Next.js calls register in every runtime, and the tracer provider runs on Node.js only.
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY) {
    const { LangfuseSpanProcessor } = await import("@langfuse/otel");
    const { NodeTracerProvider } = await import("@opentelemetry/sdk-trace-node");
    globalThis.langfuseSpanProcessor = new LangfuseSpanProcessor();
    new NodeTracerProvider({ spanProcessors: [globalThis.langfuseSpanProcessor] }).register();
  }
}
