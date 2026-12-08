import Link from "next/link";
import { Suspense } from "react";
import { EngineStatus } from "@/components/engine-status";
import { Loading, Page } from "@/components/header";
import { VideoStatusBadge } from "@/components/status-badge";
import { requireTeam } from "@/lib/auth";
import { formatBytes, formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

type Row = {
  id: string;
  title: string;
  status: string;
  raw_size: number;
  created_at: string;
  clients: { name: string } | null;
};

async function VideoList() {
  await requireTeam();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("videos")
    .select("id,title,status,raw_size,created_at,clients(name)")
    .order("created_at", { ascending: false })
    .limit(200)
    .overrideTypes<Row[], { merge: false }>();

  if (error) return <p className="text-sm text-red-600">Impossibile leggere i video.</p>;
  if (!data?.length) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-10 text-center">
        <p className="text-zinc-600">Nessun video ancora.</p>
        <Link href="/video/nuovo" className="mt-3 inline-block text-sm font-medium text-zinc-900 underline">
          Carica il primo grezzo
        </Link>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
      <table className="w-full text-sm">
        <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
          <tr>
            <th className="px-4 py-2 font-medium">Video</th>
            <th className="px-4 py-2 font-medium">Cliente</th>
            <th className="px-4 py-2 font-medium">Stato</th>
            <th className="hidden px-4 py-2 font-medium sm:table-cell">Grezzo</th>
            <th className="hidden px-4 py-2 font-medium sm:table-cell">Caricato</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {data.map((v) => (
            <tr key={v.id} className="hover:bg-zinc-50">
              <td className="px-4 py-3">
                <Link href={`/video/${v.id}`} className="font-medium text-zinc-900 hover:underline">
                  {v.title}
                </Link>
              </td>
              <td className="px-4 py-3 text-zinc-600">{v.clients?.name ?? "—"}</td>
              <td className="px-4 py-3">
                <VideoStatusBadge status={v.status} />
              </td>
              <td className="hidden px-4 py-3 text-zinc-500 sm:table-cell">{formatBytes(v.raw_size)}</td>
              <td className="hidden px-4 py-3 text-zinc-500 sm:table-cell">{formatDate(v.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Home() {
  return (
    <Page>
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Video</h1>
        <EngineStatus />
        <Link
          href="/video/nuovo"
          className="ml-auto rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700"
        >
          Nuovo video
        </Link>
      </div>
      <Suspense fallback={<Loading />}>
        <VideoList />
      </Suspense>
    </Page>
  );
}
