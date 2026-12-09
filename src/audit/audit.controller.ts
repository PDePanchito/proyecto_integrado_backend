import { All, Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { AuditHistoryError } from './audit-history.error';
import { AuditHistoryService } from './audit-history.service';

@Controller('audit')
export class AuditController {
  constructor(private readonly history: AuditHistoryService) {}

  @Get('events')
  async events(@Req() req: Request) {
    return this.history.list(await readSession(req.headers.cookie), req.query);
  }

  @Get('events/:id')
  async event(@Req() req: Request, @Param('id') id: string) {
    return this.history.get(await readSession(req.headers.cookie), id, req.query);
  }

  @Get('actors')
  async actors(@Req() req: Request) {
    return this.history.actors(await readSession(req.headers.cookie), req.query);
  }

  // Declared after the GET routes, so Express only sends the other methods here.
  @All(['events', 'events/:id'])
  async immutable(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      await this.history.immutable(await readSession(req.headers.cookie));
    } catch (error) {
      if (error instanceof AuditHistoryError && error.code === 'AUDIT_IMMUTABLE') res.set('Allow', 'GET');
      throw error;
    }
  }
}
