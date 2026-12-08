"use client";

import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { JobStatusBadge } from "@/components/status-badge";
import { formatDate, JOB_TYPE } from "@/lib/format";
import { createClient, realtimeReady } from "@/lib/supabase/client";

export type Job = {
  id: string;
  type: string;
  status: string;
  progress: number;
  step: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

/** Lavori di un video, aggiornati in tempo reale mentre il motore li esegue. */
export function LiveJobs({ videoId, initial }: { videoId: string; initial: Job[] }) {
  const [jobs, setJobs] = useState<Job[]>(initial);

  useEffect(() => {
    const supabase = createClient();
    let alive = true;
    let channel: ReturnType<typeof supabase.channel> | undefined;
    const refresh = async () => {
      const { data } = await supabase
        .from("jobs")
        .select("id,type,status,progress,step,error,attempts,created_at,started_at,finished_at")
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
  }, [videoId]);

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
          {j.error && <p className="mt-2 text-xs text-red-600">{j.error}</p>}
        </li>
      ))}
    </ul>
  );
}
