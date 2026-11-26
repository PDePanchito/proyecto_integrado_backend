import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { configureAuthHttp } from './auth/auth-http';
import { AppModule } from './app.module';
import { ApiErrorFilter } from './http/api-error.filter';
import { configureClientsHttp } from './clients/clients-http';

export async function createApp() {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureAuthHttp(app);
  configureClientsHttp(app);
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new ApiErrorFilter());
  return app;
}
