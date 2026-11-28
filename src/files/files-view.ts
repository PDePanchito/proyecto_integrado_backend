import type { File } from './file.entity';

export function fileView(row: File) {
  return { id: row.id, kind: row.kind, slot: row.slot, jobId: row.jobId, sheetId: row.sheetId,
    contentType: row.contentType, byteSize: row.byteSize, checksumSha256: row.checksumSha256,
    uploadedBy: row.uploadedBy, createdAt: row.createdAt.toISOString(), immutableAt: row.immutableAt?.toISOString() ?? null };
}
