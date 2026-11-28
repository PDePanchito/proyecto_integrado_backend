import type { EntityManager } from 'typeorm';
import type { AccountRole } from '../auth/account-role';

export type WorkActor = { id: number; role: AccountRole };
export interface WorkAccessPort {
  canAccessWork(actor: WorkActor, jobId: number, manager: EntityManager): Promise<boolean>;
}
export const WORK_ACCESS_PORT = Symbol('WORK_ACCESS_PORT');
