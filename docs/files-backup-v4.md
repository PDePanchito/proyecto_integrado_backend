# Private files backup and recovery check (V4)

Francisco owns this manual procedure and keeps the backup on private, encrypted local storage.
Perform and record a rehearsal with fictitious data before using real evidence. This document
does not execute a backup, create a bucket or configure a deployment. See the
[files API contract](files-api-contract.md) for permissions and retention.

The recovery set is a PostgreSQL dump **and the complete R2 `b5/` prefix from the same maintenance
window**, plus inventory/manifest/check results. PostgreSQL contains file metadata, upload receipts,
inventory references and pending audit events; it contains no file bytes. Copy every object under
the prefix, including retained deleted objects and unreferenced objects, rather than filtering by
active rows. Keep the original object keys. A database-only or objects-only backup is incomplete.

## Prepare private access and encrypted storage

Use Francisco's trusted local computer, never Render or a repository workspace. Mount and unlock
an encrypted local volume/container before creating the backup directory. Restrict permissions to
Francisco, keep encryption recovery material separately in private custody, and prevent temporary
files, viewer caches and logs from landing on an unencrypted volume or cloud-synced folder.
Do not copy credentials into the recovery set. An rclone password-obscured secret alone is not
backup encryption; the volume/container must encrypt the actual dump, objects and manifest.

Use an external private PostgreSQL service/password profile and an external rclone S3/R2 profile.
Configure profiles through private tools, with scoped read/list access for backup; never paste
values into shell history, documentation, issues or the repository. Keep R2 public access disabled.
The application's configuration names are `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_ENDPOINT`, optional `R2_REGION` and `FILES_STORAGE`.
No account ID, credential or endpoint value belongs here.

The shell commands below reference variable **names only**, set privately beforehand:

| Name | Purpose |
| --- | --- |
| `BACKUP_DIR` | New, empty directory on the mounted encrypted local backup volume, outside every repository. |
| `PGSERVICEFILE`, `PGSERVICE`, `PGPASSFILE` | External private PostgreSQL connection profile, selected service and password file. |
| `RCLONE_CONFIG`, `RCLONE_REMOTE` | External private rclone configuration file and selected R2 remote profile name (without a colon). |
| `R2_BUCKET` | Selected private bucket, supplied privately. |
| `RESTORE_PGSERVICE` | Separate service profile for an empty disposable local PostgreSQL database, used only for the recovery check. |
| `PHOTO_KEY`, `PDF_KEY` | Existing fictitious photo and PDF object keys selected from backed-up metadata, including `b5/`. |

Install compatible PostgreSQL client tools, rclone and Python 3 on that computer. Use a
`pg_dump` version compatible with the source server and restore into a compatible local server
(see the [PostgreSQL dump reference](https://www.postgresql.org/docs/current/app-pgdump.html)).
Verify sufficient encrypted local space for the complete prefix, database dump and recovery test.
Do not enable shell tracing or verbose configuration logging.

## Freeze the source

1. Announce the maintenance window and record its UTC start time in the private backup log.
2. Block new requests, drain in-flight uploads/links/deletions, and gracefully stop **all** backend
   instances, including their `FilesCleanupWorker`. Pause automatic restarts/deploys and any other
   writer affecting PostgreSQL file metadata or the bucket prefix. There is no maintenance HTTP
   endpoint or documented environment switch for suspending cleanup alone.
3. Confirm no file writes or cleanup remain in flight before dumping/listing. Cleanup runs on
   startup as well as hourly, so leave every instance stopped until verification is complete.
   A service restart during the copy invalidates this window; start a new capture if it occurs.

## Capture metadata and every object

Run the following in a private local shell, after verifying the variables and mounted encryption
without printing their values. Each command must succeed before proceeding. Keep the service
stopped on any failure; investigate or explicitly record an aborted window before resuming.

```sh
set -eu
umask 077
mkdir -p "$BACKUP_DIR/objects/b5"
date -u +%FT%TZ > "$BACKUP_DIR/started-at.txt"

pg_dump --dbname="service=$PGSERVICE" --no-password --format=custom \
  --file="$BACKUP_DIR/postgresql.dump"
pg_restore --list "$BACKUP_DIR/postgresql.dump" > "$BACKUP_DIR/postgresql-toc.txt"

psql --dbname="service=$PGSERVICE" --no-password --no-psqlrc --set=ON_ERROR_STOP=1 \
  --csv --command='SELECT id, storage_key, kind, content_type, byte_size, checksum_sha256, deleted_at, storage_deleted_at FROM public.files ORDER BY storage_key' \
  > "$BACKUP_DIR/files-metadata.csv"

rclone --config "$RCLONE_CONFIG" lsjson "${RCLONE_REMOTE}:${R2_BUCKET}/b5" \
  --recursive --files-only > "$BACKUP_DIR/source-before.json"
rclone --config "$RCLONE_CONFIG" copy "${RCLONE_REMOTE}:${R2_BUCKET}/b5" \
  "$BACKUP_DIR/objects/b5"
rclone --config "$RCLONE_CONFIG" check "${RCLONE_REMOTE}:${R2_BUCKET}/b5" \
  "$BACKUP_DIR/objects/b5" --download > "$BACKUP_DIR/copy-check.txt" 2>&1
rclone --config "$RCLONE_CONFIG" lsjson "${RCLONE_REMOTE}:${R2_BUCKET}/b5" \
  --recursive --files-only > "$BACKUP_DIR/source-after.json"
```

`copy` preserves the prefix contents relative to the local `objects/b5` directory. Do not use
`sync`, move or deletion commands. `check --download` compares actual source/local bytes rather
than trusting an ETag as SHA-256; it also detects missing/extra objects. It reads the complete
prefix again and may take time. See the official [copy](https://rclone.org/commands/rclone_copy/)
and [check](https://rclone.org/commands/rclone_check/) references.

Generate a local SHA-256 manifest with full keys and byte sizes, and reconcile it with the two
source listings and PostgreSQL metadata. Export `BACKUP_DIR` privately so Python can read it.
This script writes only inside that directory and prints no keys or configuration values:

```sh
python3 - <<'PY'
import csv
import hashlib
import json
import os
from pathlib import Path

root = Path(os.environ['BACKUP_DIR'])

def inventory(name):
    rows = json.loads((root / name).read_text())
    return {f"b5/{row['Path']}": (row['Size'], row['ModTime']) for row in rows}

before = inventory('source-before.json')
after = inventory('source-after.json')
assert before == after, 'Source changed during maintenance window'
manifest = []
for path in sorted((root / 'objects' / 'b5').rglob('*')):
    if path.is_file():
        with path.open('rb') as stream:
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        manifest.append({'key': path.relative_to(root / 'objects').as_posix(),
                         'byteSize': path.stat().st_size, 'checksumSha256': digest})
local = {row['key']: row for row in manifest}
assert set(local) == set(before), 'Local/source key set mismatch'
assert all(local[key]['byteSize'] == value[0] for key, value in before.items()), 'Size mismatch'
missing_deleted = 0
with (root / 'files-metadata.csv').open(newline='') as stream:
    for row in csv.DictReader(stream):
        obj = local.get(row['storage_key'])
        if obj is None:
            assert row['deleted_at'], 'Active file object missing'
            missing_deleted += 1
        else:
            assert obj['byteSize'] == int(row['byte_size']), 'Metadata size mismatch'
            assert obj['checksumSha256'] == row['checksum_sha256'], 'Metadata checksum mismatch'
(root / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
with (root / 'postgresql.dump').open('rb') as stream:
    digest = hashlib.file_digest(stream, 'sha256').hexdigest()
(root / 'postgresql.dump.sha256').write_text(digest + '\n')
(root / 'integrity-result.txt').write_text(
    f'PASS: {len(manifest)} objects; {missing_deleted} deleted rows without retained objects\n')
PY
```

Deleted rows may legitimately have no object, including a deletion whose storage acknowledgement
is pending; record that count and state. An active row missing its object or any checksum/size
mismatch fails V4 and requires investigation. Objects with no row still belong in the complete
prefix backup and manifest. Never treat a query/list failure as an empty inventory.

## Check recovery of one photo and one PDF

1. Verify the dump checksum, then restore the dump into the empty **local disposable** database
   selected by `RESTORE_PGSERVICE`, never the source service:

   ```sh
   pg_restore --dbname="service=$RESTORE_PGSERVICE" --no-password \
     --exit-on-error --no-owner --no-privileges "$BACKUP_DIR/postgresql.dump"
   ```

   Confirm restored `files`, `file_upload_receipts` and `inventory_evidence_links` counts and
   references match the capture. Do not start a backend against the restored database: startup
   cleanup/audit workers could mutate the rehearsal. Keep restored data on encrypted local storage.
2. From restored metadata choose one active fictitious `photo` and one active fictitious
   `document` (PDF) whose original appearance/text are known. Set `PHOTO_KEY` and `PDF_KEY`
   privately. Recompute SHA-256 and size of `"$BACKUP_DIR/objects/$PHOTO_KEY"` and
   `"$BACKUP_DIR/objects/$PDF_KEY"`; compare both to the restored rows and manifest.
3. Open/decode the backed-up photo locally and verify orientation, visible text and legibility.
   Open/render the backed-up PDF locally and verify its page(s) and readable/extractable expected
   text. A header check or matching hash alone does not prove a readable recovery. Keep viewer
   caches and any extracted/rendered files on encrypted storage. If either fixture is absent,
   prepare fictitious examples through the authorized API before a new maintenance window;
   do not mark this rehearsal passed without both.
4. Reopen the encrypted recovery set after remounting and confirm the dump, manifest and two
   objects remain readable. Preserve original object keys for any future coordinated database/
   object restore; this check does not upload objects back to the live bucket.

## Record the result and resume

In a private record alongside the encrypted recovery set, record the UTC date/start/end,
Francisco as operator/custodian, application revision and migration state, complete-prefix object
count/total bytes, dump and manifest checksums, copy/database integrity result, the two fictitious
sample IDs and visual/text recovery results, and any failures or missing deleted objects.
Record PASS only when every capture, comparison and recovery check passes. This document does
not constitute a completed V4 record.

After verification (or an explicitly recorded abort), resume backend instances and normal routing,
restore the deployment policy, and confirm health, authenticated metadata/content access and
cleanup/audit worker operation. Record the UTC resume time and result. Retain the manifest,
metadata export, dump, objects and results together under Francisco's encrypted local custody;
lock/unmount the volume when finished. Never store the backup, its profiles or encryption keys
in the repository, Render disk, logs or a public bucket. Dispose of the disposable restored
database and temporary viewer artifacts under the same private storage policy.
