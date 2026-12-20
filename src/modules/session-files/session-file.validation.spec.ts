import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import sharp from 'sharp';
import { deflateSync } from 'node:zlib';
import {
  pngFixture,
  uploadFixture,
} from '../../../test/helpers/session-files-fixtures';
import {
  MAX_SESSION_FILE_SIZE,
  normalizeSessionImage,
  SESSION_IMAGE_TYPE,
  sessionFileName,
} from './session-file.validation';

// ---------- Imágenes simuladas ----------
const base = (width = 6, height = 4) =>
  sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 28, g: 33, b: 64, alpha: 1 },
    },
  });
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data = Buffer.alloc(0)) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
/** PNG con chunks extra (texto de Recortes de Windows, gamma) antes de los datos. */
const pngWithChunks = (...extra: Buffer[]) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    ...extra,
    // Dos filas RGB de 2 px, cada una con byte de filtro 0 (None).
    chunk(
      'IDAT',
      deflateSync(Buffer.from([0, 9, 9, 9, 9, 9, 9, 0, 9, 9, 9, 9, 9, 9])),
    ),
    chunk('IEND'),
  ]);
};
const upload = (
  buffer: Buffer,
  originalname = 'captura.png',
  mimetype = 'image/png',
) =>
  normalizeSessionImage(
    uploadFixture({ buffer, size: buffer.length, originalname, mimetype }),
  );
const isWebp = (buf: Buffer) =>
  buf.toString('latin1', 0, 4) === 'RIFF' &&
  buf.toString('latin1', 8, 12) === 'WEBP';

/** WebP animado de dos cuadros (sharp ≥ 0.34 une cuadros con join.animated). */
async function animatedWebp() {
  const frame = (background: string) =>
    sharp({ create: { width: 4, height: 4, channels: 4, background } })
      .png()
      .toBuffer();
  return sharp([await frame('#f00'), await frame('#00f')], {
    join: { animated: true },
  })
    .webp()
    .toBuffer();
}

describe('Capturas de parte: cualquier imagen se guarda como WebP', () => {
  const accepted: [string, () => Promise<Buffer> | Buffer, [number, number]][] =
    [
      ['PNG RGBA 8 bits', () => base().png().toBuffer(), [6, 4]],
      ['PNG escala de grises', () => pngFixture(3, 2, 0), [3, 2]],
      ['PNG RGB', () => pngFixture(3, 2, 2), [3, 2]],
      ['PNG gris con alfa', () => pngFixture(3, 2, 4), [3, 2]],
      [
        'PNG con paleta (indexado)',
        () => base().png({ palette: true }).toBuffer(),
        [6, 4],
      ],
      [
        'PNG de 16 bits',
        () => base().toColourspace('rgb16').png().toBuffer(),
        [6, 4],
      ],
      [
        'PNG entrelazado (Adam7)',
        () => base().png({ progressive: true }).toBuffer(),
        [6, 4],
      ],
      [
        'PNG con texto y gamma (Recortes de Windows)',
        () =>
          pngWithChunks(
            chunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f])),
            chunk('tEXt', Buffer.from('Software\0Snipping Tool')),
          ),
        [2, 2],
      ],
      ['JPG', () => base(8, 5).jpeg({ quality: 90 }).toBuffer(), [8, 5]],
      [
        'JPG progresivo',
        () => base(8, 5).jpeg({ progressive: true }).toBuffer(),
        [8, 5],
      ],
      [
        'WebP con pérdida',
        () => base().webp({ quality: 80 }).toBuffer(),
        [6, 4],
      ],
      [
        'WebP sin pérdida',
        () => base().webp({ lossless: true }).toBuffer(),
        [6, 4],
      ],
      ['AVIF', () => base(16, 16).avif().toBuffer(), [16, 16]],
      ['TIFF', () => base().tiff().toBuffer(), [6, 4]],
      [
        'en el límite de 4096 px',
        () => base(4096, 1).png().toBuffer(),
        [4096, 1],
      ],
    ];
  it.each(accepted)(
    '%s: se convierte a WebP',
    async (_label, make, [width, height]) => {
      const result = await upload(await make());
      expect(result.mimetype).toBe(SESSION_IMAGE_TYPE);
      expect(isWebp(result.buffer)).toBe(true);
      expect(result.size).toBe(result.buffer.length);
      const meta = await sharp(result.buffer).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual([
        'webp',
        width,
        height,
      ]);
    },
  );

  it('decide por el contenido: un JPG enviado como image/png o con extensión .png se acepta', async () => {
    const jpg = await base().jpeg().toBuffer();
    const result = await upload(
      jpg,
      'Captura de pantalla (457).png',
      'image/png',
    );
    expect(isWebp(result.buffer)).toBe(true);
    expect(result.originalname).toBe('Captura de pantalla _457.webp');
    const unknownMime = await upload(
      jpg,
      'foto.jpg',
      'application/octet-stream',
    );
    expect(isWebp(unknownMime.buffer)).toBe(true);
  });

  it('aplica la orientación EXIF y descarta los metadatos', async () => {
    const rotated = await base(6, 2)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const result = await upload(rotated, 'celular.jpg', 'image/jpeg');
    const meta = await sharp(result.buffer).metadata();
    expect([meta.width, meta.height]).toEqual([2, 6]);
    expect(meta.orientation).toBeUndefined();
    expect(meta.exif).toBeUndefined();
  });

  it('una imagen pegada desde el portapapeles (image.png) se acepta y conserva un nombre seguro', async () => {
    const result = await upload(
      await base().png().toBuffer(),
      'captura pegada 2026-12-20 16-05-11.png',
    );
    expect(result.originalname).toBe('captura pegada 2026-12-20 16-05-11.webp');
  });

  const rejected: [string, () => Promise<Buffer> | Buffer, RegExp][] = [
    ['GIF', () => base().gif().toBuffer(), /No se aceptan GIF/],
    [
      'GIF disfrazado de .png',
      () =>
        Buffer.from(
          'R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
          'base64',
        ),
      /No se aceptan GIF/,
    ],
    [
      'HEIC de iPhone',
      () =>
        Buffer.concat([
          Buffer.from([0, 0, 0, 0x18]),
          Buffer.from('ftypheic'),
          Buffer.alloc(32),
        ]),
      /HEIC/,
    ],
    [
      'SVG',
      () =>
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
        ),
      /SVG/,
    ],
    [
      'SVG con declaración XML y BOM',
      () =>
        Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from('<?xml version="1.0"?><svg/>'),
        ]),
      /SVG/,
    ],
    ['PDF', () => Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\n'), /PDF/],
    [
      'texto',
      () => Buffer.from('esto no es una imagen'),
      /dañada o formato no admitido/,
    ],
    [
      'PNG truncado',
      () => pngFixture(8, 8).subarray(0, 40),
      /dañada o formato no admitido/,
    ],
    ['PNG de 4097 px', () => pngFixture(4097, 1, 0), /4096 px/],
    ['WebP animado', () => animatedWebp(), /animadas/],
  ];
  it.each(rejected)(
    '%s: se rechaza con un mensaje claro',
    async (_label, make, message) => {
      const buffer = await make();
      const attempt = upload(buffer);
      await expect(attempt).rejects.toThrow(BadRequestException);
      await expect(upload(buffer)).rejects.toThrow(message);
    },
  );

  it('rechaza archivos ausentes o con longitud falsificada', async () => {
    await expect(normalizeSessionImage()).rejects.toThrow(BadRequestException);
    await expect(
      normalizeSessionImage(uploadFixture({ size: 1 })),
    ).rejects.toThrow(BadRequestException);
  });

  it('aplica el límite de 10 MiB independientemente de multipart', async () => {
    await expect(
      normalizeSessionImage(uploadFixture({ size: MAX_SESSION_FILE_SIZE + 1 })),
    ).rejects.toThrow(PayloadTooLargeException);
  });
});

describe('Nombre de captura', () => {
  it.each([
    ['Captura de pantalla (456).png', 'Captura de pantalla _456.webp'],
    ['../image.png', 'image.webp'],
    ['evil.svg', 'evil.svg.webp'],
    ['.hidden.png', 'hidden.webp'],
    ['a\r\nb.png', 'a_b.webp'],
    ['a/b.png', 'a_b.webp'],
    ['a\\b.png', 'a_b.webp'],
    ['foto.JPG', 'foto.webp'],
    ['IMG_0001.HEIC', 'IMG_0001.webp'],
    ['()', 'captura.webp'],
    [`${'a'.repeat(180)}.png`, `${'a'.repeat(175)}.webp`],
  ])('limpia el nombre %j', (originalname, expected) => {
    expect(sessionFileName(originalname)).toBe(expected);
  });
  it('recupera nombres UTF-8 que multer entrega como latin1', () => {
    const originalname = Buffer.from('Clase de matemáticas ñ.png').toString(
      'latin1',
    );
    expect(sessionFileName(originalname)).toBe('Clase de matemáticas ñ.webp');
  });
});
