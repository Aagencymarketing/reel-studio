"use server";

import { HeadObjectCommand } from "@aws-sdk/client-s3";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireTeam } from "@/lib/auth";
import { r2, r2Configured, RAW_KEY_RE } from "@/lib/r2";
import { createClient } from "@/lib/supabase/server";

/** `value`: cosa aveva scritto l'utente, da rimettere nel campo dopo un errore (React 19 svuota il modulo a ogni invio). */
export type FormState = { error?: string; ok?: string; value?: string } | undefined;

export async function signIn(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) return { error: "Inserisci email e password.", value: email };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    if (error.code !== "invalid_credentials") console.error("login", error.code, error.status, error.message);
    return {
      error:
        error.code === "invalid_credentials"
          ? "Email o password sbagliate."
          : error.code === "email_not_confirmed"
            ? "Account non ancora confermato."
            : "Accesso non riuscito, riprova tra poco.",
      value: email,
    };
  }
  redirect("/");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

export async function addClient(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireTeam();
  const name = String(formData.get("name") ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!name) return { error: "Scrivi il nome del cliente." };
  if (name.length > 120) return { error: "Nome troppo lungo.", value: name };

  const supabase = await createClient();
  const { error } = await supabase.from("clients").insert({ name });
  if (error)
    return {
      error: error.code === "23505" ? `Il cliente "${name}" esiste già.` : "Salvataggio non riuscito.",
      value: name,
    };
  revalidatePath("/clienti");
  revalidatePath("/video/nuovo");
  return { ok: `Cliente "${name}" aggiunto.` };
}

/** Dopo il caricamento su R2: controlla che il file ci sia e crea il video (che entra in coda per la trascrizione). */
export async function registerVideo(input: {
  clientId: string;
  title: string;
  key: string;
  name: string;
  size: number;
}): Promise<{ id?: string; error?: string }> {
  await requireTeam();
  const title = input.title.trim().replace(/\s+/g, " ");
  if (!title) return { error: "Manca il titolo." };
  if (!RAW_KEY_RE.test(input.key)) return { error: "File non valido." };
  if (!r2Configured()) return { error: "Archivio file non configurato." };

  const { s3, bucket } = r2();
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: input.key }));
    if (Number(head.ContentLength) !== Number(input.size)) {
      return { error: "Il file su R2 non ha la dimensione attesa: ricaricarlo." };
    }
  } catch {
    return { error: "Il file non risulta caricato su R2: ricaricarlo." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("videos")
    .insert({
      client_id: input.clientId,
      title: title.slice(0, 200),
      raw_key: input.key,
      raw_name: input.name.slice(0, 300),
      raw_size: input.size,
    })
    .select("id")
    .single();
  if (error || !data) return { error: "Il video non è stato salvato: riprovare." };
  revalidatePath("/");
  return { id: data.id };
}
