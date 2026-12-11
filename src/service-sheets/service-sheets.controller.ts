import { Controller, Get, HttpCode, Param, Patch, Post, Req, Res } from '@nestjs/common';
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
  @Get('service-sheet-options')
  async options(@Req() req: Request) {
    return this.sheets.options(await readSession(req.headers.cookie), req.query);
  }
  @Patch('service-sheets/:id')
  async patch(@Param('id') id: string, @Req() req: Request) {
    return this.sheets.patch(await readSession(req.headers.cookie), id, req.body, req.query);
  }
  @Get('service-sheets/:id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.sheets.read(await readSession(req.headers.cookie), id, req.query, 'detail');
  }
  @Post('service-sheets/:id/submit')
  @HttpCode(200)
  async submit(@Param('id') id: string, @Req() req: Request) {
    return this.sheets.submit(await readSession(req.headers.cookie), id, req.body, req.headers['idempotency-key'], req.query);
  }
  @Get('service-sheets/:id/versions/:versionId')
  async version(@Param('id') id: string, @Param('versionId') version: string, @Req() req: Request) {
    return this.sheets.read(await readSession(req.headers.cookie), id, req.query, 'version', version);
  }
  @Get('service-sheets/:id/versions/:versionId/evidence')
  async evidence(@Param('id') id: string, @Param('versionId') version: string, @Req() req: Request) {
    return this.sheets.read(await readSession(req.headers.cookie), id, req.query, 'evidence', version);
  }
  @Post('service-sheets/:id/corrections')
  async correct(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.sheets.correct(await readSession(req.headers.cookie), id, req.body, req.headers['idempotency-key'], req.query);
    res.status(result.status).location(result.location);
    return result.body;
  }
}
