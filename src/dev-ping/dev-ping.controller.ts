import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { Allow } from '../caller.guard.js';
import { DevPingService } from './dev-ping.service.js';

const pingSchema = z.strictObject({ id: z.uuid() });

@Controller('dev/ping')
@Allow('everybody')
export class DevPingController {
  constructor(private readonly pings: DevPingService) {}

  @Post()
  @HttpCode(202)
  ping(@Body({ schema: pingSchema }) { id }: z.infer<typeof pingSchema>) {
    return this.pings.ping(id);
  }
}
