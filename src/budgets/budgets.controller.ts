import { Controller, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { BudgetsService } from './budgets.service';

@Controller('budgets')
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.budgets.create(await readSession(req.headers.cookie), req.body);
    res.location(`/api/budgets/${result.budget.id}`);
    return result;
  }

  @Get()
  async byJob(@Req() req: Request) { return this.budgets.byJob(await readSession(req.headers.cookie), req.query); }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) { return this.budgets.get(await readSession(req.headers.cookie), id); }

  @Post(':id/versions')
  async revise(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.budgets.revise(await readSession(req.headers.cookie), id, req.body);
    res.location(`/api/budgets/${id}/versions/${result.version.id}`);
    return result;
  }

  @Get(':id/versions/:versionId')
  async version(@Param('id') id: string, @Param('versionId') versionId: string, @Req() req: Request) {
    return this.budgets.version(await readSession(req.headers.cookie), id, versionId);
  }

  @Put(':id/versions/:versionId')
  async update(@Param('id') id: string, @Param('versionId') versionId: string, @Req() req: Request) {
    return this.budgets.update(await readSession(req.headers.cookie), id, versionId, req.body);
  }

  @Post(':id/versions/:versionId/send')
  @HttpCode(200)
  async send(@Param('id') id: string, @Param('versionId') versionId: string, @Req() req: Request) {
    return this.budgets.send(await readSession(req.headers.cookie), id, versionId, req.body);
  }

  @Post(':id/versions/:versionId/decision')
  @HttpCode(200)
  async decide(@Param('id') id: string, @Param('versionId') versionId: string, @Req() req: Request) {
    return this.budgets.decide(await readSession(req.headers.cookie), id, versionId, req.body);
  }

  @Post(':id/versions/:versionId/link')
  @HttpCode(200)
  async link(@Param('id') id: string, @Param('versionId') versionId: string, @Req() req: Request) {
    return this.budgets.link(await readSession(req.headers.cookie), id, versionId, req.body);
  }
}
