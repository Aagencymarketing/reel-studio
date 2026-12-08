"use client";

import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { JobStatusBadge } from "@/components/status-badge";
import { formatDate, JOB_TYPE } from "@/lib/format";
import { JOB_COLUMNS, type Job } from "@/lib/jobs";
import { createClient, realtimeReady } from "@/lib/supabase/client";

const FINAL = new Set(["completato", "fallito", "annullato"]);

/** Riepilogo leggibile del risultato di un lavoro finito (per ora solo la trascrizione). */
function summary(j: Job): string | null {
  const r = j.result;
  if (j.status !== "completato" || !r) return null;
  if (j.type === "trascrizione") {
    const sec = (v: unknown) => (typeof v === "number" ? `${v.toFixed(1).replace(".", ",")} s` : "?");
    return `${r.parole ?? "?"} parole · ${sec(r.durata_grezzo_s)} → ${sec(r.durata_dopo_regole_s)} dopo i tagli automatici`;
  }
  return null;
}

/** Lavori di un video, aggiornati in tempo reale mentre il motore li esegue. */
export function LiveJobs({ videoId, initial }: { videoId: string; initial: Job[] }) {
  const [jobs, setJobs] = useState<Job[]>(initial);
  const router = useRouter();
  // stato precedente di ogni lavoro: quando uno finisce si ricarica la pagina (lo stato del video è cambiato)
  const seen = useRef(new Map(initial.map((j) => [j.id, j.status])));

  useEffect(() => {
    const supabase = createClient();
    let alive = true;
    let channel: ReturnType<typeof supabase.channel> | undefined;
    const refresh = async () => {
      const { data } = await supabase
        .from("jobs")
        .select(JOB_COLUMNS)
        .eq("video_id", videoId)
        .order("created_at", { ascending: false });
      if (alive && data) setJobs(data as Job[]);
    };
    realtimeReady().then(() => {
      if (!alive) return;
      channel = supabase
        .channel(`jobs:${videoId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "jobs",
            filter: `video_id=eq.${videoId}`,
          },
          (payload: RealtimePostgresChangesPayload<Job>) => {
            const row = payload.new as Job;
            if (!row?.id) return;
            const before = seen.current.get(row.id);
            seen.current.set(row.id, row.status);
            if (FINAL.has(row.status) && before !== row.status) router.refresh();
            setJobs((list) => {
              const others = list.filter((j) => j.id !== row.id);
              return [row, ...others].sort((a, b) => b.created_at.localeCompare(a.created_at));
            });
          },
        )
        // Alla (ri)connessione rilegge i lavori: gli aggiornamenti persi mentre era scollegato non vanno persi.
        .subscribe((status: string) => {
          if (status === "SUBSCRIBED") refresh();
        });
    });
    return () => {
      alive = false;
      if (channel) supabase.removeChannel(channel);
    };
  }, [videoId, router]);

  if (!jobs.length) return <p className="text-sm text-zinc-500">Nessun lavoro.</p>;
  return (
    <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
      {jobs.map((j) => (
        <li key={j.id} className="px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium">{JOB_TYPE[j.type] ?? j.type}</span>
            <JobStatusBadge status={j.status} />
            {j.step && j.status === "in_corso" && <span className="text-zinc-500">{j.step}</span>}
            <span className="ml-auto text-xs text-zinc-400">
              {j.finished_at
                ? `finito ${formatDate(j.finished_at)}`
                : j.started_at
                  ? `iniziato ${formatDate(j.started_at)}`
                  : `in coda dal ${formatDate(j.created_at)}`}
            </span>
          </div>
          {j.status === "in_corso" && (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-100">
              <div className="h-full bg-sky-500 transition-all" style={{ width: `${Math.round(j.progress)}%` }} />
            </div>
          )}
          {summary(j) && <p className="mt-1 text-xs text-zinc-500">{summary(j)}</p>}
          {j.error && (
            <p className={`mt-2 text-xs ${j.status === "fallito" ? "text-red-600" : "text-amber-700"}`}>{j.error}</p>
          )}
        </li>
      ))}
    </ul>
  );
}
