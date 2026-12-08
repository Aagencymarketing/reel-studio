import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type CurrentUser = { id: string; email: string; isTeam: boolean };

/** Utente della richiesta. Manda al login chi non è entrato; isTeam dice se è nell'elenco del team. */
export async function getCurrentUser(): Promise<CurrentUser> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) redirect("/login");

  // team_members è leggibile solo da chi è nel team: se la riga torna, la persona è del team.
  const email = String(claims.email ?? "").toLowerCase();
  const { data: rows } = await supabase.from("team_members").select("email").eq("email", email).limit(1);
  return { id: claims.sub, email, isTeam: (rows?.length ?? 0) > 0 };
}

/** Per le pagine del team: chi non è nell'elenco vede una pagina che lo spiega. */
export async function requireTeam(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user.isTeam) redirect("/non-autorizzato");
  return user;
}
