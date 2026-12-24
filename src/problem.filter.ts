import { STATUS_CODES } from 'node:http';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { NodeResponse } from '@nestjs/platform-node';
import { trace } from '@opentelemetry/api';

/** Every error leaves as RFC 9457 `application/problem+json`. Only the text of an HttpException reaches the client. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const status = error instanceof HttpException ? error.getStatus() : 500;
    if (status >= 500) this.logger.error('Request failed', error);

    const body = error instanceof HttpException ? error.getResponse() : {};
    const message = typeof body === 'string' ? body : (body as { message?: string | string[] }).message;
    host
      .switchToHttp()
      .getResponse<NodeResponse>()
      .status(status)
      .type('application/problem+json')
      .send(
        JSON.stringify({
          type: 'about:blank',
          title: STATUS_CODES[status],
          status,
          ...(Array.isArray(message) ? { detail: 'The request is not valid', errors: message } : { detail: message }),
          trace_id: trace.getActiveSpan()?.spanContext().traceId,
        }),
      );
  }
}
