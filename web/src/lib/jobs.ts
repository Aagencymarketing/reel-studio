/** Lavori del motore: colonne lette dall'app e tipo condiviso tra pagina (server) e aggiornamenti dal vivo (client). */
export const JOB_COLUMNS = "id,type,status,progress,step,error,attempts,created_at,started_at,finished_at,result";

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
  result: Record<string, unknown> | null;
};
