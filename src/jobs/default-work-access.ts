import type { WorkAccessPort } from './work-access.port';
import { Job } from './job.entity';

// D3 will supply assignments through this port, using the caller's transaction.
export const defaultWorkAccess: WorkAccessPort = {
  async canAccessWork(actor, jobId, manager) {
    return actor.role === 'management' && manager.existsBy(Job, { id: jobId });
  },
};
