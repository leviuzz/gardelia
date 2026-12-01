/**
 * Log strutturati JSON (pino). Mai loggare password, token, cookie o contenuti delle email:
 * i percorsi sensibili sono oscurati. Per i dati personali si logga l'ID, non l'email.
 *
 * Le righe `error` e `fatal` (e gli avvisi della piattaforma, `warn` con `alert`) passano anche dal
 * reporter degli errori, se l'app ne ha registrato uno (Sentry nel web, ADR-100): vedi
 * `observability.ts`.
 */
import { pino, type Logger } from 'pino';
import { forwardLogToReporter } from './observability';

export const logger: Logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: 'floral-os' },
  timestamp: pino.stdTimeFunctions.isoTime,
  hooks: {
    logMethod(args, method, level) {
      forwardLogToReporter(level, args);
      return method.apply(this, args);
    },
  },
  redact: {
    paths: [
      'password',
      '*.password',
      'token',
      '*.token',
      'secret',
      '*.secret',
      'headers.cookie',
      'headers.authorization',
      'email',
      '*.email',
      'html',
      'text',
    ],
    censor: '[redacted]',
  },
});

export type { Logger };
