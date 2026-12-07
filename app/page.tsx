import Link from "next/link";
import StatusLine from "./_components/StatusLine.tsx";

const pages = [
  {
    href: "/chat",
    title: "Chat",
    blurb: "The customer's side: WhatsApp-style, any language, voice notes and photos.",
  },
  {
    href: "/dispatcher",
    title: "Dispatcher",
    blurb: "The human step: review a ticket, then confirm a visit time or reject it.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">CHS service desk</h1>
      <p className="mt-2 text-neutral-600">
        A prototype service desk: an assistant takes the customer&apos;s message and drafts a
        ticket, and a human dispatcher is the only one who can agree a visit time. All data here is
        synthetic.
      </p>

      <StatusLine />

      <ul className="mt-6 space-y-3">
        {pages.map((page) => (
          <li key={page.href}>
            <Link
              href={page.href}
              className="block rounded-lg border border-neutral-300 bg-white p-4 hover:border-neutral-500"
            >
              <span className="font-medium">{page.title}</span>
              <span className="block text-sm text-neutral-600">{page.blurb}</span>
            </Link>
          </li>
        ))}
        {/* <li>
          <span
            aria-disabled="true"
            className="block cursor-not-allowed rounded-lg border border-dashed border-neutral-300 bg-neutral-50 p-4 text-neutral-400"
          >
            <span className="font-medium">Morning triage (Part B)</span>
            <span className="block text-sm">Coming next.</span>
          </span>
        </li> */}
      </ul>
    </main>
  );
}
