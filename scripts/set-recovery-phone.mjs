import { readFileSync } from 'node:fs';
import { createPostgresDataSource } from '../dist/database/data-source.js';

const [username, mode] = process.argv.slice(2);
if (!username?.trim() || !['--verified', '--clear'].includes(mode) || process.argv.length !== 4) {
  process.stderr.write('Usage: set-recovery-phone.mjs USERNAME --verified (phone on stdin), or USERNAME --clear\n');
  process.exit(1);
}

const phone = mode === '--clear' ? null : readFileSync(0, 'utf8').trim();
if (phone !== null && !/^\+[1-9]\d{7,14}$/.test(phone)) {
  process.stderr.write('Enter the previously verified work phone in international format.\n');
  process.exit(1);
}

let database;
try {
  database = await createPostgresDataSource(process.env.DATABASE_URL ?? '').initialize();
  await database.transaction(async manager => {
    const [account] = await manager.query(
      'SELECT id FROM public.accounts WHERE username_key = lower($1) FOR NO KEY UPDATE', [username.trim()]);
    if (!account) throw new Error('Unknown account');
    await manager.query('UPDATE public.accounts SET verified_work_phone=$1 WHERE id=$2', [phone, account.id]);
    await manager.query('DELETE FROM public.account_password_recovery WHERE account_id=$1', [account.id]);
  });
  process.stdout.write('Recovery contact updated. Outstanding links were invalidated.\n');
} catch {
  process.stderr.write('Could not update the recovery contact. Check the database, account and contact uniqueness.\n');
  process.exitCode = 1;
} finally {
  if (database?.isInitialized) await database.destroy();
}
