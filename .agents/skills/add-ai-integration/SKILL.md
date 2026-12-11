---
name: add-ai-integration
description: Add a new AI provider integration to the Sentry JavaScript SDK. Use when contributing a new AI instrumentation (OpenAI, Anthropic, Vercel AI, LangChain, etc.) or modifying an existing one.
argument-hint: <provider-name>
---

# Adding a New AI Integration

Use the Sentry [gen-AI attributes](https://conventions.sentry.dev/attributes/gen_ai/) and [span ops](https://conventions.sentry.dev/ops/#gen_ai) as the authoritative conventions.

See [RFC 0153](https://github.com/getsentry/rfcs/blob/main/text/0153-decoupling-sentrys-generative-ai-conventions-from-open-telemetry.md) for Sentry's intentional differences from OpenTelemetry's gen-AI conventions.

Prefer native instrumentation interfaces where available:

1. Diagnostics channels — `integrations/vercel-ai/vercel-ai-dc-subscriber.ts`
2. Other native interfaces, such as callback hooks (`ai/langchain/`) or exporters (`ai/mastra/`).
3. Otherwise, inject channels with Orchestrion — see OpenAI, Anthropic, and Google GenAI in `integrations/` and `orchestrion/config/`.

All example paths are relative to `packages/server-utils/src/`.

When in doubt, follow the pattern of the most similar existing integration.
