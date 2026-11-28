import { Controller, Delete, Get, HttpCode, Logger, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readSession } from '../auth/session-token';
import { FilesError } from './files.error';
import { FilesService } from './files.service';

function disconnect(res: Response) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  return { signal: controller.signal, cleanup: () => res.removeListener('close', abort) };
}
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}
  @Post()
  async upload(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const connection = disconnect(res);
    try {
      const result = await this.files.upload(await readSession(req.headers.cookie), req.body, req.file, req.query, connection.signal);
      res.location(result.location);
      return result.body;
    } finally { connection.cleanup(); }
  }
  @Get()
  async list(@Req() req: Request) { return this.files.list(await readSession(req.headers.cookie), req.query); }
  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.files.get(await readSession(req.headers.cookie), id, req.query);
  }
  @Get(':id/content')
  async content(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const connection = disconnect(res);
    try {
      const { row, body } = await this.files.content(await readSession(req.headers.cookie), id, req.query, connection.signal);
      res.set({ 'Content-Type': row.contentType, 'Content-Length': String(row.byteSize), 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': row.kind === 'document' ? `attachment; filename="file-${row.id}.pdf"` : 'inline' });
      let size = 0;
      let last: Buffer | undefined;
      const hash = createHash('sha256');
      const integrity = new Transform({ transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        hash.update(chunk);
        if (size > row.byteSize) return done(new FilesError('STORAGE_UNAVAILABLE'));
        if (chunk.length) { if (last) this.push(last); last = chunk; }
        done();
      }, flush(done) {
        if (size !== row.byteSize || hash.digest('hex') !== row.checksumSha256) return done(new FilesError('STORAGE_UNAVAILABLE'));
        if (last) this.push(last);
        done();
      } });
      try { await pipeline(body, integrity, res, { signal: connection.signal }); }
      catch {
        Logger.warn('File content stream interrupted.', 'Files');
        res.destroy();
      }
    } finally { connection.cleanup(); }
  }
  @Post(':id/links')
  @HttpCode(200)
  async attach(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const row = await this.files.attach(await readSession(req.headers.cookie), id, req.body, req.query);
    res.location(`/api/files/${row.id}`);
    return row;
  }
  @Delete(':id')
  @HttpCode(204)
  async delete(@Param('id') id: string, @Req() req: Request) {
    await this.files.delete(await readSession(req.headers.cookie), id, req.body, req.query);
  }
}
