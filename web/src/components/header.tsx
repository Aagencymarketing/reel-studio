import Link from "next/link";
import { Suspense } from "react";
import { signOut } from "@/app/actions";
import { getCurrentUser } from "@/lib/auth";

async function UserMenu() {
  const user = await getCurrentUser();
  return (
    <form action={signOut} className="flex items-center gap-3 text-sm">
      <span className="hidden text-zinc-500 sm:inline">{user.email}</span>
      <button className="rounded-md px-2 py-1 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900">Esci</button>
    </form>
  );
}

export function Header() {
  return (
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-4">
        <Link href="/" className="font-semibold tracking-tight">
          Reel Studio
        </Link>
        <nav className="flex gap-1 text-sm">
          <Link href="/" className="rounded-md px-2 py-1 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900">
            Video
          </Link>
          <Link href="/clienti" className="rounded-md px-2 py-1 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900">
            Clienti
          </Link>
        </nav>
        <div className="ml-auto">
          <Suspense fallback={null}>
            <UserMenu />
          </Suspense>
        </div>
      </div>
    </header>
  );
}

export function Page({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Header />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{children}</main>
    </>
  );
}

export function Loading({ text = "Caricamento…" }: { text?: string }) {
  return <p className="text-sm text-zinc-500">{text}</p>;
}
