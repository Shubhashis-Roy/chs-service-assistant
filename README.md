# CHS service desk — take-home (AIL-2611)

Two things in one project:

- **Part A** — a WhatsApp-style assistant that takes a customer's message (any
  language, text, voice note or photo), asks only what is missing, and creates
  an English ticket for the technicians. A human dispatcher reviews every
  ticket and is the only one who can confirm a visit time.
- **Part B** — a "morning triage" over a night of billing-meter flags: groups
  them by likely root cause, prices the money at risk, and drafts work orders
  that a human approves, edits or rejects.

All data in `sample_data/` is synthetic and was supplied with the test.

> Status: project scaffolding only. Nothing below marked _(not built yet)_ works.

## Setup

```bash
npm install
cp .env.example .env     # add your Gemini key, or set LLM_MODE=replay
npm run check:llm        # one tiny call: prints the model's reply
npm test
npm run dev              # http://localhost:3000
```

## Environment variables

| Variable | Required | What it does |
|---|---|---|
| `GEMINI_API_KEY` | unless `LLM_MODE=replay` | Google AI Studio key |
| `GEMINI_MODEL` | no (default `gemini-3.5-flash-lite`) | Model used by every step unless overridden |
| `GEMINI_FALLBACK_MODEL` | no | Tried once when a step is unavailable or out of quota |
| `MODEL_TRANSCRIBE` `MODEL_VISION` `MODEL_CHAT` `MODEL_TICKET` `MODEL_TRIAGE` | no | Per-step override, so one step can use a stronger model |
| `LLM_MODE` | no (default `live`) | `live` \| `record` \| `replay` |
| `LLM_TIMEOUT_MS` | no (default `60000`) | Per-call timeout |
| `LLM_MAX_RETRIES` | no (default `3`) | Retries for transient failures |
| `LLM_MAX_RPM` | no (default `14`) | Client-side requests/minute cap |

`record` saves every request and response under `recordings/`; `replay` serves
them back, so the project can be run without an API key or network.

```bash
LLM_MODE=record npm run llm:smoke   # creates recordings/
LLM_MODE=replay npm run llm:smoke   # same output, no network, no key
```

## Running Part A

_(not built yet)_ — `/chat` is the customer side, `/dispatcher` is the human
approval step.

## Running Part B

_(not built yet)_ — `npm run triage` will analyse a night's flags and write
draft work orders; `/review` is where a human approves or rejects them.

## Tests

```bash
npm test          # vitest, runs against src/core — no network, provider mocked
npm run typecheck
npm run lint
npm run llm:smoke # real API call: transcribes a voice note, reads a photo
```

## Design choices

- **All business logic lives in `src/core/`** with no Next.js imports, so the
  same code is used by the web app, the Part B script and the tests — and
  could be reused by a real WhatsApp webhook later.
- **One LLM layer, one provider file.** Everything calls `llm.ts`, which speaks
  in plain types (`ChatTurn`, `LlmFile`, `ToolDeclaration`). Only `gemini.ts`
  imports the SDK, so the provider is swappable and recordings are not tied to
  one SDK's object shapes.
- **Stateless `models.generateContent`, not the stateful Interactions API.** We
  keep the conversation ourselves, so a request fully describes itself. That is
  what makes record/replay and the run log possible, and keeps conversation
  history on disk here rather than on Google's servers.
- **The model never executes anything.** Tools are passed as declarations only,
  with the SDK's automatic function calling explicitly disabled; our code runs
  the tool and feeds the result back.
- **Structured output is validated, never trusted.** JSON Schema goes to the
  model *and* to Ajv. A response that fails validation is retried once with the
  validation error quoted back; if that fails too it raises
  `LLMInvalidOutputError` and the output is discarded.
- **Retry only what retrying can fix.** A per-minute 429, a 5xx or a network
  blip backs off and retries (honouring the provider's `retryDelay` hint). A
  daily-quota 429 fails immediately as `LLMQuotaError`, because it will not
  clear until midnight Pacific. A client-side rate limiter keeps us under the
  free tier's 15 requests/minute.
- **Per-step model selection** (`transcribe`, `vision`, `chat`, `ticket`,
  `triage`) so one step can be moved to a stronger model from `.env` alone. The
  recording key deliberately excludes the model, so switching models does not
  invalidate recordings.
- **Guardrails are enforced in code**, not only in the prompt: every outgoing
  customer message passes a checker before it is shown.
- **Part B does its arithmetic, grouping and IDs in plain TypeScript.** The LLM
  only writes the explanation and the work-order wording, and every meter ID
  and number it produces is validated against the data.
- **Storage is plain JSON files** under `data/`; logs are one JSONL file per
  run under `logs/`, one line per LLM call (step, model, mode, duration, token
  usage, retries, outcome). No database. No secrets or file bytes in either.
- `sample_data/` is a copy of the supplied pack
  (`../AIL-2611_takehome_candidate_pack/sample_data/`, left untouched as
  the original).

## What is mocked

_(to fill in)_ — the real WhatsApp Business API, outbound messaging, and any
"sending" of work orders.

## Known limits

_(to fill in)_

## AI-use notes

_(to fill in — tools used, what the AI wrote, what I checked and changed)_
