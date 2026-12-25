import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, MessageSquareMore, Plus, Send, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../api';
import { toast } from '../toast';
import { useRealtime } from '../realtime';
import type { ForumTopicDetails, ForumTopicSummary, User } from '../types';
import { Avatar, EmptyState, Modal, Spinner } from './common';
import { formatDateTime } from '../utils';

export function ForumView({ user }: { user: User }) {
  const { client } = useRealtime();
  const [topics, setTopics] = useState<ForumTopicSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [openTopicId, setOpenTopicId] = useState<number | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const reload = useCallback(async () => {
    try {
      const result = await api<{ topics: ForumTopicSummary[] }>('/api/forum/topics');
      setTopics(result.topics);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const off = client.on('forum:changed', () => void reload());
    return () => off();
  }, [client, reload]);

  if (openTopicId !== null) {
    return (
      <TopicView
        topicId={openTopicId}
        user={user}
        onBack={() => {
          setOpenTopicId(null);
          void reload();
        }}
      />
    );
  }

  return (
    <div className="view-container">
      <header className="view-header">
        <h2>
          <MessageSquareMore size={20} /> Внутренний форум
        </h2>
        <button type="button" className="button primary" onClick={() => setShowCreate(true)}>
          <Plus size={16} /> Новая тема
        </button>
      </header>

      {loading ? (
        <Spinner label="Загрузка тем…" />
      ) : topics.length === 0 ? (
        <EmptyState icon={<MessageSquareMore size={36} />} title="Тем пока нет" hint="Создайте первую тему для обсуждения" />
      ) : (
        <ul className="card-list">
          {topics.map((topic) => (
            <li key={topic.id}>
              <button type="button" className="card-item" onClick={() => setOpenTopicId(topic.id)}>
                <span className="card-item-body">
                  <strong>{topic.title}</strong>
                  <span className="muted small">
                    {topic.authorName} · {formatDateTime(topic.createdAt)}
                  </span>
                </span>
                <span className="read-chip read">{topic.postsCount}сообщ.</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {showCreate && (
        <CreateTopicModal
          onClose={() => setShowCreate(false)}
          onCreated={(id) => {
            setShowCreate(false);
            setOpenTopicId(id);
          }}
        />
      )}
    </div>
  );
}

function CreateTopicModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ topic: ForumTopicDetails }>('/api/forum/topics', {
        method: 'POST',
        body: { title: title.trim(), body: body.trim() },
      });
      onCreated(result.topic.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Новая тема" onClose={onClose}>
      <label className="field">
        <span>Заголовок</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} autoFocus />
      </label>
      <label className="field">
        <span>Сообщение</span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={10000} rows={5} />
      </label>
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={onClose}>Отмена</button>
        <button type="button" className="button primary" disabled={busy || !title.trim() || !body.trim()} onClick={() => void submit()}>
          {busy ? 'Создание…' : 'Создать тему'}
        </button>
      </div>
    </Modal>
  );
}

function TopicView({ topicId, user, onBack }: { topicId: number; user: User; onBack: () => void }) {
  const [topic, setTopic] = useState<ForumTopicDetails | null>(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api<{ topic: ForumTopicDetails }>(`/api/forum/topics/${topicId}`);
      setTopic(result.topic);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [topicId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addReply(): Promise<void> {
    if (!reply.trim()) return;
    setBusy(true);
    try {
      await api(`/api/forum/topics/${topicId}/posts`, { method: 'POST', body: { body: reply.trim() } });
      setReply('');
      void load();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function deletePost(postId: number): Promise<void> {
    try {
      await api(`/api/forum/posts/${postId}`, { method: 'DELETE' });
      void load();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }

  async function deleteTopic(): Promise<void> {
    try {
      await api(`/api/forum/topics/${topicId}`, { method: 'DELETE' });
      onBack();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }

  if (error) return <div className="view-container"><p className="form-error">{error}</p><button type="button" className="button" onClick={onBack}>Назад</button></div>;
  if (!topic) return <div className="view-container"><Spinner /></div>;

  const canDeleteTopic = topic.authorId === user.id || user.role === 'admin';

  return (
    <div className="view-container">
      <header className="view-header">
        <button type="button" className="icon-button" onClick={onBack} title="К списку тем">
          <ArrowLeft size={18} />
        </button>
        <h2 className="topic-title">{topic.title}</h2>
        {canDeleteTopic && (
          <button type="button" className="icon-button danger" title="Удалить тему" onClick={() => void deleteTopic()}>
            <Trash2 size={17} />
          </button>
        )}
      </header>

      <article className="forum-topic-body">
        <p>{topic.body}</p>
        <span className="muted small">
          {topic.authorName} ({topic.authorLogin}) · {formatDateTime(topic.createdAt)}
        </span>
      </article>

      <div className="forum-posts">
        {topic.posts.map((post) => (
          <article key={post.id} className="forum-post">
            <Avatar id={post.authorId} name={post.authorName} size={32} />
            <div className="forum-post-body">
              <header>
                <strong>{post.authorName}</strong>
                <span className="muted small">{formatDateTime(post.createdAt)}</span>
                {(post.authorId === user.id || user.role === 'admin') && (
                  <button type="button" className="icon-button small danger" title="Удалить" onClick={() => void deletePost(post.id)}>
                    <Trash2 size={13} />
                  </button>
                )}
              </header>
              <p>{post.body}</p>
            </div>
          </article>
        ))}
      </div>

      <form
        className="composer forum-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void addReply();
        }}
      >
        <textarea
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder="Написать ответ…"
          rows={2}
          maxLength={10000}
        />
        <button type="submit" className="button primary" disabled={busy || !reply.trim()}>
          <Send size={15} /> Ответить
        </button>
      </form>
    </div>
  );
}
