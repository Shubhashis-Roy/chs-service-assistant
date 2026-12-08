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
- FIX G (acknowledge a requested time): the conversation prompt already required it, so the fix was in code - replyProblems asks the model for it, and a fixed sentence from fallbacks.ts is appended when the reply still lacks it. Detected with the existing mentionsRequestedTime, so an acknowledgement the model wrote itself is left alone.
- FIX H (original_messages): intake stops putting vision descriptions and transcription notes into the ticket's record of what the customer said. Voice transcripts stay, marked [voice note]; descriptions go only to attachments[].description_en. The safety scan reads the description explicitly so nothing was lost there.
- FIX I (machine confirmation): the model now only reports where a serial came from; code decides machine_match. confirmed_by_customer needs the serial in the customer's own words, or an answer to a choice we recorded offering. matched_from_photo needs a vision read on this case (CaseAttachment.serialRead). One fitting machine is inferred and asked about; two or more leave it unknown and the reply names them by type and location, never serial.
- FIX J (unverified senders): computeMissingInfo now branches on verification. An unverified sender can never have their machine matched to the register, so a serial is optional for them and a stated description is enough; the ticket completes and the call-back policy still blocks approval.
- FIX K (no "logged" while incomplete): claimsRequestIsLogged in guardrails.ts, fed to the one rewrite as a problem, and the reply replaced outright by the fixed question if the model keeps the claim. Appending a question after "your request is logged" would have left the contradiction standing.
- S4 regression, read from logs/case-971500000105.jsonl: the photo match was fine (machine_confirmed true, matched_from_photo). The model simply omitted symptoms on that turn, and step 7 gated ticket creation on symptoms, so no ticket existed; the fixed question was hard-coded to ask for a serial regardless of what was missing. Fixed both: hasSomethingToReport opens a ticket on any reported fault, and fixedQuestion picks the question from the missing list.
- FIX L: machine_description was already a tool field; added the prompt instruction, a machine_description_en output on the ticket step, and supportedDescription - a word-overlap check against the customer's own messages before a model-written description is stored on the case.
- FIX M: a finished case has to sound finished. acknowledgesTheTicket requires a "logged" claim, plus the call-back promise for an unverified sender, whose ticket our own policy will not let a dispatcher book without one. Asked of the model once, then replaced by the fixed text. Also: unverified senders are never asked for a serial (asksForSerial), at most two questions per message (countQuestions), identity before machine in the fixed-question order, and safe_generic_ack now says "confirm the details" rather than promising a visit.
- FIX N: both prompts now carry the policy's urgency table verbatim, examples included, with the P2 line spelled out for a tripped production compressor. Code side: the urgency on the ticket is the one the conversation recorded (facts win over the ticket model's re-grade), so the reply and the ticket can no longer disagree about whether something is an emergency.
- FIX O: machineProvenanceNote replaces the blanket "NOT confirmed" note. A photo match reads "Machine identified from the customer's photo (serial X)"; only a records-inferred machine asks for a call-back; no internal enum names reach the dispatcher, in that note or in the tool's rejection note.
- Dispatcher queue: newest first within each urgency group (urgency still outranks age), at the user's request.
- FIX P: an English-only check on the assembled ticket, not just the model's draft - a symptom the conversation recorded via update_case reaches that field without the ticket model touching it. One rewrite with the offending fields named, then the offending text is dropped rather than guessed at: nothing is translated in code. The quoted customer_requested_time is the deliberate exception, because translating a time is how a visit gets missed.
- FIX Q: a voice note's transcript is our reading of audio, so it stays off the customer's own chat bubble - the recording is replayed instead, and only a caption typed beside it is shown as their words. The transcript still reaches the ticket (marked "[voice note]") and the internal view, where its author is clear.
- FIX R: "quickly", "asap", "jaldi", "فوراً" tell us how urgent it is, not when they want us. namesATime (clock time, part of day, or day reference, digits normalised first) gates requested_time in update_case; a speed word is refused with a warning that sends it to urgency_reason, plus a dispatcher note that they asked for an urgent visit without naming a time. Prompt and schema description say the same thing.
- FIX S: a serial the model admits it inferred is dropped when more than one of the customer's machines fits what they described - two cold rooms and "the cold room compressor" is not a choice. A serial it claims came from a photo or from the customer is kept and marked unconfirmed instead, because hiding its mistake helps nobody. findDuplicate now fires only on confirmed_by_customer or matched_from_photo: a duplicate flag off a guess gets a second, real fault closed.
- FIX T: the transcribe prompt names the script per language (Hindi → Devanagari, Urdu → Urdu script, Arabic → Arabic) with a counter-example for each; a romanised transcript is unreadable to the technician who speaks the language. The reply language survives a model that ignores it, because resolveReplyLanguage falls back to the reported language code when the script carries no signal.
- Composer: attaching a file left the cursor on the hidden file input the picker was opened from, where Enter re-opens the file dialog - so a customer who attached a photo or a voice note and pressed Enter saw nothing happen. attach() now returns focus to the message box, and the file inputs clear their value so the same file can be picked twice. Verified in Chrome over CDP with /api/chat/message intercepted (no model calls): with the fix all three paths post, without it the two that never touched the text box post nothing.
- FIX V1: "आपकी जानकारी सर्विस टीम को भेज दी गई है" is the same promise as "logged" and the claims-logged rule did not know it. The phrase table now covers sent/forwarded/noted in all four languages, so an incomplete case replaces that reply with the question instead of appending to it. Our own fallback wording was checked against the new phrases first - "भेजने के लिए" in the confirm-machine question is not a claim.
- FIX V2: the machine question is built in the reply's language. English names the type and where it is; any other language names the location alone and the question supplies the word for "unit" ("Chamber 1 वाली यूनिट"), because "the Cold-room condensing unit at Chamber 1" dropped into a Hindi sentence is our filing system talking. Nothing is translated in code: the location stays as the register writes it. The conversation prompt carries the same rule, since the model writes the question on the good path.
- FIX V3: the ticket model is now given the desk's computed missing_info and site_known instead of guessing what is open; the prompt says that list is the authority. It had been writing "the machine and site need to be verified" on a ticket whose site_id was filled in.
- FIX U1: what update_case refused, and why, now goes to the run log (tool_claim_refused) instead of onto the case. It was reaching notes_for_dispatcher through state.notes, where "the assistant offered PAC-SF-3310 as chosen by the customer from a list, but the customer was not asked" sat on a ticket that said confirmed_by_customer - our machinery described to a dispatcher, and still there after the customer had since confirmed the machine. find_machine's note about another customer's serial and narrowMachine's inference moved the same way.
- FIX U2: the ticket prompt now says notes_for_dispatcher is written from the case as it is now, carries nothing over from an earlier turn, never describes what the assistant did, never uses field or status names, says each thing once, and leaves the machine's status to the service desk.
- FIX U3: machineProvenanceNote writes one sentence per machine_match - confirmed by the customer, identified from their photo, not yet confirmed (with the location, so the dispatcher can say it on the phone), or not identified. That sentence is the only place the ticket states the machine's status.
- FIX U4: the emergency line is sent once per conversation. The case records what it was sent for (the safety wording found so far), and only a NEW safety symptom changes that signature and earns it again: repeating the number in every reply of a P1 reads as a fresh alarm until the customer stops reading it.
- Checked, no change needed: duplicate_of is a real ticket field set by code in assemble() from findDuplicate, and the /dispatcher Duplicate column reads that field. The live S7 run has CHS-0001 -> TCK-24066. Added the end-to-end test it was missing.
- PART B STEP 1 (core triage, no LLM): `src/core/partB/` reads one night's six files, merges a meter's several flag rows into one case headed by the worst and most specific rule (R3>R2>R1, T2 over the E5/F2 it causes, E1 over E3), links meters by gateway / install batch / identical anomaly / first-flagged night and takes connected components, prices each meter once from its primary rule, and drafts a template work order per group. All arithmetic is code: the rule table from Appendix 1 and the tariff file are the only sources of a cause, an owner or a figure, so Step 2's model can only write prose around numbers it did not produce. `cannot_tell` is a real answer, not a gap - a T2 meter that read a normal temperature difference for weeks before the flag contradicts "sensors swapped at installation", and the report says so rather than picking a cause. Urgency is scored in code from AED/night, reach and severity, which is why a building-wide T3 worth AED 0 still comes out as "today". Proven by tests/partB-money.test.ts, tests/partB-grouping.test.ts and tests/partB-triage.test.ts (35 tests); all five mutants tried - duplicate meter rows, no catch-up allowance, E4 flipped to too_low, T3 priced as held, gateway link removed - were caught by the named test.
- PART B STEP 1 FIXES: (1) grouping now partitions on what the flag costs and which arm of its rule it fell down (`outcomeKey` = direction + sub-cause) before the link rules run, so a U1 that caught up after missed nights can never share a work order with a U1 nobody can explain - one draft cannot say "hold the bill" and "the bill is fine" at once, and a reviewer approving it would be approving two decisions. A catch-up now produces no work order at all: `requiresAction: false` sends it to `infoNotes` as "Bill OK, no action", so nobody chases it and nobody is dispatched. Timing alone no longer links flags that are new tonight (`nights_in_a_row` 1): every fresh flag carries tonight's date, so sharing it is not evidence - it was inventing a three-meter F1 "shared cause" in Block A out of nothing but the date. (2) `installationEvidence` on the rule table generalises the T2 check: when a rule blames how the meter was fitted (T2 crossed sensors, F1 fitted backwards, E1 sensors never wired) but the meter measured correctly for 3+ nights before the flag, confidence drops to cannot_tell and the reason names the contradiction. F1 is checked against flow history, T2/E1 against temperature history, so the evidence matches the claim being ruled out. All four F1 meters ran forwards for 12-13 nights first. (3) the headline is now three separate figures - bill held, bill too low, bill too high - plus the count of no-bill-effect jobs; nothing adds revenue we cannot bill yet to money we may owe back. (4) "if billed unchecked" is its own column in the CLI table, its own bullet on an R1/R2/R3 work order, and a report total (AED -13,140.55 tonight: the raw figures would bill as credits). Proven by tests/partB-assess.test.ts plus new cases in partB-grouping and partB-triage (364 tests); six mutants tried - timing guard removed, outcome dropped from the bucket key, catch-up made actionable, F1 unmarked as an installation fault, F1 checked against the wrong history, directions summed into one - all caught.
- PART B STEP 2 (the AI writing layer, mocked in tests): the model is given a fact packet per group (`src/core/partB/facts.ts`) built from the finished Step 1 report and nothing else, and is asked only for prose - `cause_text` and a work order's title, checks and why-it-matters, plus one paragraph for the night. The schema has no field for the owner, the urgency, the confidence, the meter list or any AED figure, so the model cannot change a decision or a number even by accident; code fills those around the text. Every answer goes through `textCheck.ts` before it is used: every identifier, rule code and figure in the text has to be traceable to that group's packet (7800.5, 7,800.50 and AED 7,800.50 are the same figure; AED 9,000 is an invention), stated counts have to match the packet's counts, a building that is not this job's is rejected, and when the code's confidence is cannot_tell the text may not promise a cause and must say we cannot tell from this data. A failed check gets one correction attempt listing the exact problems, then the job keeps its Step 1 template - as does any job whose call errors, runs out of quota or has no recording in replay mode, which is why `LLM_MODE=replay GEMINI_API_KEY= npm run triage` completes with 0 of 34 AI and 34 templates instead of crashing. Groups go up 15 to a call through the existing rate-limited client, Part B carries its own `PROMPT_VERSION` (so re-wording a work order does not invalidate Part A's recordings), and `--no-ai` skips the pass entirely. A rejected draft is never quoted in summary.md: an invented figure printed under a work order reads exactly like a real one, so the detail stays in triage.json and the run log. Proven by tests/partB-ai.test.ts (11 tests, all with a scripted provider - no real call); eight mutants tried - identifier check removed, number check removed, certainty check removed, no correction retry, batch error rethrown, batching disabled, AI text not marked as AI, rejected figure quoted into the summary - all caught.
