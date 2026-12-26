import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** A secret comes as the path of a file. Messages name the setting and never quote the content. */
const secretFile = z.string().transform((path, context) => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    context.addIssue('the file cannot be read');
    return z.NEVER;
  }
});

const environment = z.object({
  APP_ENV: z.enum(['dev', 'production']),
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  DATABASE_URL_FILE: secretFile.pipe(
    z.url({ protocol: /^postgres(ql)?$/, error: 'the file holds no postgres:// URL' }),
  ),
  /** Ed25519, PEM. `identity` holds the private key. */
  IDENTITY_PUBLIC_KEY_FILE: secretFile.pipe(
    z.string().startsWith('-----BEGIN PUBLIC KEY-----', 'the file holds no public key'),
  ),
  // Read by the OpenTelemetry SDK in tracing.ts, checked here.
  OTEL_SERVICE_NAME: z.string().min(1),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: /^https?$/ }),
});

export type Config = z.infer<typeof environment>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = environment.safeParse(env);
  if (result.success) return result.data;
  throw new Error(
    'Wrong settings: ' + result.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('; '),
  );
}
