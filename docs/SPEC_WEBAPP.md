# Webapp di montaggio reel – specifica v1

Documento per chi costruisce l'app (persona o AI). Lo standard di montaggio è in `MEMORIA.md`: l'app **non lo
cambia**, permette solo di scegliere tra elementi già confermati. Il motore è la pipeline in `pipeline/`.

## 1. Decisioni confermate dall'agenzia (8 dicembre 2026)
- **App nuova e separata** (non dentro piattaforma-aagency né socialtask). Si collegherà alle altre dopo.
- **Il montaggio gira su un server dedicato** sempre acceso, non su Vercel.
- **Prima versione solo per il team dell'agenzia** (accesso con login). I clienti non entrano.
- **Si parte dal montaggio.** La pubblicazione (Schedchie) è la fase 2.

## 2. Architettura
| Blocco | Tecnologia | Cosa fa |
|---|---|---|
| Interfaccia + API | Next.js su Vercel, Supabase (login, database) | caricamento, caselle, chat, anteprima, approvazione |
| File | archivio a oggetti con caricamento riprendibile (Supabase Storage TUS oppure Cloudflare R2: da decidere) | grezzi (anche 1-2 GB), foto, video finali |
| Motore | server Linux dedicato (indicativo: 8+ core, 32 GB RAM, disco 500 GB+) | prende i lavori dalla coda, esegue la pipeline, ricarica i risultati |
| AI | Claude API (editor e revisore), ElevenLabs Scribe (trascrizione) | le chiavi stanno **solo sul server**, mai nel browser |

Il server **non espone porte**: legge la coda dei lavori dal database (tabella `jobs`) e aggiorna stato e
avanzamento. Requisiti software del server: vedi `README.md` (FFmpeg con zscale, Node 22 + HyperFrames 0.9.81,
Chromium, Python con requests/fonttools/brotli/pillow/onnxruntime/rembg).

Calcolo indicativo: ~420 video/mese × 10-15 min di render 4K = 70-105 ore/mese di CPU: un solo server regge,
con una coda che fa un render alla volta.

## 3. Flusso dell'utente
1. **Nuovo video**: sceglie il cliente e carica il grezzo (più grezzi = più video separati, 1 grezzo = 1 reel).
2. **Caselle** (cosa mettere nel video):
   - Tagli di silenzi e pezzi sbagliati: **sempre attivo**, non si toglie.
   - Sottotitoli (attivo di default).
   - Titolo iniziale (hook): l'AI propone il testo, l'utente lo approva o lo riscrive.
   - Loghi nell'hook (alternativa al titolo, §5 della memoria).
   - Musica: scelta dalla libreria con anteprima ascoltabile (solo tracce con licenza verificata).
   - Foto prodotto scontornate (§7).
   - Grafiche di contesto: numeri, follower, visualizzazioni, commenti (§12).
   - Grafiche dietro le persone (§12, richiede lo scontorno: più lento).
   - Schermate di enfasi su sfondo nero (§12).
   - Preset rapido "Solo sottotitoli" (formato 4 del §9): disattiva tutto il resto.
3. **Chat delle istruzioni**: testo libero più allegati (foto, loghi). Esempio: "inserisci le foto delle moto
   scontornate nel momento esatto in cui le cita". Le foto le carica il team; l'app le scontorna
   (`pipeline/cutout.py`). Niente ricerca automatica di foto sul web nella v1 (licenze).
4. **Piano di montaggio**: dopo trascrizione ed editor AI l'app mostra un riepilogo leggibile (cosa taglia,
   titolo proposto, quando entrano foto/grafiche/musica). Il team conferma o corregge in chat.
5. **Anteprima** veloce (1080p) + **revisione automatica** (`review.py` + revisore AI, §10 della memoria):
   l'app mostra al massimo 3 domande per il team.
6. **Correzioni** in chat ("togli la musica dal secondo 20", "titolo più corto"): l'editor AI aggiorna
   `edits.json` e rifà l'anteprima. Ogni versione resta salvata.
7. **Approva** → master 4K HDR alla qualità dell'originale → download.
   In più un **export social** più leggero (stesso 4K HDR, bitrate ridotto, sotto i 200 MB) per la fase 2.

Stati del video: `caricato → trascritto → piano_pronto → anteprima_pronta → in_revisione → approvato →
master_in_render → pronto` (fase 2: `programmato → pubblicato`). Ogni passaggio lungo mostra l'avanzamento.

## 4. Dati (Supabase, indicativo)
- `clients`: nome, logo, colori, (fase 2) gruppo Schedchie.
- `videos`: cliente, stato, caselle scelte, versioni di `edits.json`, file prodotti, chi l'ha approvato.
- `messages`: la chat di ogni video (utente, AI, allegati).
- `jobs`: tipo (trascrizione, editor, anteprima, revisione, scontorno, musica, master, export), stato,
  avanzamento, log, tentativi.
- `assets`: foto prodotto, loghi, tracce musicali con licenza e crediti.
Accesso: solo utenti del team (Supabase Auth), regole RLS su tutte le tabelle.

## 5. Ordine di costruzione
1. **M1 – Motore sul server**: installare il server e far girare la pipeline del kit da riga di comando su un
   video di prova, con output identico a quello approvato (stesso confronto fatto in questa chat).
2. **M2 – Fondamenta**: progetto Next.js + Supabase, login, caricamento riprendibile, tabella `jobs`, il server
   che prende i lavori.
3. **M3 – Interfaccia di montaggio**: nuovo video, caselle, chat, piano, anteprima, approvazione, download.
4. **M4 – Ciclo correzioni**: modifiche via chat, versioni, domande del revisore.
5. **M5 – Pubblicazione (fase 2)**: vedi §6.

## 6. Fase 2 – Pubblicazione con Schedchie (già verificato)
- L'agenzia ha **Schedchie Ultra**: API REST con chiave (documentazione su schedchie.com/developers, da leggere)
  e server MCP `https://mcp.schedchie.com/mcp`. Limiti: 1.200 chiamate/ora, 120/minuto.
- Oggi su Schedchie: 1 gruppo "Aagency" con 29 profili (14 pagine Facebook, 14 Instagram, 1 TikTok).
  Proposta da confermare: **un gruppo per cliente**, e i clienti collegano i loro social con il link di
  collegamento del gruppo.
- Calendario: trascini il video su un giorno, scegli ora, profili e didascalia → `schedule_post`
  (ora in **UTC**: convertire dall'ora italiana con la libreria dei fusi, attenzione all'ora legale);
  spostamento → `reschedule_post`; stato e falliti → `list_posts`, `retry_post`.
- Caricamento: da link fino a 200 MB; reel Instagram fino a 300 MB → usare l'export social.
- **Mai decidere al posto del team**: visibilità TikTok, titolo e visibilità YouTube.

## 7. Ancora da decidere (chiedere, non scegliere da soli)
- Nome dell'app.
- Fornitore e taglia del server; archivio file (Supabase Storage o R2).
- Se il titolo hook lo propone sempre l'AI o lo scrive il team.
- Ampliamento della libreria musicale.
- I punti aperti del §11 di `MEMORIA.md`.
