import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import type { Config } from '../config.js';
import type { Db } from '../db/connection.js';
import type { FileRow, MessageDTO } from '../domain.js';
import { badRequest, notFound, payloadTooLarge } from '../lib/errors.js';
import type { FileStorage } from '../lib/storage.js';
import type { AuditService } from './audit.service.js';
import type { ChatsService } from './chats.service.js';
import type { MessagesService } from './messages.service.js';

export interface UploadInput {
  originalName: string;
  mimeType: string;
  size: number;
  tempPath: string;
}

export function sanitizeFileName(name: string): string {
  const base = path.basename(name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (base || 'file').slice(0, 255);
}

export class FilesService {
  constructor(
    private readonly db: Db,
    private readonly chats: ChatsService,
    private readonly messages: MessagesService,
    private readonly storage: FileStorage,
    private readonly audit: AuditService,
    private readonly config: Config,
  ) {}

  async saveUpload(
    chatId: number,
    uploaderId: number,
    input: UploadInput,
    caption?: string,
    ip?: string | null,
  ): Promise<MessageDTO> {
    this.chats.assertMember(chatId, uploaderId);

    if (input.size > this.config.maxFileSize) {
      throw payloadTooLarge(`Размер файла превышает лимит ${Math.round(this.config.maxFileSize / (1024 * 1024))} МБ`);
    }

    const storedName = randomUUID();
    const saved = await this.storage.saveFromTemp(input.tempPath, storedName);

    try {
      return this.messages.createFileMessage(
        chatId,
        uploaderId,
        {
          originalName: sanitizeFileName(input.originalName),
          storedName,
          mimeType: input.mimeType || 'application/octet-stream',
          size: saved.size,
        },
        caption,
        ip,
      );
    } catch (error) {
      await this.storage.delete(storedName).catch(() => undefined);
      throw error;
    }
  }

  getFileMeta(fileId: number, userId: number): FileRow {
    const file = this.db.get<FileRow>('SELECT * FROM files WHERE id = ?', fileId);
    if (!file) throw notFound('Файл не найден');
    this.chats.assertMember(file.chat_id, userId);
    return file;
  }

  /**
   * Access check is performed before a read stream is opened, so a user from
   * another chat never receives bytes of someone else's file.
   */
  getFileForDownload(fileId: number, userId: number, ip?: string | null): { file: FileRow; stream: ReadStream } {
    const file = this.getFileMeta(fileId, userId);
    if (!file.stored_name) throw badRequest('Файл повреждён');
    const stream = this.storage.createReadStream(file.stored_name);
    this.audit.log(userId, 'file.download', { fileId, chatId: file.chat_id, name: file.original_name }, ip);
    return { file, stream };
  }
}
