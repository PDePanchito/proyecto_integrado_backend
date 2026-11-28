import { addAbortSignal, Readable } from 'node:stream';
import {
  assertFileStorageKey, FilesStorage, FilesStorageError, prefixListLimit,
  type ObjectContent, type ObjectHead, type PrefixListOptions, type PrefixPage, type StorageOptions,
} from './files-storage';

type Operation = 'put' | 'head' | 'get' | 'delete' | 'listPrefix';
export interface FakeStorageOptions {
  now?: () => Date;
  faults?: Partial<Record<Operation, () => void | Promise<void>>>;
}

export class FakeFilesStorage extends FilesStorage {
  private readonly objects = new Map<string, { bytes: Buffer; head: ObjectHead }>();
  constructor(private readonly options: FakeStorageOptions = {}) { super(); }

  private async before(operation: Operation, options?: StorageOptions, key?: string): Promise<void> {
    if (key !== undefined) assertFileStorageKey(key);
    options?.signal?.throwIfAborted();
    await this.options.faults?.[operation]?.();
    options?.signal?.throwIfAborted();
  }

  async put(key: string, bytes: Uint8Array, contentType: string, options?: StorageOptions): Promise<void> {
    await this.before('put', options, key);
    if (this.objects.has(key)) throw new FilesStorageError('STORAGE_UNAVAILABLE');
    this.objects.set(key, { bytes: Buffer.from(bytes), head: {
      key, byteSize: bytes.byteLength, contentType, lastModified: new Date(this.options.now?.() ?? Date.now()),
    } });
  }

  async head(key: string, options?: StorageOptions): Promise<ObjectHead | null> {
    await this.before('head', options, key);
    const object = this.objects.get(key);
    return object ? { ...object.head, lastModified: new Date(object.head.lastModified) } : null;
  }

  async get(key: string, options?: StorageOptions): Promise<ObjectContent | null> {
    await this.before('get', options, key);
    const object = this.objects.get(key);
    if (!object) return null;
    const body = Readable.from([Buffer.from(object.bytes)]);
    if (options?.signal) addAbortSignal(options.signal, body);
    return { ...object.head, lastModified: new Date(object.head.lastModified), body };
  }

  async delete(key: string, options?: StorageOptions): Promise<void> {
    await this.before('delete', options, key);
    this.objects.delete(key);
  }

  async listPrefix(options: PrefixListOptions = {}): Promise<PrefixPage> {
    await this.before('listPrefix', options);
    const limit = prefixListLimit(options.limit);
    if (options.cursor !== undefined) assertFileStorageKey(options.cursor);
    const keys = [...this.objects.keys()].sort().filter(key => !options.cursor || key > options.cursor);
    const selected = keys.slice(0, limit);
    return {
      objects: selected.map(key => {
        const { byteSize, lastModified } = this.objects.get(key)!.head;
        return { key, byteSize, lastModified: new Date(lastModified) };
      }),
      ...(keys.length > limit ? { cursor: selected.at(-1)! } : {}),
    };
  }
}
