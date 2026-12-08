/**
 * A small CSV reader. The night's files quote any field containing a comma
 * (the flag messages do), so splitting on "," would corrupt them; and adding a
 * CSV dependency for six files is not worth it.
 */

export class CsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvError";
  }
}

export interface CsvTable {
  header: string[];
  rows: Record<string, string>[];
}

function splitRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === undefined) break;

    if (quoted) {
      if (ch === '"') {
        // "" inside a quoted field is one literal quote.
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell === "") {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else if (ch !== "\r") {
      cell += ch;
    }
  }

  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * Parse a CSV and check that `required` columns are present, so that a file
 * with the wrong shape fails here with a readable message rather than
 * producing a report full of NaN.
 */
export function parseCsv(text: string, label: string, required: string[]): CsvTable {
  const raw = splitRows(text).filter((row) => row.some((cell) => cell.trim() !== ""));
  const header = raw.shift();
  if (!header) throw new CsvError(`${label} is empty`);

  const trimmed = header.map((h) => h.trim());
  const missing = required.filter((name) => !trimmed.includes(name));
  if (missing.length > 0) {
    throw new CsvError(`${label} is missing column(s): ${missing.join(", ")}`);
  }

  const rows = raw.map((cells, index) => {
    if (cells.length !== trimmed.length) {
      throw new CsvError(
        `${label} line ${index + 2} has ${cells.length} fields, expected ${trimmed.length}`,
      );
    }
    const out: Record<string, string> = {};
    trimmed.forEach((name, i) => {
      out[name] = (cells[i] ?? "").trim();
    });
    return out;
  });

  return { header: trimmed, rows };
}

export function requireText(row: Record<string, string>, column: string, label: string): string {
  const value = row[column];
  if (value === undefined || value === "") {
    throw new CsvError(`${label}: ${column} is empty`);
  }
  return value;
}

/** Empty cells are a real state in these files (a meter that reported nothing). */
export function optionalNumber(row: Record<string, string>, column: string): number | null {
  const value = row[column];
  if (value === undefined || value === "") return null;
  const n = Number(value.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function requireNumber(
  row: Record<string, string>,
  column: string,
  label: string,
): number {
  const value = optionalNumber(row, column);
  if (value === null) {
    throw new CsvError(`${label}: ${column} is not a number ("${row[column] ?? ""}")`);
  }
  return value;
}
