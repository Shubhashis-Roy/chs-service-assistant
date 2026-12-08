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

> Status: Part A core logic is built (conversation, tools, guardrails, ticket,
> queue, dispatcher, scenario runner). The web pages and Part B are not.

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
| `CHS_NOW` | only for `record`/`replay` | Freezes "now" (ISO 8601), e.g. `2026-12-07T09:30:00+04:00` |

`record` saves every request and response under `recordings/`; `replay` serves
them back, so the project can be run without an API key or network.

```bash
LLM_MODE=record npm run llm:smoke   # creates recordings/
LLM_MODE=replay npm run llm:smoke   # same output, no network, no key
```

## Running Part A

The scenario runner drives whole conversations the way a reviewer would.

```bash
# live, against the API, on the seven supplied scenarios
npm run scenarios

# one scenario only, and type the customer's follow-up answers yourself
npm run scenarios -- --only S3 --interactive

# any other file with the same shape works - nothing is hard-coded
npm run scenarios -- path/to/your_scenarios.json
```

It prints every assistant reply, the final ticket JSON, and the run log path.

Follow-up answers can be scripted in `scenarios/answers.json`
(`{"S2": ["answer 1", "answer 2"]}`). The file ships with empty arrays on
purpose: the answers depend on what the voice notes actually say, so they are
for you to fill in rather than for the repo to guess.

### Without an API key (replay)

`recordings/` is committed, so the whole of Part A runs with no key and no
network. `now` is part of the conversation prompt and therefore part of the
recording key, so record and replay both need the clock pinned to the same
instant:

```bash
# record once, with a key
CHS_NOW=2026-12-07T09:30:00+04:00 LLM_MODE=record npm run scenarios

# replay, no key, no network
CHS_NOW=2026-12-07T09:30:00+04:00 LLM_MODE=replay npm run scenarios
```

### The dispatcher step

Tickets land in `data/queue.json` as `pending`. Only
`src/core/partA/dispatcher.ts` may confirm a visit time to a customer:
`approveVisit(ticketId, { date, windowFrom, windowTo, dispatcherName })`,
and an unverified customer needs `calledBackToVerify: true` first. Every
message a customer receives is appended to `data/outbox.jsonl` with its
source (`assistant` or `dispatcher`).

### The web app

```bash
npm run dev     # http://localhost:3000
```

- **`/chat`** is the customer side, standing in for WhatsApp. Pick a sender
  from the register or type a number that is not on it, then send text, a
  voice note or a photo (your own file, or one of the supplied samples from
  the **Sample files** dropdown). Replies appear as they would on a phone, in
  the customer's language. **Show internal view** opens the side panel a
  reviewer wants: case id, verification, reply language, turn count, ticket
  status, guardrail blocks, the ticket JSON and the run log path. The customer
  side of the page never shows contract level, warranty or any other
  customer's data. The page polls every three seconds, so a confirmation sent
  from the dispatcher page appears in the chat without a reload.
- **`/dispatcher`** is the human review step. The queue is sorted worst first
  (escalated, then P1 to P4, then newest of equals), with escalated and safety
  rows highlighted. Opening a ticket shows the summary, symptoms, error codes,
  machine and how it was matched, what is still missing, the customer's
  requested time **verbatim** (requested, not agreed), the contract level
  marked dispatcher-only, attachments with their transcripts, the original
  messages and the raw JSON. Approving asks for a date, a window, your name,
  and — for an unverified number — the "I called the customer back" tick,
  then shows exactly what was sent to the customer and whether the
  translation or the English version was used. Rejecting needs a reason and
  sends the customer nothing.

Uploads are copied to `data/uploads/<caseId>/` so a ticket's
`attachments[].file` points at something a reviewer can open. Both pages are
thin: every route handler under `app/api/` parses the request, calls
`src/core/partA`, and returns JSON.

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

## Assumptions

Decisions the brief left open, made here and enforced in code:

- **Who gets the emergency line.** A safety case always gets it, in every
  reply, whatever the hour. Any **P1** also gets it **while the desk is
  closed** — by our own urgency definition a P1 is "stock or life at risk",
  and with the desk shut there is otherwise nobody that customer can reach
  until it opens. **P2–P4 never get it**: a line everybody is given is a line
  nobody answers. A non-safety P1 gets the number *without* the "switch the
  equipment off at the isolator" advice, because switching a failing cold
  room off would destroy the very stock the P1 is about.
  (`needsEmergencyLine` in `src/core/partA/safety.ts`.)
- **Desk hours are code's to mention, not the model's.** The conversation
  prompt forbids mentioning whether the desk is open, and the engine appends
  one fixed note to the same message. Both saying it produced it twice.
- **"New conversation" starts a new case, it does not erase one.** The old
  case file, its outbox entries and its ticket all stay: the dispatcher may
  already be working on that ticket. (`src/core/partA/conversations.ts`.)
- **The machine is code's to decide, not the model's.** The conversation
  model only reports where a serial came from; `decideMatch` in
  `src/core/partA/tools.ts` checks that claim against the case. "Confirmed by
  the customer" needs the serial in the customer's own words, or an answer to
  a choice we recorded having offered them; "matched from photo" needs a
  nameplate read on this case. Two machines that both fit what they described
  leave the machine unknown, the case in `needs_info`, and the reply asking
  which one - by type and location, never by serial.
- **An unverified sender is asked for different things.** Their machine can
  never be matched to the register - that is the policy, not a gap - so
  requiring a serial would be a loop with no exit. They are asked for a name,
  company, site, the fault, and a description of the machine (type and
  location); the ticket can then complete as `pending_dispatcher_review` with
  `customer_verified: false`, and the dispatcher still has to call them back
  before any visit is booked.
- **A reply must ask for what is still missing.** "What is missing" is
  computed by code, shown to the model, and checked after it answers.

## What is mocked

- **WhatsApp itself.** Messages go in and out through `handleInbound` and
  `data/outbox.jsonl` instead of the WhatsApp Business API. Nothing is
  actually delivered to a phone.
- **The customer, machine and ticket registers** are the supplied JSON files,
  read-only, instead of a database.
- **Outbound messaging** for dispatcher confirmations: the message is written
  to the outbox, not sent.

## Known limits

_(to fill in)_

## AI-use notes

_(to fill in — tools used, what the AI wrote, what I checked and changed)_
