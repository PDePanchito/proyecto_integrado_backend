import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { createPostgresDataSource } from './data-source';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private connection?: Promise<DataSource>;

  get() {
    this.connection ??= createPostgresDataSource(process.env.DATABASE_URL ?? '').initialize().catch(error => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }

  async onModuleDestroy() { await (await this.connection)?.destroy(); }
}
