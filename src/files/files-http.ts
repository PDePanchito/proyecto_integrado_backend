import type { INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { Transform } from 'node:stream';
import { readSession } from '../auth/session-token';
import { requestOrigin } from '../http/request-origin';
import { FilesService } from './files.service';
import { FilesError } from './files.error';
import { invalidFile } from './files-input';
import { MAX_FILE_BYTES } from './file-processing';

// Bound both retained buffers and in-flight decoding; excess requests never enter Multer.
let accepting = 0;
function multipart(req: Request, res: Response, next: NextFunction) {
  if (accepting >= 4) return next(new FilesError('FILE_PROCESSING_BUSY'));
  accepting++;
  let released = false;
  const release = () => { if (!released) { released = true; accepting--; } };
  res.once('finish', release);
  res.once('close', release);
  let bytes = 0;
  // Bounded overhead allows an exact 8 MiB file plus its finite fields and multipart headers.
  const envelope = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    bytes += chunk.length;
    callback(bytes > MAX_FILE_BYTES + 16 * 1024 ? new FilesError('PAYLOAD_TOO_LARGE') : null, chunk);
  } });
  const stream = Object.assign(envelope, { headers: req.headers }) as unknown as Request;
  const abort = () => envelope.destroy(new FilesError('BAD_REQUEST'));
  req.once('aborted', abort);
  req.once('error', abort);
  const timer = setTimeout(abort, 30000);
  const parse = multer({ storage: multer.memoryStorage(), limits: {
    fileSize: MAX_FILE_BYTES, files: 2, fields: 8, parts: 10, fieldSize: 100, fieldNameSize: 30,
  } }).single('file');
  let completed = false;
  parse(stream, res, error => {
    completed = true;
    clearTimeout(timer);
    req.removeListener('aborted', abort);
    req.removeListener('error', abort);
    req.unpipe(envelope);
    if (error) {
      req.resume();
      if (error instanceof FilesError) return next(error);
      if (error instanceof multer.MulterError) {
        if (['LIMIT_FILE_SIZE', 'LIMIT_FIELD_VALUE', 'LIMIT_FIELD_KEY', 'LIMIT_PART_COUNT', 'LIMIT_FIELD_COUNT'].includes(error.code)) {
          return next(new FilesError('PAYLOAD_TOO_LARGE'));
        }
        try { invalidFile(error.field ?? 'file', error.code === 'LIMIT_UNEXPECTED_FILE' && error.field !== 'file'
          ? 'UNEXPECTED_PARAMETER' : 'DUPLICATE'); } catch (failure) { return next(failure); }
      }
      return next(new FilesError('BAD_REQUEST'));
    }
    req.body = stream.body;
    req.file = stream.file;
    next();
  });
  if (!completed) {
    if (req.aborted) abort();
    else req.pipe(envelope);
  }
}

export function configureFilesHttp(app: INestApplication) {
  const checkOrigin = requestOrigin();
  const parseJson = json({ strict: false, limit: '100kb' });
  app.use('/api/files', async (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    const mutation = ['POST', 'DELETE', 'PATCH', 'PUT'].includes(req.method);
    try {
      // In particular, excluded roles get 404 before ids, query, content type or body are inspected.
      await app.get(FilesService).authorize(await readSession(req.headers.cookie), mutation ? 'write' : 'read');
      const root = req.path.replace(/\/$/, '') === '';
      if (mutation) {
        checkOrigin(req);
        const type = req.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (type !== (req.method === 'POST' && root ? 'multipart/form-data' : 'application/json')) {
          throw new FilesError('UNSUPPORTED_MEDIA_TYPE');
        }
      }
      if ((!root || mutation) && Object.keys(req.query).length) invalidFile('query', 'UNEXPECTED_PARAMETER');
      if (!mutation && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) invalidFile('body', 'UNEXPECTED_PARAMETER');
      if (req.method === 'POST' && root) return multipart(req, res, next);
      if (mutation) return parseJson(req, res, next);
      next();
    } catch (error) { next(error); }
  });
}
