/**
 * The smallest templating that does the job: {{name}} substitution, and it
 * fails loudly. A prompt that silently ships a literal "{{emergency_line}}"
 * to a customer, or quietly drops a value because the name was misspelled,
 * is worse than a crash during development.
 */

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

export function placeholdersIn(template: string): string[] {
  return [...new Set(Array.from(template.matchAll(PLACEHOLDER), (match) => match[1]!))];
}

export function render(template: string, values: Record<string, string>): string {
  const expected = new Set(placeholdersIn(template));
  const provided = Object.keys(values);

  const unknown = provided.filter((name) => !expected.has(name));
  if (unknown.length > 0) {
    throw new TemplateError(
      `No such placeholder in this template: ${unknown.join(", ")}. ` +
        `It has: ${[...expected].join(", ") || "(none)"}`,
    );
  }

  const missing = [...expected].filter(
    (name) => values[name] === undefined || values[name] === "",
  );
  if (missing.length > 0) {
    throw new TemplateError(`Missing a value for placeholder: ${missing.join(", ")}`);
  }

  const rendered = template.replace(PLACEHOLDER, (_match, name: string) => values[name]!);

  // Belt and braces: a value containing "{{" would slip past the checks above.
  if (rendered.includes("{{")) {
    throw new TemplateError("Rendered prompt still contains a placeholder");
  }
  return rendered;
}
