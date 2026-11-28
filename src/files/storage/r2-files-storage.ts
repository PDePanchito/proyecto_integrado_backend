import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { addAbortSignal, Readable } from 'node:stream';
import {
  assertFileStorageKey, FILES_STORAGE_PREFIX, FilesStorage, FilesStorageError, prefixListLimit,
  type ObjectContent, type ObjectHead, type PrefixListOptions, type PrefixPage, type StorageOptions,
} from './files-storage';

export interface R2StorageConfig {
  endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string;
}

export class R2FilesStorage extends FilesStorage {
  private readonly client: S3Client;
  constructor(private readonly config: R2StorageConfig) {
    super();
    // Explicit credentials prevent fallback to ambient AWS credentials or instance metadata.
    // Construction does not perform any network request.
    this.client = new S3Client({
      endpoint: config.endpoint, region: config.region,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      maxAttempts: 2, requestHandler: { connectionTimeout: 5000, requestTimeout: 30000 },
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  private signal(options?: StorageOptions): AbortSignal {
    const timeout = AbortSignal.timeout(30000);
    return options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  }

  private missing(error: unknown): boolean {
    return error instanceof Error && ['NotFound', 'NoSuchKey'].includes(error.name);
  }

  async put(key: string, bytes: Uint8Array, contentType: string, options?: StorageOptions): Promise<void> {
    assertFileStorageKey(key);
    try {
      await this.client.send(new PutObjectCommand({
        Bucket: this.config.bucket, Key: key, Body: bytes, ContentType: contentType,
        ContentLength: bytes.byteLength, IfNoneMatch: '*',
      }), { abortSignal: this.signal(options) });
    } catch { throw new FilesStorageError('STORAGE_UNAVAILABLE'); }
  }

  async head(key: string, options?: StorageOptions): Promise<ObjectHead | null> {
    assertFileStorageKey(key);
    try {
      const result = await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
        { abortSignal: this.signal(options) });
      if (result.ContentLength === undefined || !result.ContentType || !result.LastModified) {
        throw new FilesStorageError('STORAGE_UNAVAILABLE');
      }
      return { key, byteSize: result.ContentLength, contentType: result.ContentType, lastModified: result.LastModified };
    } catch (error) {
      if (this.missing(error)) return null;
      throw new FilesStorageError('STORAGE_UNAVAILABLE');
    }
  }

  async get(key: string, options?: StorageOptions): Promise<ObjectContent | null> {
    assertFileStorageKey(key);
    const signal = this.signal(options);
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }), { abortSignal: signal });
      if (!(result.Body instanceof Readable) || result.ContentLength === undefined || !result.ContentType || !result.LastModified) {
        if (result.Body instanceof Readable) result.Body.destroy();
        throw new FilesStorageError('STORAGE_UNAVAILABLE');
      }
      addAbortSignal(signal, result.Body);
      return { key, byteSize: result.ContentLength, contentType: result.ContentType, lastModified: result.LastModified, body: result.Body };
    } catch (error) {
      if (this.missing(error)) return null;
      throw new FilesStorageError('STORAGE_UNAVAILABLE');
    }
  }

  async delete(key: string, options?: StorageOptions): Promise<void> {
    assertFileStorageKey(key);
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }), { abortSignal: this.signal(options) });
    } catch { throw new FilesStorageError('STORAGE_UNAVAILABLE'); }
  }

  async listPrefix(options: PrefixListOptions = {}): Promise<PrefixPage> {
    const limit = prefixListLimit(options.limit);
    try {
      const result = await this.client.send(new ListObjectsV2Command({
        Bucket: this.config.bucket, Prefix: FILES_STORAGE_PREFIX, ContinuationToken: options.cursor, MaxKeys: limit,
      }), { abortSignal: this.signal(options) });
      const objects = (result.Contents ?? []).map(object => {
        if (!object.Key || object.Size === undefined || !object.LastModified) throw new FilesStorageError('STORAGE_UNAVAILABLE');
        assertFileStorageKey(object.Key);
        return { key: object.Key, byteSize: object.Size, lastModified: object.LastModified };
      });
      if (result.IsTruncated && !result.NextContinuationToken) throw new FilesStorageError('STORAGE_UNAVAILABLE');
      return { objects, ...(result.IsTruncated ? { cursor: result.NextContinuationToken } : {}) };
    } catch { throw new FilesStorageError('STORAGE_UNAVAILABLE'); }
  }

  onModuleDestroy(): void { this.client.destroy(); }
}
