import Link from "next/link";

export default function ReviewPage() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-xl font-semibold">Morning triage review</h1>
      <p className="mt-2 text-neutral-600">
        Part B is not built yet. This page will be where a human approves, edits or rejects the
        draft work orders that come out of the overnight billing checks.
      </p>
      <Link href="/" className="mt-6 inline-block text-sm text-blue-700 underline">
        Back
      </Link>
    </main>
  );
}
