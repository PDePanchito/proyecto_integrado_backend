import { Controller, Get, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { JobsService } from './jobs.service';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}
  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.jobs.create(await readSession(req.headers.cookie), req.body, req.headers['idempotency-key']);
    res.status(result.status).location(result.location);
    return result.body;
  }
  @Get()
  async list(@Req() req: Request) { return this.jobs.list(await readSession(req.headers.cookie), req.query); }
  @Get('assignable-accounts')
  async assignable(@Req() req: Request) { return this.jobs.assignable(await readSession(req.headers.cookie), req.query); }
  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) { return this.jobs.get(await readSession(req.headers.cookie), id); }
  @Patch(':id')
  async patch(@Param('id') id: string, @Req() req: Request) { return this.jobs.patch(await readSession(req.headers.cookie), id, req.body); }
  @Put(':id/assignments')
  async assign(@Param('id') id: string, @Req() req: Request) { return this.jobs.assign(await readSession(req.headers.cookie), id, req.body); }
}
