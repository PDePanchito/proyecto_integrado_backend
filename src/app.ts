import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureAuthHttp } from './auth/auth-http';
import { configureFilesHttp } from './files/files-http';
import type { FilesProviders } from './files/files.module';
import { AppModule } from './app.module';
import { ApiErrorFilter } from './http/api-error.filter';
import { configureClientsHttp } from './clients/clients-http';
import { configureInventoryHttp } from './inventory/inventory-http';

export async function createApp(files: FilesProviders = {}) {
  const app = await NestFactory.create(AppModule.register(files), { logger: false, abortOnError: false });
  configureAuthHttp(app);
  configureClientsHttp(app);
  configureInventoryHttp(app);
  configureFilesHttp(app);
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new ApiErrorFilter());
  return app;
}
