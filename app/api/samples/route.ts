import { listSampleFiles } from "@/src/core/partA/uploads.ts";
import { failed, ok } from "../_lib/http.ts";

export async function GET(): Promise<Response> {
  try {
    return ok({ samples: listSampleFiles() });
  } catch (error) {
    return failed(error, "Could not list the sample files");
  }
}
