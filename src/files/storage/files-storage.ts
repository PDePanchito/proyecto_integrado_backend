import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';

export const FILES_STORAGE_PREFIX = 'b5/';
export function newFileStorageKey(): string { return FILES_STORAGE_PREFIX + randomBytes(16).toString('hex'); }

export class FilesStorageError extends Error {
  constructor(readonly code: 'STORAGE_NOT_CONFIGURED' | 'STORAGE_UNAVAILABLE') { super(code); }
}

export interface StorageOptions { signal?: AbortSignal }
export interface StoredObject { key: string; byteSize: number; lastModified: Date }
export interface ObjectHead extends StoredObject { contentType: string }
export interface ObjectContent extends ObjectHead { body: Readable }
export interface PrefixListOptions extends StorageOptions { cursor?: string; limit?: number }
export interface PrefixPage { objects: StoredObject[]; cursor?: string }

export function assertFileStorageKey(key: string): void {
  if (!/^b5\/[0-9a-f]{32}$/.test(key)) throw new FilesStorageError('STORAGE_UNAVAILABLE');
}
export function prefixListLimit(limit = 1000): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new FilesStorageError('STORAGE_UNAVAILABLE');
  return limit;
}

// Objects stay private. Only the application consumes these streams after authorization.
export abstract class FilesStorage {
  abstract put(key: string, bytes: Uint8Array, contentType: string, options?: StorageOptions): Promise<void>;
  abstract head(key: string, options?: StorageOptions): Promise<ObjectHead | null>;
  abstract get(key: string, options?: StorageOptions): Promise<ObjectContent | null>;
  abstract delete(key: string, options?: StorageOptions): Promise<void>;
  // Always lists the B5-managed prefix, never the rest of the bucket.
  abstract listPrefix(options?: PrefixListOptions): Promise<PrefixPage>;
}
