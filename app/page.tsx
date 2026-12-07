import Link from "next/link";

const pages = [
  { href: "/chat", title: "Chat", blurb: "WhatsApp-style customer conversation (Part A)" },
  { href: "/dispatcher", title: "Dispatcher", blurb: "Review tickets and confirm a visit time (Part A)" },
  { href: "/review", title: "Morning triage", blurb: "Approve, edit or reject draft work orders (Part B)" },
];

export default function Home() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">CHS service desk</h1>
      <p className="mt-2 text-neutral-600">Take-home prototype. All data is synthetic.</p>
      <ul className="mt-6 space-y-3">
        {pages.map((page) => (
          <li key={page.href}>
            <Link href={page.href} className="block rounded-lg border border-neutral-300 bg-white p-4 hover:border-neutral-500">
              <span className="font-medium">{page.title}</span>
              <span className="block text-sm text-neutral-600">{page.blurb}</span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
