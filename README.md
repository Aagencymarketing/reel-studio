# Reel Studio

Webapp di montaggio reel dell'agenzia. Specifica: [docs/SPEC_WEBAPP.md](docs/SPEC_WEBAPP.md).
Lo standard di montaggio è nel kit (`MEMORIA.md`): l'app non lo cambia.

## Stato
| Tappa | Cosa | Stato |
|---|---|---|
| M1 | Motore sul server dedicato | script d'installazione e verifica pronti, provati in un Ubuntu 24.04 pulito; manca il confronto con un video approvato vero ([docs/M1_MOTORE.md](docs/M1_MOTORE.md)) |
| M2 | Fondamenta (Next.js + Supabase, coda `jobs`) | fatta: app pubblicata su https://reel-studio-inky.vercel.app, worker sul server che prende i lavori (per ora la trascrizione); da configurare R2, chiavi del server e team ([docs/M2_FONDAMENTA.md](docs/M2_FONDAMENTA.md)) |
| M3 | Interfaccia di montaggio | da fare |
| M4 | Ciclo correzioni | da fare |
| M5 | Pubblicazione (Schedchie) | fase 2 |

## Cartelle
- `server/`: installazione e verifica del motore (Ubuntu 24.04)
  - `install.sh`: installa tutto con versioni fissate, più il kit
  - `verify.sh`: controlli e prova completa su un video sintetico, senza costi API
  - `compare_output.py`: confronta un video prodotto con quello approvato
  - `test/test-in-docker.sh`: prova tutto in un container, senza server
  - `worker/`: il programma che prende i lavori dall'app (servizio `reel-worker`)
- `web/`: l'interfaccia (Next.js su Vercel), vedi [web/README.md](web/README.md)
- `supabase/migrations/`: schema del database, con le regole d'accesso
- `docs/`: specifica e istruzioni

Il kit (pipeline, memoria, asset) **non** è in questo repository: si installa dagli zip con `install.sh --kit`.
