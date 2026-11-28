import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { File } from './file.entity';
import { FilesError } from './files.error';
import { invalidFile } from './files-input';

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
let processing = 0;
export const checksum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function mime(bytes: Buffer): File['contentType'] {
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  throw new FilesError('UNSUPPORTED_MEDIA_TYPE');
}
function validPdf(bytes: Buffer) {
  const text = bytes.toString('latin1');
  const end = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text);
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(text) || !end || !/\d{1,10}\s+\d{1,10}\s+obj\b[\s\S]*?endobj/.test(text)) return false;
  const offset = Number(end[1]);
  if (!Number.isSafeInteger(offset) || offset < 9 || offset >= end.index) return false;
  const xref = text.slice(offset, end.index);
  return (/^xref\s/.test(xref) && /trailer\s*<<[\s\S]*\/Root\s+\d{1,10}\s+\d{1,10}\s+R\b/.test(xref))
    || (/^\d{1,10}\s+\d{1,10}\s+obj\b/.test(xref) && /\/Type\s*\/XRef\b/.test(xref) && /\/Root\s+\d{1,10}\s+\d{1,10}\s+R\b/.test(xref));
}
function imageEnvelope(bytes: Buffer, contentType: string) {
  if (contentType === 'image/jpeg' && !bytes.subarray(-2).equals(Buffer.from([255, 217]))) invalidFile('file');
  if (contentType === 'image/webp' && (bytes.length < 12 || bytes.readUInt32LE(4) + 8 !== bytes.length)) invalidFile('file');
  if (contentType === 'image/png') {
    let offset = 8, ended = false;
    while (offset + 12 <= bytes.length) {
      const size = bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8);
      if (type === 'acTL') invalidFile('file');
      offset += size + 12;
      if (offset > bytes.length) invalidFile('file');
      if (type === 'IEND') { ended = size === 0 && offset === bytes.length; break; }
    }
    if (!ended) invalidFile('file');
  }
}
export async function processFile(bytes: Buffer, slot: File['slot']) {
  if (bytes.length > MAX_FILE_BYTES) throw new FilesError('PAYLOAD_TOO_LARGE');
  if (!bytes.length) invalidFile('file');
  let contentType = mime(bytes);
  const kind: File['kind'] = slot === 'document' ? 'document' : slot === 'signature' ? 'signature' : 'photo';
  if ((kind === 'document' && contentType !== 'application/pdf')
    || (kind !== 'document' && contentType === 'application/pdf')
    || (kind === 'signature' && contentType === 'image/jpeg')) throw new FilesError('UNSUPPORTED_MEDIA_TYPE');
  if (kind === 'document') {
    if (!validPdf(bytes)) invalidFile('file');
    return { bytes, contentType, kind };
  }
  if (processing >= 2) throw new FilesError('FILE_PROCESSING_BUSY');
  processing++;
  try {
    imageEnvelope(bytes, contentType);
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 40_000_000, animated: true }).timeout({ seconds: 10 });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > 40_000_000
      || (metadata.pages ?? 1) !== 1) invalidFile('file');
    // stats fully decodes even when a conforming JPEG or signature will retain its original bytes.
    await image.stats();
    if (kind === 'photo' && (contentType !== 'image/jpeg' || Math.max(metadata.width, metadata.height) > 900
      || bytes.length > MAX_PHOTO_BYTES || metadata.orientation || metadata.exif || metadata.icc || metadata.iptc || metadata.xmp)) {
      bytes = await image.rotate().resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' }).jpeg({ quality: 70 }).toBuffer();
      contentType = 'image/jpeg';
    }
    if (kind === 'photo' && bytes.length > MAX_PHOTO_BYTES) throw new FilesError('PAYLOAD_TOO_LARGE');
    return { bytes, contentType, kind };
  } catch (error) {
    if (error instanceof FilesError) throw error;
    invalidFile('file');
  } finally { processing--; }
}
