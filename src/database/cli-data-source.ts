import { createPostgresDataSource } from './data-source';

export default createPostgresDataSource(process.env.DATABASE_URL ?? '');
