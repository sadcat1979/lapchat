import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { onToast, type ToastItem } from '../toast';
import { avatarColor, classNames, initials } from '../utils';

export function Avatar({ id, name, size = 40, online }: { id: number; name: string; size?: number; online?: boolean }) {
  return (
    <span className="avatar" style={{ width: size, height: size, background: avatarColor(id), fontSize: size * 0.38 }}>
      {initials(name)}
      {online !== undefined && <span className={classNames('avatar-status', online ? 'online' : 'offline')} />}
    </span>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={classNames('modal', wide && 'modal-wide')}>
        <div className="modal-header">
          <h3>{title}</h3>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Закрыть">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-wrap">
      <span className="spinner" />
      {label && <span className="muted">{label}</span>}
    </div>
  );
}

export function EmptyState({ icon, title, hint }: { icon?: ReactNode; title: string; hint?: string }) {
  return (
    <div className="empty-state">
      {icon}
      <p className="empty-title">{title}</p>
      {hint && <p className="muted">{hint}</p>}
    </div>
  );
}

export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const idRef = useRef(0);

  useEffect(
    () =>
      onToast((toastItem) => {
        const id = idRef.current++;
        setItems((prev) => [...prev, { ...toastItem, id }]);
        window.setTimeout(() => {
          setItems((prev) => prev.filter((t) => t.id !== id));
        }, 4500);
      }),
    [],
  );

  return (
    <div className="toasts">
      {items.map((item) => (
        <div key={item.id} className={classNames('toast', `toast-${item.kind}`)}>
          {item.text}
        </div>
      ))}
    </div>
  );
}
