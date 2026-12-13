import { Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { JobCostsExportService } from './job-costs-export.service';
import { JobCostsService } from './job-costs.service';
import { JobClosuresService } from './job-closures.service';

@Controller('jobs')
export class JobCostingController {
  constructor(
    private readonly costs: JobCostsService,
    private readonly closures: JobClosuresService,
    private readonly exporter: JobCostsExportService,
  ) {}

  @Get(':id/costs')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.costs.get(await readSession(req.headers.cookie), id, req.query);
  }

  @Get(':id/costs/export')
  async exportCosts(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const snapshot = await this.costs.getForExport(await readSession(req.headers.cookie), id, req.query);
    const { buffer, filename, contentType } = await this.exporter.render(snapshot, snapshot.format);
    res.set({
      'Cache-Control': 'no-store',
      'Content-Type': contentType,
      'Content-Length': String(buffer.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    res.send(buffer);
  }

  @Post(':id/close')
  @HttpCode(200)
  async close(@Param('id') id: string, @Req() req: Request) {
    return this.closures.close(await readSession(req.headers.cookie), id, req.body, req.query);
  }
}
