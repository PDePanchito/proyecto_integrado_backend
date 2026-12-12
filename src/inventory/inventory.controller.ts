import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { InventoryService, type Mutation, type Read } from './inventory.service';

@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}
  private async read(req: Request, kind: Read, id?: string) {
    return this.inventory.read(await readSession(req.headers.cookie), kind, req.query, id);
  }
  private async mutate(req: Request, res: Response, kind: Mutation, id?: string) {
    const result = await this.inventory.mutate(await readSession(req.headers.cookie), kind,
      req.originalUrl.split('?')[0], req.get('Idempotency-Key'), req.body, req.query, id);
    res.status(result.status);
    if (result.location) res.location(result.location);
    return result.body;
  }
  @Get('movements')
  movements(@Req() req: Request) { return this.read(req, 'movements'); }
  @Get('movements/:id')
  movement(@Req() req: Request, @Param('id') id: string) { return this.read(req, 'movement', id); }
  @Post('movements')
  create(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.mutate(req, res, 'movement'); }
  @Post('movements/:id/reversal-requests')
  requestReversal(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id') id: string) {
    return this.mutate(req, res, 'reversal', id);
  }
  @Get('reversal-requests')
  requests(@Req() req: Request) { return this.read(req, 'reversals'); }
  @Post('reversal-requests/:id/decision')
  @HttpCode(200)
  decideReversal(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id') id: string) {
    return this.mutate(req, res, 'reversalDecision', id);
  }
  @Get('counts')
  counts(@Req() req: Request) { return this.read(req, 'counts'); }
  @Get('counts/:id')
  count(@Req() req: Request, @Param('id') id: string) { return this.read(req, 'count', id); }
  @Post('counts')
  createCount(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.mutate(req, res, 'count'); }
  @Post('counts/:id/decision')
  @HttpCode(200)
  decideCount(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id') id: string) {
    return this.mutate(req, res, 'countDecision', id);
  }
  @Get('balances')
  balances(@Req() req: Request) { return this.read(req, 'balances'); }
  @Get('lookups')
  lookups(@Req() req: Request) { return this.read(req, 'lookups'); }
  @Post('warehouses')
  async createFirstWarehouse(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.inventory.createFirstWarehouse(await readSession(req.headers.cookie),
      req.get('Idempotency-Key'), req.body, req.query);
    res.status(result.status);
    return result.body;
  }
  @Delete('movements/:id')
  delete(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.immutable(req, res); }
  @Patch('movements/:id')
  async immutable(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try { await this.inventory.immutable(await readSession(req.headers.cookie)); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'MOVEMENT_IMMUTABLE') res.set('Allow', 'GET');
      throw error;
    }
  }
}
