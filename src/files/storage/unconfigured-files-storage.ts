import { FilesStorage, FilesStorageError } from './files-storage';

export class UnconfiguredFilesStorage extends FilesStorage {
  async put(): Promise<never> { throw new FilesStorageError('STORAGE_NOT_CONFIGURED'); }
  async head(): Promise<never> { throw new FilesStorageError('STORAGE_NOT_CONFIGURED'); }
  async get(): Promise<never> { throw new FilesStorageError('STORAGE_NOT_CONFIGURED'); }
  async delete(): Promise<never> { throw new FilesStorageError('STORAGE_NOT_CONFIGURED'); }
  async listPrefix(): Promise<never> { throw new FilesStorageError('STORAGE_NOT_CONFIGURED'); }
}
