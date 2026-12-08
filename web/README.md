# Reel Studio – interfaccia (Next.js su Vercel)

Tappa M2 della specifica ([../docs/SPEC_WEBAPP.md](../docs/SPEC_WEBAPP.md)): login del team, clienti, caricamento
riprendibile dei grezzi su Cloudflare R2, coda dei lavori del motore con avanzamento in tempo reale.

**Indirizzo:** https://reel-studio-inky.vercel.app (progetto Vercel `reel-studio`, funzioni a Francoforte).
Ogni push sul ramo di produzione del repository pubblica una nuova versione.

## Pezzi
- **Supabase** (progetto `reel-studio`, Francoforte): login e database. Lo schema è in `../supabase/migrations/`.
  Ogni tabella ha regole RLS: vede e scrive solo chi è in `team_members`, anche se riesce a creare un account.
- **R2**: i grezzi vanno dal browser direttamente su R2 a parti da 16 MiB, con URL firmati dal server
  (`src/app/api/upload/route.ts`). Le chiavi R2 stanno solo nelle variabili di Vercel, mai nel browser.
- **Motore**: il server dedicato prende i lavori dalla tabella `jobs` (`claim_job`) e scrive in `engine_status`
  ([../server/worker/](../server/worker/), [../docs/M2_FONDAMENTA.md](../docs/M2_FONDAMENTA.md)).

## Variabili (Vercel → Settings → Environment Variables)
Vedi `.env.example`. Le `NEXT_PUBLIC_` sono pubbliche per natura; le `R2_` sono segrete.

## Bucket R2: regola CORS necessaria
Senza, il browser non può caricare le parti né leggere l'ETag. Se un giorno l'app avrà un dominio suo
(per esempio un sottodominio dell'agenzia), va aggiunto qui:
```json
[{ "AllowedOrigins": ["https://reel-studio-inky.vercel.app", "http://localhost:3000"],
   "AllowedMethods": ["PUT", "GET", "HEAD"], "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3600 }]
```

## Persone del team
1. Supabase → Authentication → Users → *Add user* → *Create new user* (email + password, "Auto confirm").
2. Supabase → SQL editor: `insert into team_members (email, name) values ('nome@dominio.it', 'Nome');`

## Sviluppo
```bash
cp .env.example .env.local   # e compilare
npm install
npm run dev
```
