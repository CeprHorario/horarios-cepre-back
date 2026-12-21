import { drawReplacementLetter } from './request-letter';
import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib';
import sharp, { type Metadata } from 'sharp';
import { ConfigService } from '@nestjs/config';
import { Storage } from '@google-cloud/storage';
import { createHash } from 'node:crypto';
import { replacementWord } from './request-word';
export const MAX_REQUEST_PDF = 2 * 1024 * 1024;
@Injectable()
export class RequestDocuments {
  private readonly logger = new Logger(RequestDocuments.name);
  private readonly storage: Storage;
  constructor(private readonly config: ConfigService) {
    const endpoint = config.get<string>('STORAGE_EMULATOR_HOST');
    this.storage = new Storage({
      projectId: config.get<string>('GOOGLE_CLOUD_PROJECT'),
      ...(endpoint
        ? { apiEndpoint: endpoint, useAuthWithCustomEndpoint: false }
        : {}),
    });
    if (endpoint)
      this.storage.baseUrl = endpoint.replace(/\/$/, '') + '/storage/v1';
  }
  async generate(
    fields: { label: string; value: string }[],
    evidence: Express.Multer.File[],
    compress: boolean,
  ) {
    if (!evidence.length || evidence.length > 5)
      throw new BadRequestException(
        'Adjunta entre una y cinco evidencias PDF, PNG o JPEG',
      );
    if (evidence.reduce((n, f) => n + f.buffer.length, 0) > 10 * 1024 * 1024)
      throw new PayloadTooLargeException(
        'Las evidencias de entrada superan 10 MB',
      );
    const doc=await PDFDocument.create();
    const {font,safe}=await drawReplacementLetter(doc,fields,evidence.map(file=>file.originalname));
    for (const file of evidence) {
      const bytes = file.buffer;
      if (bytes.subarray(0, 5).toString() === '%PDF-') {
        let source: PDFDocument;
        try {
          source = await PDFDocument.load(bytes, {
            ignoreEncryption: false,
            updateMetadata: false,
          });
        } catch {
          throw new BadRequestException('PDF ilegible, protegido o dañado');
        }
        if (source.getPageCount() > 20 || source.getPageCount() < 1)
          throw new BadRequestException(
            'Cada evidencia PDF admite de 1 a 20 páginas',
          );
        for (const [, object] of source.context.enumerateIndirectObjects())
          if (object instanceof PDFDict) {
            for (const key of [
              'JS',
              'JavaScript',
              'OpenAction',
              'AA',
              'EmbeddedFiles',
              'RichMediaContent',
            ])
              if (object.has(PDFName.of(key)))
                throw new BadRequestException(
                  'La evidencia PDF contiene acciones o archivos incrustados no permitidos',
                );
            const action = object.get(PDFName.of('S'));
            if (
              action?.toString() === '/Launch' ||
              action?.toString() === '/JavaScript'
            )
              throw new BadRequestException('PDF con acciones no permitidas');
          }
        const pages = await doc.copyPages(source, source.getPageIndices());
        pages.forEach((p) => doc.addPage(p));
      } else {
        const image = sharp(bytes, {
          limitInputPixels: 16_000_000,
          failOn: 'error',
        });
        let metadata: Metadata;
        try {
          metadata = await image.metadata();
        } catch {
          throw new BadRequestException(
            'La evidencia no es PDF, PNG o JPEG válido',
          );
        }
        if (!['png', 'jpeg'].includes(metadata.format ?? ''))
          throw new BadRequestException(
            'Solo se aceptan evidencias PDF, PNG o JPEG',
          );
        let embedded: Awaited<ReturnType<PDFDocument['embedPng']>>;
        try {
          // La cabecera puede ser válida y el contenido estar dañado: falla al decodificar.
          const optimized = compress
            ? await image
                .rotate()
                .resize({
                  width: 1800,
                  height: 2400,
                  fit: 'inside',
                  withoutEnlargement: true,
                })
                .jpeg({ quality: 70, mozjpeg: true })
                .toBuffer()
            : bytes;
          embedded =
            compress || metadata.format === 'jpeg'
              ? await doc.embedJpg(optimized)
              : await doc.embedPng(optimized);
        } catch (error) {
          // Solo un archivo ilegible es culpa del docente; agotamiento de memoria u otros errores HTTP siguen su curso.
          if (error instanceof HttpException) throw error;
          if ((error as { code?: string } | null)?.code === 'ENOMEM') throw error;
          this.logger.warn(`Evidencia ilegible: ${error instanceof Error ? error.message : String(error)}`);
          throw new BadRequestException(
            'La imagen de evidencia está dañada o no se puede leer',
            { cause: error },
          );
        }
        const p = doc.addPage([595, 842]),
          scale = Math.min(505 / embedded.width, 720 / embedded.height);
        p.drawText('Evidencia: ' + safe(file.originalname).slice(0, 70), {
          x: 45,
          y: 795,
          size: 10,
          font,
        });
        p.drawImage(embedded, {
          x: (595 - embedded.width * scale) / 2,
          y: 770 - embedded.height * scale,
          width: embedded.width * scale,
          height: embedded.height * scale,
        });
      }
    }
    doc.setTitle('Solicitud de reemplazo CEPRUNSA');
    doc.setProducer('CEPRUNSA');
    const bytes = Buffer.from(
      await doc.save({ useObjectStreams: compress, addDefaultPage: false }),
    );
    if (bytes.length > MAX_REQUEST_PDF)
      throw new PayloadTooLargeException(
        'El PDF final supera 2 MB. Activa la compresión o adjunta evidencias más pequeñas; no se ha registrado la solicitud',
      );
    return bytes;
  }
  word(fields:{label:string;value:string}[], evidence:Express.Multer.File[], teacher:boolean) {
    return replacementWord(fields,evidence,teacher);
  }
  async upload(schema: string, id: string, bytes: Buffer, format:'pdf'|'docx'='pdf') {
    const key = `operations/${schema}/${id}.${format}`,
      checksum = createHash('sha256').update(bytes).digest('hex');
    const object = this.storage
      .bucket(this.config.getOrThrow<string>('GCS_BUCKET'))
      .file(key);
    await object.save(bytes, {
      resumable: false,
      validation: false,
      preconditionOpts: { ifGenerationMatch: 0 },
      metadata: {
        contentType: format==='pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        cacheControl: 'private, no-store',
        metadata: { sha256: checksum },
      },
    });
    const [metadata] = await object.getMetadata();
    if (metadata.md5Hash !== createHash('md5').update(bytes).digest('base64'))
      throw new BadRequestException(
        'No coincide la integridad del documento almacenado',
      );
    if (!metadata.generation)
      throw new BadRequestException('No se confirmó el documento');
    return {
      key,
      generation: String(metadata.generation),
      checksum,
      size: bytes.length,
    };
  }
  async download(key: string, generation: string, checksum: string, maxBytes=MAX_REQUEST_PDF) {
    try {
      return await this.readDocument(key, generation, checksum, maxBytes);
    } catch (error) {
      // A restored filesystem emulator can assign new generations to identical
      // bytes. Never relax generation pinning against a real storage bucket.
      const localEmulator = this.config.get<string>('STORAGE_EMULATOR_HOST') === 'http://gcs:4443'
        && this.config.get<string>('GCS_BUCKET') === 'cepre-records-local'
        && this.config.get<string>('NODE_ENV') !== 'production';
      if (!localEmulator || Number((error as {code?:number})?.code) !== 404) throw error;
      return this.readDocument(key, undefined, checksum, maxBytes);
    }
  }
  private async readDocument(key: string, generation: string | undefined, checksum: string, maxBytes: number) {
    const file = this.storage
      .bucket(this.config.getOrThrow<string>('GCS_BUCKET'))
      .file(key, generation ? { generation } : undefined);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of file.createReadStream()) {
      const data = Buffer.from(chunk as Uint8Array);
      size += data.length;
      if (size > maxBytes)
        throw new PayloadTooLargeException('Documento inválido');
      chunks.push(data);
    }
    const bytes = Buffer.concat(chunks);
    if (createHash('sha256').update(bytes).digest('hex') !== checksum)
      throw new BadRequestException('No coincide la integridad del documento');
    return bytes;
  }
}
