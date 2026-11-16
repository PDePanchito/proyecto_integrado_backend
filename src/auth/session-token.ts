import { z } from 'zod';

export const sessionCookie = '__Host-omega_session';
export type SessionIdentity = { accountId: number; id: string };
const issuer = 'omega-fyag-api';
const audience = 'omega-fyag-session';
const claims = z.object({ sub: z.string().regex(/^[1-9]\d*$/), jti: z.uuidv4(), exp: z.int() });

function signingKey() {
  const key = process.env.SESSION_SIGNING_KEY ?? '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('Invalid session signing configuration.');
  return Buffer.from(key, 'base64url');
}

export async function signSession(session: SessionIdentity, expiresAt: Date) {
  const { SignJWT } = await import('jose');
  return new SignJWT({}).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(String(session.accountId)).setJti(session.id).setIssuer(issuer).setAudience(audience)
    .setExpirationTime(Math.ceil(expiresAt.getTime() / 1000)).sign(signingKey());
}

export async function readSession(cookie?: string): Promise<SessionIdentity | null> {
  const tokens = (cookie ?? '').split(';').map(s => s.trim()).filter(s => s.startsWith(sessionCookie + '='));
  if (tokens.length !== 1) return null;
  const key = signingKey();
  const { jwtVerify, errors } = await import('jose');
  try {
    const { payload } = await jwtVerify(tokens[0].slice(sessionCookie.length + 1), key, {
      algorithms: ['HS256'], issuer, audience, typ: 'JWT',
    });
    const parsed = claims.safeParse(payload);
    if (!parsed.success || Number(parsed.data.sub) > 2147483647) return null;
    return { accountId: Number(parsed.data.sub), id: parsed.data.jti };
  } catch (error) {
    if (error instanceof errors.JOSEError) return null;
    throw error;
  }
}
