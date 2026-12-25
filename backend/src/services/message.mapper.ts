import type { Db } from '../db/connection.js';
import type { FileRow, MessageDTO, MessageReadDTO, MessageRow } from '../domain.js';

export interface MessageJoinedRow extends MessageRow {
  sender_login: string;
  sender_name: string;
}

export const MESSAGE_SELECT = `
  SELECT m.*, u.login AS sender_login, u.display_name AS sender_name
  FROM messages m
  JOIN users u ON u.id = m.sender_id
`;

/**
 * Enriches raw message rows with file attachments and read receipts.
 * Input rows must come from a query using MESSAGE_SELECT (sender joined).
 */
export function mapMessages(db: Db, rows: MessageJoinedRow[]): MessageDTO[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');

  const files = db.all<FileRow>(`SELECT * FROM files WHERE message_id IN (${placeholders})`, ...ids);
  const fileByMessage = new Map<number, FileRow>();
  for (const file of files) {
    if (file.message_id !== null) fileByMessage.set(file.message_id, file);
  }

  const reads = db.all<{
    message_id: number;
    user_id: number;
    read_at: string;
    display_name: string;
  }>(
    `SELECT mr.message_id, mr.user_id, mr.read_at, u.display_name
     FROM message_reads mr
     JOIN users u ON u.id = mr.user_id
     WHERE mr.message_id IN (${placeholders})
     ORDER BY mr.read_at, mr.user_id`,
    ...ids,
  );

  const readsByMessage = new Map<number, MessageReadDTO[]>();
  for (const read of reads) {
    const list = readsByMessage.get(read.message_id) ?? [];
    list.push({ userId: read.user_id, displayName: read.display_name, readAt: read.read_at });
    readsByMessage.set(read.message_id, list);
  }

  return rows.map((row) => {
    const file = fileByMessage.get(row.id);
    return {
      id: row.id,
      chatId: row.chat_id,
      senderId: row.sender_id,
      senderName: row.sender_name,
      senderLogin: row.sender_login,
      kind: row.kind,
      body: row.body,
      createdAt: row.created_at,
      file: file
        ? {
            id: file.id,
            name: file.original_name,
            mimeType: file.mime_type,
            size: file.size,
            url: `/api/files/${file.id}/download`,
          }
        : null,
      readBy: readsByMessage.get(row.id) ?? [],
    };
  });
}
