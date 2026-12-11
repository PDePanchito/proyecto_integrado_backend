import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { ServiceSheetsService } from './service-sheets.service';
@Controller()
export class ServiceSheetsController {
  constructor(private readonly sheets: ServiceSheetsService) {}
  @Post('jobs/:jobId/service-sheets')
  async create(@Param('jobId') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.sheets.create(await readSession(req.headers.cookie), id, req.body, req.headers['idempotency-key'], req.query);
    res.status(result.status).location(result.location);
    return result.body;
  }
  @Get('jobs/:jobId/service-sheets')
  async list(@Param('jobId') id: string, @Req() req: Request) {
    return this.sheets.read(await readSession(req.headers.cookie), id, req.query, 'list');
  }
  @Get('service-sheets/:id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.sheets.read(await readSession(req.headers.cookie), id, req.query, 'detail');
  }
  @Get('service-sheets/:id/versions/:versionId')
  async version(@Param('id') id: string, @Param('versionId') version: string, @Req() req: Request) {
    return this.sheets.read(await readSession(req.headers.cookie), id, req.query, 'version', version);
  }
}
