import { type EntityManager, IsNull } from 'typeorm';
import { AuthError } from '../auth/auth.error';
import { File } from '../files/file.entity';
import { fileView } from '../files/files-view';
import { ServiceSheetVersion } from './service-sheet.entity';
const instant = (column: string) => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const version = `SELECT v.id,v.sheet_id AS "sheetId",v.number,v.replaces_version_id AS "replacesVersionId",v.status,
  v.service_type_id AS "serviceTypeId",v.checklist_version AS "checklistVersion",v.answers,v.description,v.hours::text,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('itemId',item_id,'unit',unit,'quantity',quantity::text) ORDER BY item_id)
    FROM public.service_sheet_materials WHERE version_id=v.id),'[]'::jsonb) AS materials,
  COALESCE((SELECT jsonb_agg(file_id ORDER BY file_id) FROM public.service_sheet_photos WHERE version_id=v.id),'[]'::jsonb) AS "photoFileIds",
  v.signature_file_id AS "signatureFileId",${instant('v.created_at')} AS "createdAt",${instant('v.updated_at')} AS "updatedAt",
  ${instant('v.submitted_at')} AS "submittedAt",${instant('v.approved_at')} AS "approvedAt",v.approval_origin AS "approvalOrigin"
  FROM public.service_sheet_versions v`;
export async function versionView(manager: EntityManager, sheetId: number, versionId: number) {
  const [row] = await manager.query(`${version} WHERE v.sheet_id=$1 AND v.id=$2`, [sheetId, versionId]);
  return row;
}
export type ScopedSheet = { id: number; job_id: number; author_id: number; version: number };

export async function versionEvidenceView(manager: EntityManager, sheet: ScopedSheet, versionId: number) {
  const version = await manager.findOne(ServiceSheetVersion, {
    where: { id: versionId, sheetId: sheet.id }, select: { id: true, signatureFileId: true },
  });
  if (!version) throw new AuthError('NOT_FOUND');

  // A draft can leave files bound when its selection changes. Only the saved selection belongs in this view.
  const rows = await manager.createQueryBuilder(File, 'f')
    .where({ jobId: sheet.job_id, sheetId: versionId, uploadedBy: sheet.author_id, deletedAt: IsNull() })
    .andWhere(`((f.kind='photo' AND EXISTS (SELECT 1 FROM public.service_sheet_photos p
      WHERE p.version_id=:versionId AND p.file_id=f.id)) OR (f.kind='signature' AND f.id=:signatureId))`,
    { versionId, signatureId: version.signatureFileId })
    .orderBy('f.id', 'ASC').getMany();

  const signature = rows.find(row => row.kind === 'signature');
  return { sheetId: sheet.id, versionId, revision: sheet.version,
    photos: rows.filter(row => row.kind === 'photo').map(fileView), signature: signature ? fileView(signature) : null };
}
export const sheetSummary = `SELECT s.id,s.job_id AS "jobId",jsonb_build_object('id',a.id,'displayName',a.display_name) AS author,
  s.version,s.current_version_id AS "currentVersionId",v.status,${instant('s.created_at')} AS "createdAt",${instant('s.updated_at')} AS "updatedAt"
  FROM public.service_sheets s JOIN public.accounts a ON a.id=s.author_id JOIN public.service_sheet_versions v ON v.id=s.current_version_id`;
export async function sheetView(manager: EntityManager, id: number) {
  const [sheet] = await manager.query(`${sheetSummary} WHERE s.id=$1`, [id]);
  const [{ ids }] = await manager.query('SELECT jsonb_agg(id ORDER BY number) AS ids FROM public.service_sheet_versions WHERE sheet_id=$1', [id]);
  delete sheet.status;
  return { ...sheet, versionIds: ids, currentVersion: await versionView(manager, id, sheet.currentVersionId) };
}
