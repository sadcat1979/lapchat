export type Audience = number[] | 'all';

export interface RealtimeEvent {
  type: string;
  audience: Audience;
  payload: unknown;
}

export type EventListener = (event: RealtimeEvent) => void;

/**
 * Minimal in-process pub/sub used by domain services to notify the
 * WebSocket hub. Keeps services decoupled from transport details.
 */
export class EventBus {
  private listeners = new Set<EventListener>();

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: RealtimeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error('[events] listener failed', error);
      }
    }
  }
}
