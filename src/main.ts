import { createApp } from './app';

async function main() {
  const value = process.env.PORT ?? '3000';
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(port);
}

void main();
