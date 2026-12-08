import { Suspense } from "react";
import { Loading, Page } from "@/components/header";
import { requireTeam } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { AddClientForm } from "./add-client-form";

async function ClientList() {
  await requireTeam();
  const supabase = await createClient();
  const { data, error } = await supabase.from("clients").select("id,name,created_at,videos(count)").order("name");
  if (error) return <p className="text-sm text-red-600">Impossibile leggere i clienti.</p>;
  if (!data?.length)
    return <p className="text-sm text-zinc-500">Nessun cliente ancora: aggiungi il primo qui sopra.</p>;
  return (
    <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
      {data.map((c) => {
        const count = (c.videos as unknown as { count: number }[] | null)?.[0]?.count ?? 0;
        return (
          <li key={c.id} className="flex items-center justify-between px-4 py-3 text-sm">
            <span className="font-medium">{c.name}</span>
            <span className="text-zinc-500">
              {count} video · dal {formatDate(c.created_at)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export default function ClientsPage() {
  return (
    <Page>
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">Clienti</h1>
      <AddClientForm />
      <div className="mt-6">
        <Suspense fallback={<Loading />}>
          <ClientList />
        </Suspense>
      </div>
    </Page>
  );
}
