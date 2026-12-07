import { getConfig } from "@/src/core/shared/config.ts";
import { createCaseStore } from "@/src/core/partA/caseState.ts";
import { createConversations } from "@/src/core/partA/conversations.ts";
import { withCaseLock } from "@/src/core/partA/caseLock.ts";
import { handleInbound } from "@/src/core/partA/engine.ts";
import { fallbackMessage } from "@/src/core/partA/fallbacks.ts";
import type { InboundMessage } from "@/src/core/partA/intake.ts";
import { DEFAULT_LANGUAGE } from "@/src/core/partA/language.ts";
import { normalisePhone } from "@/src/core/partA/repo.ts";
import { readSampleFile, saveUpload } from "@/src/core/partA/uploads.ts";
import { badRequest, failedPrivately, ok } from "../../_lib/http.ts";

/**
 * One customer message. The route only turns a multipart form into the
 * InboundMessage the engine expects; every rule about what happens next -
 * size limits, verification, guardrails, the ticket - is in src/core.
 */
export async function POST(request: Request): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return badRequest("Expected a multipart form");
  }

  const phoneRaw = form.get("phone");
  if (typeof phoneRaw !== "string" || !phoneRaw.trim()) {
    return badRequest(`"phone" is required`);
  }
  const phone = normalisePhone(phoneRaw);
  const caseId = createConversations(getConfig()).current(phone);

  const kindRaw = form.get("kind");
  const kind = kindRaw === "voice" || kindRaw === "image" ? kindRaw : "text";

  let message: InboundMessage;
  try {
    message = await buildMessage(form, kind, caseId);
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "Could not read the message");
  }

  try {
    // Serialised per case so a double-clicked send cannot overwrite state.
    const result = await withCaseLock(caseId, () => handleInbound(caseId, phone, message));
    return ok({
      replies: result.replies,
      ticketId: result.envelope?.ticket_id ?? null,
      status: result.envelope?.ticket.status ?? null,
      guardrailBlocks: result.guardrailBlocks,
    });
  } catch (error) {
    // The engine already answers an LLM failure with a fixed message, so
    // reaching here means something lower down broke (the disk, usually).
    // The customer still gets words written for them, never the error.
    return failedPrivately(error, fallbackMessage("ai_unavailable", replyLanguageFor(caseId)));
  }
}

/** So the apology is in the language we have been using with this customer. */
function replyLanguageFor(caseId: string): string {
  try {
    return createCaseStore(getConfig()).load(caseId)?.replyLanguage ?? DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

async function buildMessage(
  form: FormData,
  kind: "text" | "voice" | "image",
  caseId: string,
): Promise<InboundMessage> {
  if (kind === "text") {
    const text = form.get("text");
    // An empty message is not rejected here: core answers it with a fixed
    // message, and that path is worth exercising from the UI.
    return { type: "text", text: typeof text === "string" ? text : "" };
  }

  // The words typed next to the attachment. One WhatsApp message, not two.
  const captionRaw = form.get("text");
  const caption = typeof captionRaw === "string" && captionRaw.trim() ? captionRaw : undefined;

  const sample = form.get("sample");
  if (typeof sample === "string" && sample.trim()) {
    const found = readSampleFile(sample.trim());
    if (!found) throw new Error(`No sample file called "${sample}"`);
    // Copied into the case's own folder, so every attachment has one home.
    const stored = saveUpload(caseId, found.name, found.bytes);
    return { type: kind, fileName: stored, bytes: found.bytes, ...(caption ? { caption } : {}) };
  }

  const upload = form.get("file");
  if (!(upload instanceof File)) throw new Error(`A ${kind} message needs a file`);

  const bytes = new Uint8Array(await upload.arrayBuffer());
  const stored = saveUpload(caseId, upload.name || `attachment-${kind}`, bytes);
  return { type: kind, fileName: stored, bytes, ...(caption ? { caption } : {}) };
}
