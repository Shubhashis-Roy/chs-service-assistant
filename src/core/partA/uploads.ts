import fs from "node:fs";
import path from "node:path";
import { getConfig, type Config } from "../shared/config.ts";

/**
 * Where a customer's attachments live once we have accepted them.
 *
 * Everything is kept under data/uploads/<caseId>/ and referred to by a path
 * relative to data/, so a ticket's attachments[].file points at a real file a
 * reviewer can open, and the web layer never has to be told a filesystem path.
 */

const UPLOADS = "uploads";

/** Anything that is not plainly a file name is dropped, not escaped. */
function safeSegment(value: string): string {
  const cleaned = path.basename(value).replace(/[^A-Za-z0-9._-]/g, "_");
  if (!cleaned || cleaned.startsWith(".")) throw new Error(`Unusable file name: "${value}"`);
  return cleaned;
}

export function saveUpload(
  caseId: string,
  fileName: string,
  bytes: Uint8Array,
  config: Config = getConfig(),
): string {
  const folder = safeSegment(caseId);
  // A stamp keeps a second copy of the same file instead of overwriting it,
  // so a conversation that sends two photos still has both on the ticket.
  const stamp = Date.now().toString(36);
  const name = `${stamp}-${safeSegment(fileName)}`;

  const directory = path.join(config.paths.data, UPLOADS, folder);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, name), bytes);

  return path.posix.join(UPLOADS, folder, name);
}

export interface StoredFile {
  bytes: Buffer;
  name: string;
}

/**
 * Resolves a path that came from a browser. It must stay inside data/uploads:
 * a request for "../../.env" has to fail, not be served.
 */
export function readStoredFile(relative: string, config: Config = getConfig()): StoredFile | null {
  const root = path.resolve(config.paths.data, UPLOADS);
  const full = path.resolve(root, relative.replace(/^uploads[/\\]/, ""));

  if (full !== root && !full.startsWith(root + path.sep)) return null;
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;

  return { bytes: fs.readFileSync(full), name: path.basename(full) };
}

export interface SampleFile {
  /** "audio" or "images", then the file name: what the picker shows. */
  label: string;
  kind: "voice" | "image";
  /** Path relative to sample_data/partA, for the message route to read. */
  file: string;
}

/**
 * The supplied voice notes and photos, listed from disk rather than written
 * out here, so a reviewer can drop in a file of their own and see it offered.
 */
export function listSampleFiles(config: Config = getConfig()): SampleFile[] {
  const base = path.join(config.paths.sampleData, "partA");
  const folders: { folder: string; kind: "voice" | "image" }[] = [
    { folder: "audio", kind: "voice" },
    { folder: "images", kind: "image" },
  ];

  const found: SampleFile[] = [];
  for (const { folder, kind } of folders) {
    const directory = path.join(base, folder);
    if (!fs.existsSync(directory)) continue;

    for (const entry of fs.readdirSync(directory).sort()) {
      if (entry.startsWith(".")) continue;
      if (!fs.statSync(path.join(directory, entry)).isFile()) continue;
      found.push({ label: `${folder}/${entry}`, kind, file: path.posix.join(folder, entry) });
    }
  }
  return found;
}

/** Reads one of the supplied sample files. Confined to sample_data/partA. */
export function readSampleFile(relative: string, config: Config = getConfig()): StoredFile | null {
  const root = path.resolve(config.paths.sampleData, "partA");
  const full = path.resolve(root, relative);

  if (!full.startsWith(root + path.sep)) return null;
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;

  return { bytes: fs.readFileSync(full), name: path.basename(full) };
}
