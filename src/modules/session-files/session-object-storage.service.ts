import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Storage } from '@google-cloud/storage';
import { createHash } from 'node:crypto';
import { MAX_SESSION_FILE_SIZE } from './session-file.validation';

@Injectable()
export class SessionObjectStorage {
  private readonly storage: Storage;
  constructor(private readonly config: ConfigService) {
    const endpoint = config.get<string>('STORAGE_EMULATOR_HOST');
    this.storage = new Storage({
      projectId: config.get<string>('GOOGLE_CLOUD_PROJECT'),
      ...(endpoint
        ? { apiEndpoint: endpoint, useAuthWithCustomEndpoint: false }
        : {}),
    });
    // SDK 7.16 treats STORAGE_EMULATOR_HOST as a complete JSON API base URL,
    // unlike apiEndpoint. Normalize it without modifying process-wide environment.
    if (endpoint)
      this.storage.baseUrl = `${endpoint.replace(/\/$/, '')}/storage/v1`;
  }

  bucketName() {
    return this.config.getOrThrow<string>('GCS_BUCKET');
  }

  async upload(
    bucket: string,
    objectName: string,
    bytes: Buffer,
    checksum: string,
    contentType = 'image/png',
    timeout = 10000,
  ): Promise<string> {
    const object = this.storage.bucket(bucket).file(objectName);
    // SDK checksum-failure cleanup can delete objects. Verify MD5 ourselves; retain all objects on failure.
    await object.save(bytes, {
      resumable: false,
      validation: false,
      timeout,
      preconditionOpts: { ifGenerationMatch: 0 },
      metadata: {
        contentType,
        cacheControl: 'private, no-store',
        metadata: { sha256: checksum },
      },
    });
    const metadata = object.metadata;
    const generation = metadata.generation;
    if (
      typeof generation !== 'string' ||
      !/^\d+$/.test(generation) ||
      metadata.md5Hash !== createHash('md5').update(bytes).digest('base64')
    ) {
      throw new Error('Storage returned an invalid generation or checksum');
    }
    return generation;
  }

  async download(
    bucket: string,
    objectName: string,
    generation: string,
    timeout = 10000,
  ): Promise<Buffer> {
    const stream = this.storage
      .bucket(bucket)
      .file(objectName, { generation })
      .createReadStream({ validation: false });
    const chunks: Buffer[] = [];
    let size = 0;
    let hasResponse = false;
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    stream.once('response', () => {
      hasResponse = true;
      // ponytail: SDK 7.16 pipes after emitting response. Drain late bytes
      // without buffering or cutting concurrent requests via its shared agent.
      // Replace this bounded drain with transport cancellation when supported.
      if (expired) {
        drainTimer = setTimeout(() => stream.destroy(), 10000);
        drainTimer.unref();
      }
    });
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error('Storage read timed out'));
        if (hasResponse) stream.destroy();
      }, timeout);
      timer.unref();
    });
    const read = async () => {
      try {
        for await (const chunk of stream as AsyncIterable<unknown>) {
          if (!Buffer.isBuffer(chunk))
            throw new Error('Unexpected storage response');
          size += chunk.length;
          if (size > MAX_SESSION_FILE_SIZE)
            throw new Error('Storage object too large');
          if (!expired) chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      } finally {
        clearTimeout(drainTimer);
      }
    };
    try {
      return await Promise.race([deadline, read()]);
    } finally {
      clearTimeout(timer);
      chunks.length = 0;
    }
  }
}
