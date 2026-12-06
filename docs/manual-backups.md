# MVP-V4 manual backups

**Proposed November 26, 2026, and updated December 5, 2026 to include the MVP-B5 private files.** Moisés owns the database copies. Francisco owns the private files copy and reviews this procedure. FYAG has not validated the frequency or the destination yet. [MVP-V4 #21](https://github.com/PDePanchito/proyecto_integrado_backend/issues/21) · [MVP-B5 #12](https://github.com/PDePanchito/proyecto_integrado_backend/issues/12)

This is the MVP's manual alternative to HU-42 (verifiable daily backups). A complete copy has three parts from the same maintenance window: the PostgreSQL database, the MongoDB audit database and the private files in R2. This procedure copies both databases with free tools, keeps each copy in a new private folder named by date and records every copy. The [private files backup](files-backup-v4.md) copies the files. Neither meets HU-42; see [Differences from HU-42](#differences-from-hu-42).

## What is copied

| Component | Source | Procedure |
| --- | --- | --- |
| PostgreSQL | `DATABASE_URL`: the `production` branch of the Neon `fyag` project, or the local development database | This document |
| MongoDB audit events | `MONGODB_URI`: the Atlas database named in the URI, or the local development database | This document |
| Private photos, signatures and PDFs | Every object under the `b5/` prefix of the private R2 bucket, deleted and unreferenced objects included | [Private files backup](files-backup-v4.md), with its own PostgreSQL dump |

PostgreSQL keeps the file metadata, upload receipts, evidence links and pending audit events, but no file bytes; those live only in R2. A database copy without the `b5/` prefix from the same window loses the photos and documents, and objects without the matching database copy lose their metadata. Uploads, deletions and the hourly cleanup worker change both while the backend runs, so production copies use the maintenance window described in step 2. Without R2 configuration, as in local development, the backend stores no files and uploads return 503 `STORAGE_NOT_CONFIGURED`, so a local copy has no private files part. Source code already lives in GitHub and the Render filesystem keeps no data, so neither is copied. Secrets stay in the services that use them: Render, Neon, Atlas and R2.

## Responsibility, frequency and destination

| Item | Definition |
| --- | --- |
| Responsible | Database copies: Moisés Castillo during the course; after handover, FYAG's Administrador General (Gerencia) or a person Gerencia appoints. Private files: Francisco Martínez, as the [private files backup](files-backup-v4.md) describes. |
| Reviewer | Francisco Martínez (MVP-B5). |
| Frequency | Every Friday, and before each migration, deploy, bulk data load or cleanup. In production, each copy includes the private files in the same maintenance window. Proposed until FYAG validates it. |
| Destination | Database copies: a private folder outside every Git repository and shared drive, readable only by the responsible person, with a new subfolder for each copy. Real FYAG data requires an encrypted disk. Private files: Francisco's encrypted local volume. |
| Retention | At least the last four copies. Delete an older copy only after a newer one is recorded as readable. Proposed. |
| Record | One entry per copy, failed attempts included, in `backup-log.md` inside the destination folder. In production, the entry also points to Francisco's private files record from the same window. |

## Requirements

- A Mac with Docker Desktop, free for personal use, education and small businesses under the [Docker Subscription Service Agreement](https://docs.docker.com/subscription/desktop-license/). The commands were tested on macOS with zsh only.
- The official `postgres:18` and `mongo:8.0` images, which provide `pg_dump`, `pg_restore` and `mongodump` without installing anything else. They take about 2 GB of disk. `pg_dump` 18 copies PostgreSQL 18 and older servers, never newer ones.
- A connection string for each database. For Neon, use the direct (non-pooler) connection string with `sslmode=require`, the same kind as `DATABASE_URL` on Render. For Atlas, use the URI with the database name; Atlas network access must accept the copying computer's IP address.
- Disk space for the copies. A copy of the fictitious local data takes about 120 KB.
- For the private files, the tools and encrypted storage listed in [Prepare private access and encrypted storage](files-backup-v4.md#prepare-private-access-and-encrypted-storage).

## 1. Prepare the folder and the connection file (once)

```sh
DESTINATION="$HOME/Respaldos/omega"
CONNECTIONS="$HOME/.omega-backup.env"
mkdir -p "$DESTINATION" && chmod 700 "$DESTINATION"
touch "$CONNECTIONS" && chmod 600 "$CONNECTIONS"
```

Open the connection file in a plain-text editor, for example with `nano "$CONNECTIONS"`, and write one line per database. Docker reads each value literally, so write it without quotes or `export`:

```text
DATABASE_URL=<PostgreSQL connection string>
MONGODB_URI=<MongoDB connection string with the database name>
```

For the local development databases, copy both values from the backend `.env` and replace `localhost` or `127.0.0.1` with `host.docker.internal`. The tools run in containers, where `localhost` means the container itself.

Connection strings include the database password. Never type them in the terminal or paste them into chat, issues or pull requests. The connection file stays outside the repository and outside the destination folder, so credentials never travel with the copies.

## 2. Copy both databases

In production, first agree on the maintenance window with Francisco and stop every backend instance as described in [Freeze the source](files-backup-v4.md#freeze-the-source). Run this step, step 3 and the private files capture while the backend stays stopped, and resume it only as described in [Record the result and resume](files-backup-v4.md#record-the-result-and-resume). If either part fails, record the window as incomplete. A local copy needs no window.

Each time, open a terminal, adjust the first three lines and run the block. `ENVIRONMENT` is `production` or `local`.

```sh
DESTINATION="$HOME/Respaldos/omega"
CONNECTIONS="$HOME/.omega-backup.env"
ENVIRONMENT=production
COPY="$DESTINATION/omega_${ENVIRONMENT}_$(date +%Y-%m-%d_%H%M%S)"
set -o pipefail
mkdir "$COPY" &&
docker run --rm --env-file "$CONNECTIONS" -v "$COPY:/backup" postgres:18 \
  sh -c 'pg_dump --format=custom --dbname="$DATABASE_URL" --file=/backup/postgresql.dump' &&
docker run --rm --env-file "$CONNECTIONS" -v "$COPY:/backup" mongo:8.0 \
  sh -c 'mongodump --uri="$MONGODB_URI" --gzip --archive=/backup/mongodb.archive.gz' \
  2>&1 | tee "$COPY/mongodump.log" &&
echo "Copy created: $COPY" ||
echo "COPY FAILED: record the attempt and do not run step 3"
```

Each attempt creates a new folder named with the environment and the computer's local date and time, down to the second. `mkdir` fails if that folder already exists, so a retry never overwrites an earlier copy. Each command runs only after the previous one succeeds, and `set -o pipefail` makes the MongoDB step fail when `mongodump` fails, even though `tee` saves its output. The single quotes make the container expand `$DATABASE_URL` and `$MONGODB_URI`, so connection strings never appear in the command or the shell history. On a connection error, the tools show the server's host name but not the password. `pg_dump` prints nothing when it succeeds. `mongodump` prints a `done dumping` line with the document count of each collection, also saved in `mongodump.log`. If the block ends with `COPY FAILED`, record the attempt, fix the cause and run this step again; the failed folder can be deleted once the attempt is recorded.

## 3. Check the files

Continue in the same terminal, only after `Copy created`:

```sh
cd "$COPY" &&
shasum -a 256 postgresql.dump mongodb.archive.gz | tee checksums.sha256 &&
docker run --rm -v "$COPY:/backup" postgres:18 \
  pg_restore --list /backup/postgresql.dump > postgresql-toc.txt &&
grep -c "TABLE DATA" postgresql-toc.txt &&
docker run --rm -v "$COPY:/backup" postgres:18 \
  pg_restore --file=/dev/null /backup/postgresql.dump && echo "PostgreSQL: readable" &&
gzip -t mongodb.archive.gz && echo "MongoDB: readable" &&
ls -l ||
echo "CHECK FAILED: record the attempt"
```

`checksums.sha256` stores a fingerprint of each copy. After moving the folder to another disk, run `shasum -a 256 -c checksums.sha256` inside it to confirm the copies did not change. `grep -c` counts the tables in the PostgreSQL copy, empty ones included. `pg_restore` reads the whole PostgreSQL copy without connecting to a database, and `gzip -t` reads the whole MongoDB copy; both fail on a truncated or damaged file. `CHECK FAILED` means the copy is not usable: record it as failed and run step 2 again. These checks are not a restore test: they do not show that a copy restores into a working database.

## 4. Record the copy

Add an entry to `backup-log.md` in the destination folder, also for failed attempts:

```markdown
## YYYY-MM-DD HH:MM (Chile)
- Responsible: <name>
- Environment and reason: <production or local>, <weekly copy, before a migration…>
- Folder: <omega_ENVIRONMENT_YYYY-MM-DD_HHMMSS>, <disk>, outside GitHub
- PostgreSQL: postgresql.dump, <size>, <N> tables, readable
- MongoDB: mongodb.archive.gz, <size>, <N> audit documents, readable
- Fingerprints: checksums.sha256
- Private files (R2 `b5/`): <window in UTC, object count and PASS or FAIL from Francisco's record>, or none for a local copy
- Problems: <none, or the error and what was done>
```

## Keep the copies private

- Never put a copy folder, any file in it or the connection file in Git, issues, pull requests, chat or shared drives. Copies hold FYAG data and the connection file holds passwords. As a safeguard, the repository ignores `*.dump`, `*.archive.gz` and `*backup.env` files.
- The private files recovery set stays in Francisco's encrypted custody, as the [private files backup](files-backup-v4.md) describes. `backup-log.md` records only its result, never object keys or file contents.
- Real FYAG data needs encryption at rest: FileVault, an encrypted disk image or an encrypted external disk. The computer used for the course copies has FileVault turned off, which is acceptable only for fictitious data.
- Only the responsible person, and Gerencia after handover, keeps the folder and the connection strings. Keep a connection file with production credentials only on an encrypted disk, or delete it after each copy.
- Copies made with the application's connection strings also give the responsible person write access. Agree with Francisco on read-only database users for copies before the first production copy.

## Differences from HU-42

HU-42 (Must, Sprint 4) asks for verifiable daily backups. This procedure covers part of it until HU-42 is built:

| HU-42 acceptance criterion | This manual procedure |
| --- | --- |
| Automatic daily full backup, stored outside the application server | Full copies of both databases and, with the private files backup, of the R2 `b5/` prefix, stored outside Render, but made by hand every Friday and before changes, not daily. |
| A failure alerts the Administrador General the same day | No alert. The person making the copy sees the error and records it. A skipped copy goes unnoticed. |
| Periodic restore test with a record | Not done for the databases: the checks read each file without restoring it. The private files backup restores its PostgreSQL dump into a disposable local database and opens one photo and one PDF, a partial recovery check rather than a full restore. |
| Only the Administrador General accesses the backups | The responsible people keep the copies until handover: Moisés the databases and Francisco the private files. Access depends on folder permissions and custody, not on application roles. |

The design documents plan daily automated `pg_dump` copies with GitHub Actions. FYAG has not yet validated weekly manual copies as an interim alternative.

## Pending

- The first production copy, with Neon, Atlas and the R2 `b5/` prefix in one maintenance window, has not been made. It waits for the deployed services, including the R2 bucket, and for connection strings for copies. The database steps were run against the local development databases with fictitious data on November 26, 2026, and with the current commands on December 5, 2026.
- Restore steps and a tested restore of the databases: HU-42.
- Read-only database users for copies: to agree with Francisco.
- FYAG validation of the frequency, destination and retention.
