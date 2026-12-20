import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import sharp, { type Metadata } from 'sharp';
import type {} from 'multer';

export const MAX_SESSION_FILE_SIZE = 10 * 1024 * 1024;
export const MAX_SESSION_IMAGE_SIDE = 4096;
/** Toda captura nueva se guarda como WebP; las antiguas conservan su content_type (PNG). */
export const SESSION_IMAGE_TYPE = 'image/webp';
const WEBP_QUALITY = 90;
/** Formatos que se decodifican (AVIF llega como heif con compresión av1). */
const ACCEPTED_FORMATS = new Set(['png', 'jpeg', 'webp', 'tiff', 'heif']);
/** Límites de decodificación: acotan memoria y tiempo frente a imágenes manipuladas. */
const DECODE = {
  limitInputPixels: MAX_SESSION_IMAGE_SIDE * MAX_SESSION_IMAGE_SIDE,
  failOn: 'error' as const,
  sequentialRead: true,
};

const REPLACEMENT = String.fromCharCode(0xfffd);

/**
 * Nombre descriptivo seguro para guardar como metadato (el objeto usa el id, no este nombre).
 * Multer entrega el nombre en latin1: se recupera UTF-8 cuando es válido. Los nombres por
 * defecto de Windows, como "Captura de pantalla (456).png", se limpian en vez de rechazarse.
 */
export function sessionFileName(raw: string): string {
  const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
  const name = utf8.includes(REPLACEMENT) ? raw : utf8;
  let base = name
    .normalize('NFC')
    .replace(/\.(png|jpe?g|webp|gif|bmp|avif|tiff?|heic)$/i, '')
    .replace(/[^\p{L}\p{N} _.-]+/gu, '_')
    .replace(/_+/g, '_')
    .replace(/^[\s._-]+|[\s._-]+$/g, '');
  if (!base) base = 'captura';
  while (Buffer.byteLength(`${base}.webp`) > 180) base = base.slice(0, -1);
  return `${base}.webp`;
}

/** Rechazos que se reconocen por la cabecera, antes de entregar bytes al decodificador. */
function rejectedByHeader(bytes: Buffer): string | null {
  const ascii = (from: number, to: number) =>
    bytes.toString('latin1', from, Math.min(to, bytes.length));
  if (/^GIF8[79]a$/.test(ascii(0, 6)))
    return 'No se aceptan GIF. Sube una captura PNG, JPG o WebP';
  if (ascii(0, 4) === '%PDF')
    return 'Es un PDF, no una imagen. Sube una captura de la clase';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (
      ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(
        brand,
      )
    )
      return 'La imagen está en formato HEIC (iPhone). Expórtala como JPG o PNG';
  }
  const start =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const text = ascii(start, start + 256)
    .trimStart()
    .toLowerCase();
  if (
    text.startsWith('<svg') ||
    (text.startsWith('<?xml') && text.includes('<svg'))
  )
    return 'Un SVG no es una captura. Sube una imagen PNG, JPG o WebP';
  return null;
}

const invalidImage = () =>
  new BadRequestException(
    'Imagen dañada o formato no admitido. Sube una captura PNG, JPG o WebP',
  );

/**
 * Decide por el contenido (no por la extensión ni el MIME): decodifica con límites, aplica la
 * orientación EXIF, descarta metadatos y re-codifica a WebP. Así cualquier captura válida
 * (PNG de cualquier tipo, JPG, WebP, AVIF, TIFF) queda guardada en un único formato.
 */
export async function normalizeSessionImage(
  file?: Express.Multer.File,
): Promise<Express.Multer.File> {
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length)
    throw new BadRequestException('Se requiere una imagen');
  if (
    file.size > MAX_SESSION_FILE_SIZE ||
    file.buffer.length > MAX_SESSION_FILE_SIZE
  )
    throw new PayloadTooLargeException('Máximo 10 MiB');
  if (file.size !== file.buffer.length)
    throw new BadRequestException('Tamaño de archivo inválido');
  const header = rejectedByHeader(file.buffer);
  if (header) throw new BadRequestException(header);
  let meta: Metadata;
  try {
    meta = await sharp(file.buffer, DECODE).metadata();
  } catch {
    throw invalidImage();
  }
  if (!meta.format || !ACCEPTED_FORMATS.has(meta.format))
    throw new BadRequestException(
      'Formato no admitido. Sube una captura PNG, JPG o WebP',
    );
  if (meta.format === 'heif' && meta.compression !== 'av1')
    throw new BadRequestException(
      'La imagen está en formato HEIC (iPhone). Expórtala como JPG o PNG',
    );
  if ((meta.pages ?? 1) > 1)
    throw new BadRequestException(
      'No se aceptan imágenes animadas ni de varias páginas',
    );
  if (
    !meta.width ||
    !meta.height ||
    meta.width > MAX_SESSION_IMAGE_SIDE ||
    meta.height > MAX_SESSION_IMAGE_SIDE
  )
    throw new BadRequestException(
      `La imagen debe tener como máximo ${MAX_SESSION_IMAGE_SIDE} px por eje`,
    );
  let data: Buffer;
  try {
    data = await sharp(file.buffer, DECODE)
      .rotate()
      .webp({ quality: WEBP_QUALITY })
      .timeout({ seconds: 10 })
      .toBuffer();
  } catch {
    throw invalidImage();
  }
  if (data.length > MAX_SESSION_FILE_SIZE)
    throw new PayloadTooLargeException(
      'Convertida a WebP supera 10 MiB. Recorta la captura',
    );
  return {
    ...file,
    buffer: data,
    size: data.length,
    mimetype: SESSION_IMAGE_TYPE,
    originalname: sessionFileName(file.originalname ?? ''),
  };
}
