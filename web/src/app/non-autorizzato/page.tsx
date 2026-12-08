import { Suspense } from "react";
import { signOut } from "@/app/actions";
import { getCurrentUser } from "@/lib/auth";

async function Who() {
  const user = await getCurrentUser();
  return <strong>{user.email}</strong>;
}

export default function NotAuthorized() {
  return (
    <main className="flex flex-1 items-center justify-center px-4">
      <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight">Account non abilitato</h1>
        <p className="mt-3 text-sm text-zinc-600">
          Sei entrato come{" "}
          <Suspense fallback="…">
            <Who />
          </Suspense>
          , ma questo indirizzo non è nell&apos;elenco del team. Chiedi a chi gestisce l&apos;app di aggiungerlo.
        </p>
        <form action={signOut} className="mt-6">
          <button className="rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-50">Esci</button>
        </form>
      </div>
    </main>
  );
}
