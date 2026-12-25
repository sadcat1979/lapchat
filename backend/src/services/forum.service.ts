import type { Db } from '../db/connection.js';
import type { ForumPostDTO, ForumTopicDetailsDTO, ForumTopicSummaryDTO, Role } from '../domain.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import type { AuditService } from './audit.service.js';
import type { EventBus } from './events.js';

interface TopicRow {
  id: number;
  title: string;
  body: string;
  author_id: number;
  created_at: string;
}

interface PostJoinedRow {
  id: number;
  topic_id: number;
  author_id: number;
  author_name: string;
  author_login: string;
  body: string;
  created_at: string;
}

export interface ForumActor {
  id: number;
  role: Role;
}

export class ForumService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: EventBus,
  ) {}

  listTopics(): ForumTopicSummaryDTO[] {
    return this.db.all<{
      id: number;
      title: string;
      author_id: number;
      author_name: string;
      created_at: string;
      posts_count: number;
      last_activity_at: string;
    }>(
      `SELECT t.id, t.title, t.author_id, u.display_name AS author_name, t.created_at,
              (SELECT COUNT(*) FROM forum_posts p WHERE p.topic_id = t.id) AS posts_count,
              COALESCE((SELECT MAX(p.created_at) FROM forum_posts p WHERE p.topic_id = t.id), t.created_at) AS last_activity_at
       FROM forum_topics t
       JOIN users u ON u.id = t.author_id
       ORDER BY last_activity_at DESC, t.id DESC`,
    ).map((row) => ({
      id: row.id,
      title: row.title,
      authorId: row.author_id,
      authorName: row.author_name,
      createdAt: row.created_at,
      postsCount: row.posts_count,
      lastActivityAt: row.last_activity_at,
    }));
  }

  createTopic(authorId: number, input: { title: string; body: string }): ForumTopicDetailsDTO {
    const title = this.normalizeTitle(input.title);
    const body = this.normalizeBody(input.body);
    const now = new Date().toISOString();
    const result = this.db.run(
      'INSERT INTO forum_topics (title, body, author_id, created_at) VALUES (?, ?, ?, ?)',
      title,
      body,
      authorId,
      now,
    );
    this.audit.log(authorId, 'forum.topic_create', { topicId: result.lastInsertRowid });
    this.emitChanged();
    return this.getTopic(result.lastInsertRowid);
  }

  getTopic(topicId: number): ForumTopicDetailsDTO {
    const topic = this.db.get<TopicRow & { author_name: string; author_login: string }>(
      `SELECT t.*, u.display_name AS author_name, u.login AS author_login
       FROM forum_topics t JOIN users u ON u.id = t.author_id
       WHERE t.id = ?`,
      topicId,
    );
    if (!topic) throw notFound('Тема не найдена');

    const posts = this.db.all<PostJoinedRow>(
      `SELECT p.id, p.topic_id, p.author_id, u.display_name AS author_name, u.login AS author_login, p.body, p.created_at
       FROM forum_posts p JOIN users u ON u.id = p.author_id
       WHERE p.topic_id = ?
       ORDER BY p.id`,
      topicId,
    );

    return {
      id: topic.id,
      title: topic.title,
      body: topic.body,
      authorId: topic.author_id,
      authorName: topic.author_name,
      authorLogin: topic.author_login,
      createdAt: topic.created_at,
      posts: posts.map((p) => this.toPostDTO(p)),
    };
  }

  addPost(topicId: number, authorId: number, body: string): ForumPostDTO {
    const topic = this.db.get<TopicRow>('SELECT * FROM forum_topics WHERE id = ?', topicId);
    if (!topic) throw notFound('Тема не найдена');
    const normalized = this.normalizeBody(body);
    const now = new Date().toISOString();
    const result = this.db.run(
      'INSERT INTO forum_posts (topic_id, author_id, body, created_at) VALUES (?, ?, ?, ?)',
      topicId,
      authorId,
      normalized,
      now,
    );
    this.audit.log(authorId, 'forum.post_create', { topicId, postId: result.lastInsertRowid });
    this.emitChanged();
    const row = this.db.get<PostJoinedRow>(
      `SELECT p.id, p.topic_id, p.author_id, u.display_name AS author_name, u.login AS author_login, p.body, p.created_at
       FROM forum_posts p JOIN users u ON u.id = p.author_id
       WHERE p.id = ?`,
      result.lastInsertRowid,
    )!;
    return this.toPostDTO(row);
  }

  deleteTopic(topicId: number, actor: ForumActor): void {
    const topic = this.db.get<TopicRow>('SELECT * FROM forum_topics WHERE id = ?', topicId);
    if (!topic) throw notFound('Тема не найдена');
    if (topic.author_id !== actor.id && actor.role !== 'admin') {
      throw forbidden('Удалить тему может только автор или администратор');
    }
    this.db.run('DELETE FROM forum_topics WHERE id = ?', topicId);
    this.audit.log(actor.id, 'forum.topic_delete', { topicId });
    this.emitChanged();
  }

  deletePost(postId: number, actor: ForumActor): void {
    const post = this.db.get<{ id: number; topic_id: number; author_id: number }>(
      'SELECT id, topic_id, author_id FROM forum_posts WHERE id = ?',
      postId,
    );
    if (!post) throw notFound('Сообщение не найдено');
    if (post.author_id !== actor.id && actor.role !== 'admin') {
      throw forbidden('Удалить сообщение может только автор или администратор');
    }
    this.db.run('DELETE FROM forum_posts WHERE id = ?', postId);
    this.audit.log(actor.id, 'forum.post_delete', { topicId: post.topic_id, postId });
    this.emitChanged();
  }

  private toPostDTO(row: PostJoinedRow): ForumPostDTO {
    return {
      id: row.id,
      topicId: row.topic_id,
      authorId: row.author_id,
      authorName: row.author_name,
      authorLogin: row.author_login,
      body: row.body,
      createdAt: row.created_at,
    };
  }

  private normalizeTitle(title: string): string {
    const normalized = title.trim();
    if (normalized.length < 1 || normalized.length > 150) {
      throw badRequest('Заголовок темы должен содержать от 1 до 150 символов');
    }
    return normalized;
  }

  private normalizeBody(body: string): string {
    const normalized = body.trim();
    if (normalized.length < 1) throw badRequest('Текст не может быть пустым');
    if (normalized.length > 10000) throw badRequest('Текст не должен превышать 10000 символов');
    return normalized;
  }

  private emitChanged(): void {
    this.events.emit({ type: 'forum:changed', audience: 'all', payload: {} });
  }
}
