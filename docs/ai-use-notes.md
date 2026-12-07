# AI-use notes

Working notes for the write-up's AI-use declaration: what the AI wrote, what I
checked, and the assumptions it made along the way. One entry per phase.

## Part A, phase 1 — data, state, tools, language, hours
Written by AI: `src/core/partA/repo.ts`, `caseState.ts`, `tools.ts`,
`language.ts`, `hours.ts`, plus `tests/repo.test.ts`, `tests/language.test.ts`,
`tests/hours.test.ts`, `tests/tools.test.ts`.
Assumptions made: a number matching a contact whose `authorised` is not `true`
is treated exactly like a stranger, and the customer record is not returned at
all in that case (so there is nothing to leak); `normaliseSerial` keeps dashes
for readability but matching ignores them; the desk is closed at exactly 17:00;
an unintelligible voice note with no other signal is answered in the customer
record's `language_preference`.
Added to shared, with reason: `CHS_NOW` in `src/core/shared/config.ts`, because
the Dubai time sits inside the conversation prompt and therefore inside the
record/replay key — without a frozen clock no recording can ever replay.

## Part A, phase 2 — guardrails, safety, fixed messages
Written by AI: `guardrails.ts`, `safety.ts`, `fallbacks.ts`, and their tests.
Assumptions made: the scanner checks every language's patterns at once rather
than only the declared reply language, because the model sometimes answers in a
different language than asked; strings the customer used themselves are removed
from the "other customer" check, so echoing a name they just typed is not
flagged; the Arabic, Hindi and Urdu fixed messages are AI-drafted and still need
a native speaker's check (noted in the file).
One thing the AI got wrong that I caught: the first draft of the Hindi
closed-desk message used "अभी", which its own guardrail blocks as an immediacy
word — the fixed messages now have a test that scans all of them.
Prompt edit: added a rule to `CONVERSATION_PROMPT` telling the model to say
"your requested time" instead of repeating the time, so the scanner can stay
strict without fighting the prompt.

## Part A, phase 3 — intake and conversation engine
Written by AI: `intake.ts`, `engine.ts`, `llmFactory.ts`, `tests/engine.test.ts`.
Assumptions made: the chat model is given text only — a transcript and a
description of what the photo shows — never the raw bytes, which keeps later
turns cheap and the replay key stable; a serial read from a photo is never
trusted until `find_machine` confirms it; the closed-desk note is sent once per
case, not on every reply; the per-case run log shares one process-wide rate
limiter and recording store.
Not verified: whether Gemini requires `thoughtSignature` to be echoed back on
multi-round tool calls. No live two-round call has been made yet; if a 400
appears, `gemini.ts` will need to carry it.

## Part A, phase 4 — ticket, queue, dispatcher, outbox
Written by AI: `ticket.ts`, `queue.ts`, `dispatcher.ts`, `outbox.ts`, and their
tests.
Assumptions made: the ticket id lives on the queue envelope, not in the ticket,
because `ticket_schema.json` has no id field; `contract_level_on_record` is only
filled when the machine is confirmed to belong to this customer, so another
customer's contract level cannot be copied across; every row in
`open_tickets.json` counts as open; a ticket a dispatcher has already approved
or rejected is not overwritten by later conversation.

## Part A, phase 5 — scenario runner and recordings
Written by AI: `scripts/scenarios.ts`, `scenarios/answers.json` skeleton,
README "Running Part A", `.gitignore` change so `recordings/` is committed.
Assumptions made: scripted follow-up answers are fed while the ticket is still
`needs_info`, capped at six, so a runaway conversation cannot loop; the runner
refuses to run in record or replay mode without `CHS_NOW`.
Deliberately not done: the answers file is empty, because the content of the
Hindi and Arabic voice notes is not known yet and inventing answers would make
the demo prove nothing.

## Part A, input-gap pass — closing the unexpected-input holes
Written by AI: empty/oversize/too-long/stalled-conversation guards in
`intake.ts` and `engine.ts`, three new fixed messages, an off-topic and
gibberish section in `CONVERSATION_PROMPT`, "music" added to the transcribe
unclear rule, 14 more tests. First full run of `typecheck`, `lint` and `test`.
Things the AI got wrong that the tests caught: the guardrail's generic
"letters-dash-digits" ticket-reference mask was eating machine serials, so the
other-customer check could never see one; Arabic and Devanagari have no `\b` in
JavaScript regular expressions, so "free" (مفت) was matching inside "switch"
(مفتاح) and failing our own Arabic safety message; "Technician Rashid" slipped
past a case-sensitive role pattern; "between 10am" did not match because of a
trailing word boundary; and a new case defaulted to English, which masked the
customer record's language on an unintelligible first voice note.
Assumption made: the conversation cap is 12 customer turns, and at that point
the ticket keeps whatever summary it already had rather than being rebuilt.

Web UI (Part A): Claude wrote the two pages and the eleven route handlers, and I kept the app layer thin by hand - the only core additions were plumbing (an inbox on the case for the transcript, an in-memory per-case lock, upload and sample-file readers, a contact list, a queue sort, a queue remove, and the guardrail blocks on the engine result). Claude also proposed the first version of both pages with `useEffect` fetching straight into `setState`, which Next 16's React lint rejects; I moved the fetches to promise chains and the on-change reset into the event handler instead of disabling the rule.

Chat styling: Claude restyled /chat as a phone-width messaging column (bar, beige canvas, green outgoing bubbles with CSS tails, ticks, times, paperclip menu) with no change to the API routes or src/core, and I had it prove the result by driving headless Chrome over the devtools protocol: that screenshot pass is also how the dev overlay's one issue on the home page was identified as a 404 for /favicon.ico.
