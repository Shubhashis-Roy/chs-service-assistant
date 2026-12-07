import { readStoredFile } from "@/src/core/partA/uploads.ts";
import { badRequest, failed, notFound } from "../_lib/http.ts";

const CONTENT_TYPES: Record<string, string> = {
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** Serves an attachment the customer sent. readStoredFile does the confining. */
export async function GET(request: Request): Promise<Response> {
  try {
    const path = new URL(request.url).searchParams.get("path");
    if (!path) return badRequest(`"path" is required`);

    const file = readStoredFile(path);
    if (!file) return notFound("No such attachment");

    const extension = file.name.slice(file.name.lastIndexOf("."));
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "content-type": CONTENT_TYPES[extension.toLowerCase()] ?? "application/octet-stream",
        "content-disposition": `inline; filename="${file.name}"`,
      },
    });
  } catch (error) {
    return failed(error, "Could not read the attachment");
  }
}
