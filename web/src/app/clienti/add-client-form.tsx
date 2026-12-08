"use client";

import { useActionState, useEffect, useRef } from "react";
import { addClient, type FormState } from "@/app/actions";

export function AddClientForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(addClient, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} action={action} className="flex flex-wrap items-start gap-2">
      <input
        name="name"
        placeholder="Nome del cliente"
        required
        maxLength={120}
        className="w-72 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900"
      />
      <button
        disabled={pending}
        className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
      >
        {pending ? "Salvo…" : "Aggiungi cliente"}
      </button>
      {state?.error && <p className="w-full text-sm text-red-600">{state.error}</p>}
      {state?.ok && <p className="w-full text-sm text-emerald-700">{state.ok}</p>}
    </form>
  );
}
