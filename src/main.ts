import { tracing } from './tracing.js'; // stays first, see tracing.ts
import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { NestFactory } from '@nestjs/core';
import { type NestNodeApplication, NodeAdapter } from '@nestjs/platform-node';
import { diag, DiagLogLevel } from '@opentelemetry/api';
import { AppModule } from './app.module.js';
import { type Config, loadConfig } from './config.js';
import { JsonLogger } from './logger.js';

const logger = new JsonLogger();
const ignore = () => {};

let config: Config;
try {
  config = loadConfig(process.env);
} catch (error) {
  logger.error((error as Error).message);
  process.exit(1);
}

diag.setLogger(
  {
    error: (message) => logger.warn(`OpenTelemetry: ${message}`),
    warn: ignore,
    info: ignore,
    debug: ignore,
    verbose: ignore,
  },
  DiagLogLevel.ERROR,
);

const app = await NestFactory.create<NestNodeApplication>(AppModule.forRoot(config), new NodeAdapter(), {
  logger,
  bodyParser: false,
});
// Nest would also accept a form and ignore a body of any other type. Here every body is read as JSON or gets a 400.
app.useBodyParser('json', { type: () => true, strict: false });

// The longest parts of a stop follow each other: a Kafka consumer gets 6 s at most, then sending the last traces takes up to 2 s.
async function stop(): Promise<void> {
  logger.log('Stopping');
  setTimeout(() => {
    logger.error('A request did not end in time');
    process.exit(1);
  }, 8000).unref();
  await app.close(); // no new connections, waits for running requests, then closes the database
  // The time limit of the exporter starts when the collector has taken the connection, so it does not end a stop by itself.
  const sent = tracing
    .shutdown()
    .catch(ignore) // the collector may be away; diag has logged it
    .then(() => true);
  if (!(await Promise.race([sent, sleep(2000, false)]))) logger.warn('The last traces were not sent in time');
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());

const server = await app.listen(config.PORT);
logger.log(`Listening on port ${(server.address() as AddressInfo).port}`);
