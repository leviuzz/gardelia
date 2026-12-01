#!/usr/bin/env bash
# Il client di Postgres (pg_dump, pg_restore, pg_isready) della versione principale data, per i
# lavori di GitHub (ADR-100): una copia si fa e si rimette con il client della versione del
# database, perché un client più nuovo manda al database comandi che una versione più vecchia
# rifiuta (pg_restore 17 e `SET transaction_timeout` su Postgres 16). Se manca lo installa
# (pacchetti di apt.postgresql.org). Stampa la cartella dei programmi.
# Uso: bin=$(bash packages/db/scripts/pg-client.sh 17)
set -euo pipefail

major="${1:-}"
if [[ ! "${major}" =~ ^[1-9][0-9]$ ]]; then
  echo "Versione principale di Postgres non valida: «${major}»." >&2
  exit 1
fi
bin="/usr/lib/postgresql/${major}/bin"
if [ ! -x "${bin}/pg_dump" ]; then
  helper=/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
  if [ -x "${helper}" ]; then
    # Aggiunge l'archivio di apt.postgresql.org e aggiorna l'elenco dei pacchetti.
    sudo "${helper}" -y > /dev/null
  else
    sudo apt-get update -qq > /dev/null
  fi
  sudo apt-get install -y -qq --no-install-recommends "postgresql-client-${major}" > /dev/null
fi
"${bin}/pg_dump" --version >&2
echo "${bin}"
