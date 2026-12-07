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

Thought signatures: Claude read the installed @google/genai types to confirm the field name and where it arrives (Part.thoughtSignature on each functionCall part), then replaced response.text/response.functionCalls with hand-written part reading so the token survives into data/cases/*.json and back out. I checked the fix by mutation: removing either half of it makes tests/gemini.test.ts fail. Error handling: I widened the engine to treat ANY provider error as an AI failure - a 400 classifies as "other" and used to escape as raw JSON into the chat - knowing the cost is that a bug of ours in the same block now reads as an AI outage in the customer reply, which is why the run log keeps the error name, message and stack.

Send feedback: Claude added an optimistic echo of the customer's own message plus a three-dot typing bubble, because a live test showed nothing on screen for the several seconds the model takes, which reads as a failed send. The echo is deliberately dropped only after the saved transcript arrives, so the bubble never blinks out between the two, and it carries a clock rather than the green ticks until the server has it.

New conversation: live testing showed the assistant's old replies surviving a reset, because the case file is deleted but the outbox is append-only and keyed on a case id derived from the phone number, so it is the same id again. Rather than delete from the record of what a customer was told, Claude added a per-case cursor; I asked for a count rather than a timestamp because CHS_NOW freezes the clock and several entries can share one.

Captions: a live test showed that typing a sentence and attaching a photo sent only the photo and left the words in the composer, so the customer's message was silently lost. Rather than fix that in the UI alone, Claude added an optional caption to the voice and image InboundMessage - one WhatsApp message carries both - because the caption is where the language signal lives (a photo has none) and is often the only usable sentence. My call on the half-case: when the file cannot be read but a caption came with it, the message is answered normally and the model is told the file failed, instead of replying only with the fixed "I could not read your photo".

Live-test fix batch: eight fixes from one live run. The two I made judgement calls on: the emergency line for a non-safety P1 gets its own fixed message, because appending the existing safety text would have told a customer whose cold room is failing to switch it off at the isolator; and "New conversation" now allocates a new case id rather than deleting the old case, because a dispatcher may already be working on that ticket. Claude wrote the keyword table for "customer describes equipment we have no record of" and I kept it deliberately dumb - it only has to answer "obviously not one of theirs", and a wrong guess costs one extra question on a call-back that is happening anyway. Every new behaviour was mutation-tested: removing the revision pass, the fixed-question net, the P1 rule or the mismatch note each makes a named test fail.

Small fix batch: the friendly confirmation date is built at midday UTC and named by Intl in Asia/Dubai, so the +04 offset is never written down anywhere - the dispatcher types a Dubai wall clock and the times pass through untouched. I kept the stored confirmed_visit in machine form and made only the customer-facing sentence readable, so sorting and the digit check on translations still work on an unambiguous value. The vague-timing guardrail was the risky one: "soon" is a common word, so I checked it against every fixed message in all four languages before keeping it, and the Arabic rule matches "فورا" rather than the bare root "فور" because our own outside-hours note contains "فور فتح".

Dispatcher drawer: the ticket detail moved into a right-side slide-over at 70% rather than the 50% of the admin UI it was modelled on, because this panel carries the summary, the customer record and the approval form side by side and the two columns are unreadable at half a screen. I had Claude verify it in headless Chrome over the devtools protocol rather than by eye: the measured width is 1120/1600px, the panel is full height and flush right, and Escape, the backdrop and the X each close it and restore the page scroll.

Requested time vs deadline: I had Claude trace the data path before touching anything, and it is already structurally correct - customer_requested_time is filled from state.facts.requestedTimeVerbatim, which only tools.ts writes from update_case, and the ticket model has no such field in its schema. So the S1 regression was the conversation model's judgement on one run, not a leak, and the fix is prompt work plus a test that pins the invariant. The prompt now gives the decision as one question ("is the customer asking US to come?") with request and non-request examples in all four languages, because the abstract rule had been there since the start and still lost a coin flip between two runs.
- Chat composer: single-line input replaced with an auto-growing textarea (Enter sends, Shift+Enter newline, caps at ~6 lines then scrolls); measured in headless Chrome over CDP.
- Chat bubbles: split the customer's own words (IntakeResult.customerText) from our reading of their file (originalText). The photo's English description was appearing inside the customer's own bubble; it still goes to the ticket and the internal view.
