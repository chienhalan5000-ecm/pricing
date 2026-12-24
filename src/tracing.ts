// Must be the first import of main.ts, and must not import application code: `http` and `pg` are patched only when they
// load after this file has run.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { defaultResource, detectResources, envDetector } from '@opentelemetry/resources';
import { BatchSpanProcessor, type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace';
import type { NodeRequest } from '@nestjs/platform-node';

// The instrumentations always record these. They can hold personal data, so they must not leave the process.
const PRIVATE = ['client.address', 'network.peer.address', 'url.path', 'url.query', 'user_agent.original'];

class PrivateBatchSpanProcessor extends BatchSpanProcessor {
  override onEnd(span: ReadableSpan): void {
    for (const key of PRIVATE) delete span.attributes[key];
    super.onEnd(span);
  }
}

context.setGlobalContextManager(new AsyncLocalStorageContextManager());
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

/** `shutdown()` sends the spans that are still in memory. */
export const tracing = new TracerProvider({
  resource: defaultResource().merge(detectResources({ detectors: [envDetector] })), // OTEL_SERVICE_NAME
  spanProcessors: [
    // Reads OTEL_EXPORTER_OTLP_ENDPOINT. The timeout includes retries, and shutdown waits for it.
    new PrivateBatchSpanProcessor({ exporter: new OTLPTraceExporter({ timeoutMillis: 2000 }) }),
  ],
});
trace.setGlobalTracerProvider(tracing);

registerInstrumentations({
  instrumentations: [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: ({ url }) => url === '/healthz' || url === '/readyz',
      // No instrumentation knows the Nest router, so the route template comes from the request.
      applyCustomAttributesOnSpan(span, request) {
        const { method, route } = request as NodeRequest;
        if (!route) return;
        span.setAttribute('http.route', route.path);
        span.updateName(`${method} ${route.path}`);
      },
    }),
    new PgInstrumentation({ requireParentSpan: true }),
  ],
});

// Instrumentations see `require`, not `import`, of a built-in module. Loading them once here patches both, so the
// deprecated `--experimental-loader` of OpenTelemetry is not needed (it costs 60 MB, see RESULTS.md).
// shortcut: a client library that is published only as ES module would still need that loader.
const require = createRequire(import.meta.url);
require('node:http');
require('node:https');
syncBuiltinESMExports();
