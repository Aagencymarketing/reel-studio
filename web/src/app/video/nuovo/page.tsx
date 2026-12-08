import Link from "next/link";
import { Suspense } from "react";
import { Loading, Page } from "@/components/header";
import { requireTeam } from "@/lib/auth";
import { r2Configured } from "@/lib/r2";
import { createClient } from "@/lib/supabase/server";
import { Uploader } from "./uploader";

async function NewVideo() {
  await requireTeam();
  if (!r2Configured()) {
    return (
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-900">
        L&apos;archivio dei file (Cloudflare R2) non è ancora collegato: il caricamento dei grezzi si attiva appena
        vengono inserite le chiavi R2 nelle impostazioni del progetto su Vercel.
      </div>
    );
  }
  const supabase = await createClient();
  const { data: clients } = await supabase.from("clients").select("id,name").order("name");
  if (!clients?.length) {
    return (
      <p className="text-sm text-zinc-600">
        Prima aggiungi almeno un cliente in{" "}
        <Link href="/clienti" className="font-medium underline">
          Clienti
        </Link>
        .
      </p>
    );
  }
  return <Uploader clients={clients} />;
}

export default function NewVideoPage() {
  return (
    <Page>
      <h1 className="mb-2 text-2xl font-semibold tracking-tight">Nuovo video</h1>
      <p className="mb-6 text-sm text-zinc-500">
        Un grezzo = un reel. Se carichi più grezzi, diventano video separati.
      </p>
      <Suspense fallback={<Loading />}>
        <NewVideo />
      </Suspense>
    </Page>
  );
}
