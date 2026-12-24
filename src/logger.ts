import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { DatabaseError } from 'pg';

const LEVELS: Record<LogLevel, string> = {
  verbose: 'DEBUG',
  debug: 'DEBUG',
  log: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
  fatal: 'ERROR',
};

/** PostgreSQL quotes column values in its messages, so only its error code and the names of things are kept. */
function describe(error: Error): object {
  if (!(error instanceof DatabaseError)) {
    const cause = error.cause instanceof Error ? describe(error.cause) : undefined;
    return { name: error.name, stack: error.stack, cause };
  }
  const { code, table, constraint } = error;
  return {
    name: 'DatabaseError',
    code,
    table,
    constraint,
    stack: error.stack?.replace(error.message, 'SQLSTATE ' + code),
  };
}

/**
 * One JSON object per line on stdout, with the field names of Go's slog. Use it through Nest's `Logger`:
 * `this.logger.error('Refund failed', error, { order_id })`.
 */
export class JsonLogger extends ConsoleLogger {
  constructor(context = 'App') {
    super(context, { json: true });
  }

  protected override printAsJson(
    message: unknown,
    { logLevel, context, error, errorStack, params }: Parameters<ConsoleLogger['printAsJson']>[1],
  ): void {
    const span = trace.getActiveSpan()?.spanContext();
    const line = {
      time: new Date().toISOString(),
      level: LEVELS[logLevel],
      msg: error && message === error.message ? 'Unexpected error' : message,
      ...params,
      context,
      trace_id: span?.traceId,
      span_id: span?.spanId,
      error: error && describe(error),
      stack: errorStack,
    };
    process.stdout.write(JSON.stringify(line) + '\n');
  }
}
