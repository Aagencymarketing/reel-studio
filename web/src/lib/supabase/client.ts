import { createBrowserClient } from "@supabase/ssr";

let client: ReturnType<typeof createBrowserClient> | undefined;

/** Client Supabase nel browser (solo chiave pubblicabile: i dati sono protetti dalle RLS). */
export function createClient() {
  client ??= createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
  return client;
}

/**
 * Prima di iscriversi ai canali in tempo reale: carica la sessione dai cookie e la passa a Realtime.
 * Senza, il canale parte prima del login, entra come anonimo e le regole RLS non gli mandano nulla.
 * I rinnovi successivi del token li passa a Realtime supabase-js da solo.
 */
export async function realtimeReady() {
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
  if (data.session) await supabase.realtime.setAuth(data.session.access_token);
  return supabase;
}
