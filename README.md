# CHS service desk — take-home (AIL-2611)

**Part A** — a WhatsApp-style assistant that takes a customer's message in any
language (text, voice note or photo), asks only what is missing, and drafts an
English ticket; a human dispatcher is the only one who can confirm a visit.
**Part B** — a morning triage over a night of billing-meter flags: it groups
them by likely cause, prices the money at risk, and drafts work orders for a
human to approve, edit or reject.

All data is synthetic. `sample_data/` is the supplied pack, untouched.

## 1. Quick start (no API key)

```bash
npm install
cp .env.example .env            # then set LLM_MODE=replay; leave the key blank
npm test                        # 420 tests, both parts, provider mocked
LLM_MODE=replay npm run triage  # Part B over sample_data/partB, no network
npm run dev                     # http://localhost:3000 → /chat /dispatcher /review
```

Five commands, and that is the whole of Part B.

**Part A needs a key.** `npm run scenarios` is not in the five above because
there are no Part A recordings in this repo — only Part B's. Without a key,
Part A still runs end to end, but every reply is the fixed "I cannot process
this automatically, a colleague will follow up" message, which demonstrates
the AI-is-down path rather than the assistant. To see the real thing, put a
Gemini key in `.env`, set `LLM_MODE=live`, and run `npm run scenarios`
(section 4). To make Part A replayable for the next reader, record it once:

```bash
CHS_NOW=2026-12-07T09:30:00+04:00 LLM_MODE=record npm run scenarios
```

The home page shows which mode the server is in, the model, "now", and whether
the dispatcher desk is open.

## 2. Modes and environment

Three modes, set by `LLM_MODE`:

- **`replay`** — serves saved responses from `recordings/`. No key, no network.
  This is the mode for reviewing Part B.
- **`record`** — calls the API normally and saves every request and response to
  `recordings/`, so the run can be replayed later.
- **`live`** — calls the API. The default, so nothing records by accident.

A recording is keyed by a hash of the whole request text. Part A's conversation
prompt contains the current Dubai time, so **`CHS_NOW` must be pinned to the
same instant for a record run and its replays** — otherwise the key changes and
nothing matches. Part B's prompt has no clock in it, so its replay works without
`CHS_NOW`. Nothing enforces this; it is a habit, not a check.

Every variable in `.env.example`:

| Variable | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | — | Google AI Studio key. Required unless `LLM_MODE=replay`. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Model for every step unless overridden below. |
| `GEMINI_FALLBACK_MODEL` | `gemini-3.8-flash` in `.env.example`, none in code | Tried once when a step is unavailable or out of quota. Blank disables it. |
| `MODEL_TRANSCRIBE` | `GEMINI_MODEL` | Override for the voice-note step. |
| `MODEL_VISION` | `GEMINI_MODEL` | Override for the photo step. |
| `MODEL_CHAT` | `GEMINI_MODEL` | Override for the conversation step. |
| `MODEL_TICKET` | `GEMINI_MODEL` | Override for the ticket-drafting step. |
| `MODEL_TRIAGE` | `GEMINI_MODEL` | Override for Part B's writing step. |
| `LLM_MODE` | `live` | `live` \| `record` \| `replay`. |
| `LLM_TIMEOUT_MS` | `60000` | Per-call timeout. |
| `LLM_MAX_RETRIES` | `3` in code, `5` in `.env.example` | Backoff retries for transient failures (5 ≈ 0.5+1+2+4+8s). |
| `LLM_MAX_RPM` | `14` | Client-side cap, just under the free tier's 15/min. |
| `CHS_NOW` | real clock | Freezes "now" everywhere (desk hours, timestamps, recording keys). |

## 3. Part A: the customer side

```bash
npm run dev                                   # /chat and /dispatcher
npm run scenarios                             # the seven supplied scenarios
npm run scenarios -- --only S3 --interactive  # one scenario, you type the answers
npm run scenarios -- path/to/other.json       # any file of the same shape
```

**In the browser.** `/chat` stands in for WhatsApp. Pick a sender from the
register or type a number that is not on it, then send text, a voice note or a
photo — your own file, or one from the **Sample files** dropdown. **Show
internal view** opens the reviewer's panel: case id, verification, reply
language, turn count, ticket status, guardrail blocks, the ticket JSON and the
run log path. The customer side never shows contract level, warranty, or any
other customer's data. The page polls every three seconds, so a confirmation
sent from `/dispatcher` appears in the chat without a reload.

`/dispatcher` is the human step. The queue is worst first (escalated, then P1
to P4). A ticket shows the summary, symptoms, error codes, the machine and how
it was matched, what is still missing, the customer's requested time
**verbatim** (requested, not agreed), the contract level marked
dispatcher-only, attachments with their transcripts, and the raw JSON.
Approving asks for a date, a window, your name, and — for an unverified number
— the "I called the customer back" tick, without which `dispatcher.ts` refuses
the approval. It then shows exactly what was sent to the customer. Rejecting
needs a reason and sends the customer nothing.

**The seven scenarios** (`sample_data/partA/scenarios_visible.json`): S1
English, known customer, complete; S2 Arabic text, machine not named; S3 Hindi
voice note plus a nameplate photo; S4 Urdu text plus a controller photo, with a
requested time; S5 an unknown number, vague English; S6 a voice note that
cannot be understood; S7 an Arabic voice note from a customer whose record says
English. Scripted follow-up answers go in `scenarios/answers.json`; it ships
with empty arrays because the right answers depend on what the voice notes
actually say.

**An unknown number** is never matched to a machine in the register — that is
the policy, not a gap. The assistant asks for a name, company, site, the fault
and a description of the machine, and the ticket completes with
`customer_verified: false`. The dispatcher cannot approve it without ticking
that they called the number back.

**When the AI is down**, the customer gets a fixed, human-written message in
their language saying the details cannot be processed automatically and a
colleague will follow up. Nothing is invented, the message still goes to the
outbox, and a code-only ticket is still created so the request reaches a human:
losing a service request because a third-party API is down is not acceptable.
The same guardrail that checks the model's replies also checks these fixed
messages, so neither can promise a time, a price or a cover level.

## 4. Part B: the morning triage

```bash
LLM_MODE=replay npm run triage              # sample_data/partB
npm run triage -- --dir path/to/other/night # another night's CSVs
npm run triage -- --out somewhere/else      # write the report elsewhere
npm run triage -- --no-ai                   # templates only, no model calls
npm run triage -- --help
```

It reads `reading_flag.csv`, `readings_last14.csv`, `meters.csv`,
`buildings.csv`, `building_callouts.csv` and the tariff file from the folder,
and takes the night from the flags file. On the supplied night: 113 flag rows
across 93 meters become 34 ranked jobs plus 3 flags that need no action.

It writes `data/partB/<night>/summary.md` (what a person reads at 07:00) and
`data/partB/<night>/triage.json` (the same report with every meter, figure,
assumption and validator note kept), and one JSONL run log per run in `logs/`.
`data/` and `logs/` are gitignored, so a fresh clone has neither until you run
it.

`/review` is the human step: the night's jobs ranked, with totals kept apart
(bill held / too low / too high are three different conversations and are never
added together), filters by owner and status, and a panel per job showing the
meters, the assumptions, how the money was worked out, which sentences are
facts and which are AI wording, and the draft work order. You approve, edit
(the original is kept) or reject (a reason is required), typing your name on
the job itself. Decisions go to `data/partB/<night>/review.json` as an
append-only history; `triage.json` is never written to. Re-running the triage
keeps the decisions for jobs whose id still exists.

**Nothing is sent.** There is no send button and no route behind one.

## 5. Design choices

**Code decides, the AI writes.** In Part B every number, grouping, rule, owner,
urgency and work-order title is plain TypeScript. The model only writes the
explanation and the work-order wording, and a validator then checks every meter
id, building, unit, floor, rule code and figure in its text against the facts
it was given — tolerating `7800.5` / `7,800.50` / `AED 7,800.50`, rejecting an
invented `MTR-X9999`, and rejecting confident wording on a job whose confidence
is "cannot tell". A failed check gets one correction attempt with the problems
listed; after that the job keeps the template wording and the run carries on.
The report always says how many jobs used AI wording and how many used the
template.

**Part A's guardrails are code, not prompt text.** Every outgoing message is
checked before the customer sees it, the machine match is decided by code
against the case (the model only reports where a serial came from), and only
`dispatcher.ts` can confirm a visit time.

**Recordings are keyed by a hash of the request**, not by a sequence number, so
they survive reordering and are not tied to one SDK's object shapes. The model
is deliberately left out of the key, so switching models does not invalidate
them. They hold a sha256 of each attached file, never the bytes, and never a
key.

**One fallback model, one attempt.** When a step comes back unavailable or out
of quota, the stronger fallback model gets exactly one request — not another
full retry loop. Its free tier is 20 requests a day, and a run that spent 18 of
them on a busy-service spike is how that limit was found.

**Batches that hit a busy service are retried at the end of the run**, after
everything else and after the summary call, rather than immediately: the rest
of the run takes minutes, which is the cheapest gap to wait out a spike. A
daily-quota error is not retried, because it will not clear until midnight
Pacific.

## 6. What is mocked

- **WhatsApp itself.** Messages arrive through `handleInbound` and leave
  through `data/outbox.jsonl`. Nothing is delivered to a phone.
- **Outbound messaging** for dispatcher confirmations: the message is written
  to the outbox with its source (`assistant` or `dispatcher`), not sent.
- **No auth and no database.** State is JSON files under `data/`
  (`queue.json`, `conversations.json`, `outbox.jsonl`, `cases/`, `uploads/`,
  `partB/<night>/`). Anyone who can open the page can approve a ticket; the
  reviewer name is typed, not authenticated.

## 7. Assumptions

- **The emergency line.** A safety case always gets it. A **P1 also gets it
  while the desk is closed** — a P1 means stock or life at risk, and with the
  desk shut there is otherwise nobody to reach. P2–P4 never get it: a line
  everybody is given is a line nobody answers. A non-safety P1 gets the number
  *without* the "switch it off at the isolator" advice, because switching a
  failing cold room off would destroy the stock the P1 is about.
- **A voice note we cannot hear is not guessed at.** We say we could not hear
  it and ask again, in the language on the customer's record (there is no
  transcript to take a language from). A guess would put invented symptoms on a
  ticket.
- **An unverified sender is asked for different things** — name, company, site,
  fault and a description of the machine, never a serial, since their equipment
  cannot be in the register. The ticket completes as
  `pending_dispatcher_review` with `customer_verified: false`, and an approval
  without the call-back tick is refused — by `dispatcher.ts`, not by the form.
- **Fixed messages exist in English, Arabic, Hindi and Urdu only.** The English
  is mine; the Arabic, Hindi and Urdu were AI-drafted and **need a native
  speaker's check** before any real customer sees them. A language outside
  those four is answered in English.
- Three smaller ones, enforced in code: desk hours are mentioned by code and
  forbidden to the model (both saying it printed it twice); "new conversation"
  starts a new case and erases nothing, because the dispatcher may already be
  working on the old ticket; and what is still missing is computed by code,
  shown to the model, and checked again after it answers.

## 8. Known limits

- **No Part A recordings are committed**, so Part A cannot be reviewed without
  a key (section 1). Part B's are committed, which is why it can.
- **Part B's replay is 19 of 34 jobs with AI wording, 15 on templates.** One
  batch of 15 hit a run of 503s during the record run and was never recorded.
  It is an honest picture of a bad night, but it is not a full one. That run
  also predates the end-of-run retry, which is what would catch it today; a
  fresh `LLM_MODE=record npm run triage` would raise the number.
- **Editing code-written wording can invalidate Part B recordings.** The fact
  packet quotes sentences the code built, and the recording key hashes the
  whole request, so changing a sentence changes the key even though
  `PROMPT_VERSION` does not move. The packet should carry the facts behind a
  sentence rather than the rendered sentence.
- **The AI summary paragraph spells numbers out in words** — "ten thousand one
  hundred thirty three decimal nine five AED" — because the validator insists
  that any figure match the data and the model avoids digits to be safe. It is
  correct and it reads badly. The table under it is the one to trust.
- Smaller wording quirks in `summary.md`: no thousands separators, "1 of them
  still need action today", and a `Generated … from <path>` line that prints
  the absolute path of the machine that ran it.
- **The model's work-order title is kept but never used** (`ai_title_unused` in
  `triage.json`) so every row reads the same way. It is also not fact-checked,
  so an invented id in an unused title is recorded rather than caught.
- `CHS_NOW` is required in practice for Part A record/replay but nothing
  enforces it; a mismatch looks like "no recording found".
- Only one night of Part B data was supplied, so the ranking and the money
  model have been tested against the files in `sample_data/partB` and the unit
  tests, and never against a second real night.

## 9. Tests

```bash
npm test          # vitest, 420 tests, no network — the provider is mocked
npm run typecheck
npm run lint
npm run check:llm # one real API call: prints the model's reply
npm run llm:smoke # two real API calls: a voice note and a photo
```

One line per area: **config** (every variable, every refusal); **the LLM layer**
(retry only what retrying can fix, the daily-quota stop, the one-attempt
fallback, the rate limiter, record/replay keys, the Gemini adapter, the run
log); **intake** (text, voice, photo, unsupported files, truncation);
**language** (script beats the model's claim, Hindi vs Urdu, the record as last
resort); **safety and hours** (who gets the emergency line, when the desk is
open); **guardrails** (no time, price or cover level, in every language);
**tools and machine matching** (what counts as confirmed); **ticket** (schema,
missing info, status); **engine** (whole conversations, the AI-down path, the
stall); **conversations and queue** (a new case erases nothing); **dispatcher**
(approve needs a window and a name, an unverified number needs the call-back,
reject sends nothing) and the **dispatcher view**; **prompts**; and for Part B
**grouping**, **money**, **assessment**, **the triage end to end**, **the AI
pass** (batching, validator, correction, template fallback, end-of-run retry),
**the fact checker**, **wording**, and **review** (append-only history, no
unsigned decision, triage.json untouched).

## 10. Repo layout

```
app/                 Next.js App Router: /chat, /dispatcher, /review, /api/*
                     Thin: every route parses, calls src/core, returns JSON.
src/core/partA/      Intake, language, safety, guardrails, tools, ticket,
                     engine, queue, dispatcher. No Next.js imports.
src/core/partB/      Load, group, price, assess, rank, work orders, AI text,
                     fact checker, report, review.
src/core/shared/     Config, the LLM client, the Gemini adapter, record/replay,
                     rate limiter, run logger.
scripts/             triage.ts, scenarios.ts, check-llm.ts, llm-smoke.ts
tests/               Vitest, one file per area, provider always mocked.
sample_data/         The supplied pack, read-only.
scenarios/           answers.json for scripted follow-up answers.
recordings/          Committed. Saved API responses, keyed by request hash.
data/                Gitignored. Queue, conversations, outbox, uploads,
                     partB/<night>/{triage.json,summary.md,review.json}.
logs/                Gitignored. One JSONL per run, one line per LLM call.
docs/ai-use-notes.md What the AI wrote, what I checked, and what I changed.
```
