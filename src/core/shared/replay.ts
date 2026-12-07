import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RecordingMissingError } from "./errors.ts";
import type { ProviderRequest, ProviderResult } from "./provider.ts";

/**
 * Record and replay provider calls so a reviewer can run the whole project
 * without an API key. The key is hashed from the request content only, not the
 * model, so switching a step to a stronger model still finds the recording and
 * reviewers are not forced to re-record everything.
 */

export interface Recording {
  recordedAt: string;
  step: string;
  key: string;
  /** Redacted: file bytes are reduced to a digest, and no credentials appear. */
  request: unknown;
  response: ProviderResult;
}

function digest(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * A stable description of what was asked. Files become a digest (so the same
 * voice note always produces the same key without ever storing the audio), and
 * the model name is deliberately left out.
 */
function describeRequest(request: ProviderRequest): unknown {
  return {
    step: request.step,
    // Changing a prompt changes the key, so an edited prompt can never be
    // answered by a recording made with the old wording.
    promptVersion: request.promptVersion ?? null,
    system: request.system ?? null,
    turns: request.turns.map((turn) => {
      if (turn.role === "tool") return { role: "tool", results: turn.results };
      if (turn.role === "model") {
        return { role: "model", text: turn.text ?? null, toolCalls: turn.toolCalls ?? [] };
      }
      return {
        role: "user",
        text: turn.text ?? null,
        files: (turn.files ?? []).map((file) => ({
          mimeType: file.mimeType,
          bytes: file.bytes.byteLength,
          sha256: digest(file.bytes),
        })),
      };
    }),
    responseSchema: request.responseSchema ?? null,
    tools: request.tools ?? null,
  };
}

export function recordingKey(request: ProviderRequest): string {
  return digest(JSON.stringify(describeRequest(request))).slice(0, 32);
}

export interface RecordingStore {
  find: (request: ProviderRequest) => Recording | null;
  save: (request: ProviderRequest, response: ProviderResult) => void;
  /** Throws a message that names the file a reviewer needs to create. */
  require: (request: ProviderRequest) => ProviderResult;
}

export function createRecordingStore(recordingsDir: string): RecordingStore {
  function fileFor(request: ProviderRequest): string {
    return path.join(recordingsDir, request.step, `${recordingKey(request)}.json`);
  }

  return {
    find(request) {
      const file = fileFor(request);
      if (!fs.existsSync(file)) return null;
      return JSON.parse(fs.readFileSync(file, "utf8")) as Recording;
    },

    save(request, response) {
      const file = fileFor(request);
      const recording: Recording = {
        recordedAt: new Date().toISOString(),
        step: request.step,
        key: recordingKey(request),
        request: describeRequest(request),
        response,
      };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(recording, null, 2)}\n`, "utf8");
    },

    require(request) {
      const found = this.find(request);
      if (found) return found.response;
      throw new RecordingMissingError(
        `No recording for step "${request.step}" in replay mode.\n` +
          `  Expected: ${fileFor(request)}\n` +
          `  Re-run the same input with LLM_MODE=record to create it.`,
      );
    },
  };
}
