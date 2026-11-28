import type { Provider } from '@nestjs/common';
import { FakeFilesStorage } from './fake-files-storage';
import { FilesStorage } from './files-storage';
import { R2FilesStorage } from './r2-files-storage';
import { UnconfiguredFilesStorage } from './unconfigured-files-storage';

const required = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ENDPOINT'] as const;

export function createFilesStorage(env: NodeJS.ProcessEnv): FilesStorage {
  const invalid = new Set<string>();
  const mode = env.FILES_STORAGE;
  if (mode && mode !== 'fake' && mode !== 'r2') invalid.add('FILES_STORAGE');
  if (mode === 'fake' && (env.NODE_ENV === 'production' || env.RENDER || env.RENDER_SERVICE_ID)) invalid.add('FILES_STORAGE');
  const hasR2 = [...required, 'R2_REGION'].some(name => Boolean(env[name]));
  if (hasR2 || mode === 'r2') {
    for (const name of required) {
      if (!env[name] || env[name] !== env[name]!.trim() || [...env[name]!].some(char => /\s/.test(char) || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) invalid.add(name);
    }
    if (!/^[0-9a-f]{32}$/.test(env.R2_ACCOUNT_ID ?? '')) invalid.add('R2_ACCOUNT_ID');
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.R2_BUCKET ?? '')) invalid.add('R2_BUCKET');
    if (env.R2_REGION && !/^[a-z0-9-]+$/.test(env.R2_REGION)) invalid.add('R2_REGION');
    try {
      const endpoint = new URL(env.R2_ENDPOINT ?? '');
      const hosts = ['', '.eu', '.fedramp'].map(jurisdiction => `${env.R2_ACCOUNT_ID}${jurisdiction}.r2.cloudflarestorage.com`);
      if (endpoint.protocol !== 'https:' || !hosts.includes(endpoint.hostname) || endpoint.port || endpoint.username
        || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') invalid.add('R2_ENDPOINT');
    } catch { invalid.add('R2_ENDPOINT'); }
  }
  if (invalid.size) throw new Error(`Invalid files storage configuration: ${[...invalid].sort().join(', ')}`);
  if (mode === 'fake') return new FakeFilesStorage();
  if (!hasR2) return new UnconfiguredFilesStorage();
  return new R2FilesStorage({
    endpoint: env.R2_ENDPOINT!, region: env.R2_REGION || 'auto', bucket: env.R2_BUCKET!,
    accessKeyId: env.R2_ACCESS_KEY_ID!, secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
  });
}

export const filesStorageProvider: Provider = { provide: FilesStorage, useFactory: () => createFilesStorage(process.env) };
