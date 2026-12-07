import { getRepo } from "@/src/core/partA/repo.ts";
import { failed, ok } from "../_lib/http.ts";

/** Phone, company and contact name only - see ContactOption in repo.ts. */
export async function GET(): Promise<Response> {
  try {
    return ok({ contacts: getRepo().listContacts() });
  } catch (error) {
    return failed(error, "Could not read the contact list");
  }
}
