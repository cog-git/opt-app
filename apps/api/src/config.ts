import { randomBytes } from 'node:crypto';

/** Environment-derived server configuration. */
export interface AppConfig {
  port: number;
  jwtSecret: string;
  jwtExpiresIn: string;
  jwtRememberExpiresIn: string;
  // Kiosk device sessions live long (no human re-types a device token day to
  // day); the kiosk re-exchanges its stored device_token if this ever expires.
  jwtDeviceExpiresIn: string;
  corsOrigin: string;
  databaseUrl: string;
  /** Base URL of the web app — used to build links sent in emails (e.g. invites). */
  appUrl: string;
  /** AES-256-GCM key (32 bytes) that encrypts face_templates.template at rest. */
  faceTemplateKey: Buffer;
}

const DEV_JWT_SECRET = 'change-me-in-production';

export function loadConfig(): AppConfig {
  const jwtSecret = process.env.JWT_SECRET ?? DEV_JWT_SECRET;

  // A forgeable default secret in production means anyone can mint tokens for
  // any tenant/role. Refuse to boot rather than run wide open.
  if (process.env.NODE_ENV === 'production' && jwtSecret === DEV_JWT_SECRET) {
    throw new Error(
      'JWT_SECRET must be set to a strong secret in production (the default is forgeable).',
    );
  }

  const faceTemplateKeyB64 = process.env.FACE_TEMPLATE_KEY;
  if (process.env.NODE_ENV === 'production' && !faceTemplateKeyB64) {
    throw new Error(
      'FACE_TEMPLATE_KEY must be set to a base64-encoded 32-byte key in production ' +
        '(it encrypts biometric face templates at rest).',
    );
  }
  // Dev/test: a random key generated at boot is fine — there is no persisted
  // production data to decrypt across restarts.
  const faceTemplateKey = faceTemplateKeyB64 ? Buffer.from(faceTemplateKeyB64, 'base64') : randomBytes(32);
  if (faceTemplateKey.length !== 32) {
    throw new Error('FACE_TEMPLATE_KEY must decode to exactly 32 bytes.');
  }

  return {
    port: Number(process.env.PORT ?? 4000),
    jwtSecret,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '12h',
    // "Keep me signed in" tokens live much longer so the operator isn't bounced
    // back to the login screen after a normal 12h token would have lapsed.
    jwtRememberExpiresIn: process.env.JWT_REMEMBER_EXPIRES_IN ?? '30d',
    jwtDeviceExpiresIn: process.env.JWT_DEVICE_EXPIRES_IN ?? '90d',
    corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://opt:opt@localhost:5432/opt',
    appUrl: (process.env.APP_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
    faceTemplateKey,
  };
}
