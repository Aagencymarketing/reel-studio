# M2 – Fondamenta: app, archivio, coda dei lavori e worker

Obiettivo (SPEC_WEBAPP.md §5): progetto Next.js + Supabase, login, caricamento riprendibile, tabella `jobs`, il
server che prende i lavori.

## 1. Com'è fatto
```
browser del team ──login──> app Next.js su Vercel (https://reel-studio-inky.vercel.app, funzioni a Francoforte)
      │                          │  firma gli URL di caricamento (chiavi R2 solo su Vercel)
      │                          └─ Supabase (Francoforte): login, tabelle con regole RLS, tempo reale
      └──grezzo a parti da 16 MiB──> Cloudflare R2 (bucket reel-studio)
                                             ▲
server del motore ── claim_job / avanzamento ┘ Supabase      (nessuna porta aperta: chiama lui)
   (reel-worker)  ── scarica il grezzo, salva i risultati ──> R2
```
Ciclo di un video in questa tappa: **caricato** (trigger `queue_transcription` mette in coda un lavoro
`trascrizione`) → il worker lo prende, scarica il grezzo, lancia `reel.py --until plan` e `index_transcript.py`,
salva `words.json`, `edl.json`, `indexed.txt` su R2 in `lavori/<id video>/trascrizione/` → **trascritto**. La pagina del
video mostra avanzamento, passo, riepilogo ("30 parole · 16,9 s → 12,1 s dopo i tagli automatici") ed errori senza
ricaricare. Gli altri tipi di lavoro (editor, anteprima, master…) restano in coda finché non c'è il codice: M3.

## 2. Cosa resta da configurare (non posso farlo io da qui)
1. **Repository privato**: GitHub → Settings → General → Danger Zone → Change visibility. Oggi è **pubblico**
   (il proxy di questa sessione non permette di cambiarlo). Non contiene chiavi, ma contiene il codice e l'indirizzo
   del progetto Supabase.
2. **Cloudflare R2**: creare il bucket `reel-studio` e la regola CORS (testo in [web/README.md](../web/README.md)),
   poi un token API con lettura e scrittura su quel bucket.
3. **Vercel** (progetto `reel-studio` → Settings → Environment Variables), tipo *Sensitive*:
   `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET=reel-studio`; poi *Redeploy*.
   Finché mancano, la pagina "Nuovo video" mostra l'avviso "archivio non configurato".
4. **Supabase → Authentication → Sign In / Providers**: disattivare *Allow new users to sign up*. Anche con le
   iscrizioni aperte un estraneo non vede nulla (regole RLS), ma è meglio non avere account inutili.
5. **Persone del team**: per ognuna, utente in Supabase (Authentication → Users → Add user) e riga in
   `team_members` (istruzioni in [web/README.md](../web/README.md)).
6. **Server del motore**: dopo `install.sh`, compilare `/etc/reel-engine/secrets.env` (le voci ci sono già, vuote):
   `SUPABASE_SECRET_KEY` (Supabase → Project Settings → API Keys → *Secret keys*), le quattro `R2_` e
   `ELEVENLABS_API_KEY`. Poi:
   ```bash
   sudo systemctl restart reel-worker
   sudo bash /opt/reel-engine/tools/verify.sh --veloce     # sezione "4. Worker": deve dire OK
   ```
   Uscite nuove rispetto a M1: `rqrmzfkppycshykwvqhm.supabase.co` e `<account>.r2.cloudflarestorage.com`.

## 3. Il worker (server/worker/)
| File | Cosa fa |
|---|---|
| `worker.py` | ciclo principale: chiede un lavoro alla coda ogni 5 s, segnale di vita ogni 15 s in `engine_status`, avanzamento al massimo ogni 2 s, log (ultimi 16 KB) nel lavoro |
| `handlers.py` | i lavori che sa fare: per ora `trascrizione` |
| `backend.py` | Supabase (API REST con la chiave segreta) e R2 (boto3, download a parti in parallelo) |
| `reel-worker.service` | servizio systemd installato da `install.sh` (riparte da solo, parte all'accensione) |

Regole che contano:
- **Un lavoro alla volta**, preso con `claim_job` (`FOR UPDATE SKIP LOCKED`): due server non prendono mai lo stesso lavoro.
- **Errore** → secondo tentativo automatico (`max_attempts` = 2), poi *fallito* con un messaggio leggibile
  (es. "reel.py si è fermato: ffmpeg non è riuscito (… Invalid data found when processing input)"). Errori che
  riprovare non risolve (grezzo assente su R2, chiave mancante, disco pieno) → *fallito* subito.
- **Stop o riavvio del servizio** → il lavoro torna in coda senza consumare il tentativo e i programmi lanciati
  (FFmpeg, Chrome) vengono fermati. **Crash o server spento** → al riavvio `requeue_worker_jobs` lo rimette in coda
  (qui il tentativo è consumato).
- Le chiavi di Supabase e R2 **non** passano ai programmi della pipeline: ricevono solo ElevenLabs/Claude.
- Il grezzo resta in `kit/input/<id video>.<estensione>` e il lavoro in `kit/work/<id video>/`: servono ai passi
  successivi. **Da decidere**: quando cancellarli (ogni grezzo 4K pesa 1-2 GB, disco da 500 GB).

Comandi utili sul server:
```bash
systemctl status reel-worker                 # acceso?
journalctl -u reel-worker -f                 # log completo dal vivo
sudo reel python3 /opt/reel-engine/tools/worker/worker.py --check    # collegamenti e chiavi
```

## 4. Cosa è stato provato e cosa no
Provato:
- **Sito pubblicato** (https://reel-studio-inky.vercel.app): pagine riservate → login; API di caricamento → 401 senza
  login; password sbagliata → messaggio; login del team, elenco, pagina video, uscita; nessun errore nel browser.
  Ogni push sul ramo di produzione ripubblica da solo (verificato).
- **Regole di accesso** sul database vero: un utente che non è nel team non legge e non scrive nulla, nemmeno
  chiamando il database senza l'app.
- **Caricamento riprendibile** (40 e 80 MiB, ripresa dopo chiusura della pagina, file identici byte per byte) contro
  un S3 locale.
- **Worker** contro un finto Supabase locale (stesse risposte REST e stesse funzioni `claim_job`/`requeue`), S3 locale,
  **ElevenLabs vero** e la pipeline del kit: trascrizione completa di un parlato italiano, stato *trascritto*, file su
  R2, riepilogo; grezzo mancante; grezzo rovinato con secondo tentativo; stop a metà; crash e ripresa.
- **Installazione** in un Ubuntu 24.04 pulito con il worker: `install.sh` + `verify.sh` completi, TUTTO A POSTO.
- **Pagina del video in tempo reale** contro il Supabase vero: fine del lavoro → riepilogo e stato aggiornati senza
  ricaricare.

Non provato (serve il server o le chiavi vere):
- Il worker con la **chiave segreta vera** di Supabase: la prima accensione sul server è la prova. Se `--check`
  dice KO su Supabase con errore 401, è la chiave.
- **R2 vero**: l'S3 locale non controlla le firme. La libreria (boto3 lato server, AWS SDK lato app) è quella
  documentata da Cloudflare, ma la prima prova vera è un caricamento dall'app con il bucket configurato.
- Il servizio systemd acceso davvero (il container di prova non ha systemd; il file supera `systemd-analyze verify`).
- Grezzi 4K da 1-2 GB: provati 80 MB.
