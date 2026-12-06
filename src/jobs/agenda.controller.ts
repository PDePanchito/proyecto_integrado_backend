import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { readSession } from '../auth/session-token';
import { JobsService } from './jobs.service';
@Controller('agenda')
export class AgendaController {
  constructor(private readonly jobs: JobsService) {}
  @Get()
  async list(@Req() req: Request) { return this.jobs.list(await readSession(req.headers.cookie), req.query, true); }
}
