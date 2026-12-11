import type { EntityManager } from 'typeorm';
import type { ApprovedLabor } from '../costing/costing-ports';

// No own connection/transaction. Callers own scope, job locks, validation and revision checks.
// Returned persistence records use database names; JSON timestamps retain microseconds.
export class ServiceSheetsRepository {
  // Caller holds job -> sheet -> current version locks and has checked approval/revision.
  async createCorrection(sheetId: number, manager: EntityManager) {
    if (!manager.queryRunner?.isTransactionActive) throw new Error('createCorrection requires the caller transaction');
    const [{ id, replaces_version_id: replacesVersionId, created_at: at }] = await manager.query(`
      INSERT INTO public.service_sheet_versions(sheet_id,job_id,number,replaces_version_id,
        catalog_version,service_type_id,checklist_version,answers,description,hours,created_at,updated_at)
      SELECT s.id,s.job_id,v.number+1,v.id,v.catalog_version,v.service_type_id,v.checklist_version,
        v.answers,v.description,v.hours,t.at,t.at
      FROM public.service_sheets s JOIN public.service_sheet_versions v ON v.id=s.current_version_id
      CROSS JOIN (SELECT clock_timestamp() AS at) t WHERE s.id=$1
      RETURNING id,replaces_version_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at`, [sheetId]);
    await manager.query(`INSERT INTO public.service_sheet_materials(version_id,item_id,unit,quantity)
      SELECT $1,item_id,unit,quantity FROM public.service_sheet_materials WHERE version_id=$2`, [id, replacesVersionId]);
    await manager.query('UPDATE public.service_sheets SET current_version_id=$1,version=version+1,updated_at=$2 WHERE id=$3', [id, at, sheetId]);
    return { versionId: id as number, replacesVersionId: replacesVersionId as number };
  }
  async createDraft(jobId: number, authorId: number, manager: EntityManager) {
    if (!manager.queryRunner?.isTransactionActive) throw new Error('createDraft requires the caller transaction');
    const [{ id: versionId }] = await manager.query("SELECT nextval(pg_get_serial_sequence('public.service_sheet_versions','id'))::integer AS id");
    const [{ id }] = await manager.query(`INSERT INTO public.service_sheets(job_id,author_id,current_version_id)
      VALUES($1,$2,$3) RETURNING id`, [jobId, authorId, versionId]);
    await manager.query(`INSERT INTO public.service_sheet_versions(id,sheet_id,job_id,number) OVERRIDING SYSTEM VALUE
      VALUES($1,$2,$3,1)`, [versionId, id, jobId]);
    return this.readCurrent(id, manager);
  }
  async readCurrent(id: number, manager: EntityManager) {
    const [row] = await manager.query(`SELECT to_jsonb(s) || jsonb_build_object('current_version',to_jsonb(v) ||
      jsonb_build_object('hours',v.hours::text,'materials',COALESCE((SELECT jsonb_agg(
        (to_jsonb(m)-'version_id') || jsonb_build_object('quantity',m.quantity::text) ORDER BY item_id)
        FROM public.service_sheet_materials m WHERE version_id=v.id),'[]'::jsonb),
      'photo_file_ids',COALESCE((SELECT jsonb_agg(file_id ORDER BY file_id) FROM public.service_sheet_photos
        WHERE version_id=v.id),'[]'::jsonb))) AS sheet
      FROM public.service_sheets s JOIN public.service_sheet_versions v ON v.id=s.current_version_id WHERE s.id=$1`, [id]);
    return row?.sheet ?? null;
  }
  async currentApproved(jobId: number, manager: EntityManager): Promise<ApprovedLabor[]> {
    return manager.query(`SELECT s.id::text AS "sheetKey",v.id::text AS "versionKey",v.hours::text AS hours,
      to_char(v.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "approvedAt"
      FROM public.service_sheets s JOIN public.service_sheet_versions v ON v.id=s.current_version_id
      WHERE s.job_id=$1 AND v.status='approved' ORDER BY s.id`, [jobId]);
  }
  async facts(jobId: number, manager: EntityManager): Promise<{
    approvedSignedCount: number; pendingCount: number; observedCount: number;
  }> {
    const [row] = await manager.query(`SELECT count(*) FILTER (WHERE v.status='approved' AND f.id IS NOT NULL)::integer AS "approvedSignedCount",
      count(*) FILTER (WHERE v.status='draft')::integer AS "pendingCount",0::integer AS "observedCount"
      FROM public.service_sheets s JOIN public.service_sheet_versions v ON v.id=s.current_version_id
      LEFT JOIN public.files f ON f.id=v.signature_file_id AND f.sheet_id=v.id AND f.job_id=s.job_id
        AND f.uploaded_by=s.author_id AND f.kind='signature' AND f.slot='signature'
        AND f.deleted_at IS NULL AND f.immutable_at=v.approved_at
      WHERE s.job_id=$1`, [jobId]);
    return row;
  }
}
