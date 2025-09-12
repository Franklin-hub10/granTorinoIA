import { Injectable } from '@angular/core';
import { environment } from '../../environments/environment';

export type StreamDelta = { delta?: string; done?: boolean; error?: string };
export type StreamInit  = { system: 'init'; thread_id: string };
export type StreamEvent = StreamDelta | StreamInit;

@Injectable({ providedIn: 'root' })
export class ChatService {
  private base = environment.BACKEND_URL.replace(/\/+$/, '');
  private sessionId = this.ensureSessionId();

  private ensureSessionId(): string {
    const key = 'gt_session_id';
    let id = localStorage.getItem(key);
    if (!id) {
      id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem(key, id);
    }
    return id;
  }

  /** Envía mensaje al backend y lee NDJSON; opcionalmente mantiene contexto con thread_id. */
  async *streamChat(payload: { message: string; thread_id?: string | null }): AsyncGenerator<StreamEvent, void, unknown> {
    const body: any = {
      orq_id: environment.GT_ORQUESTADOR,
      message: payload.message,
      sessionId: this.sessionId,
    };
    if (payload.thread_id) body.thread_id = payload.thread_id;

    const res = await fetch(`${this.base}/chat-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} en /chat-stream`);
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += dec.decode(value, { stream: true });

      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;

        try {
          const obj = JSON.parse(line);
          // El servidor manda primero { thread_id } cuando crea el hilo
          if (Object.prototype.hasOwnProperty.call(obj, 'thread_id')) {
            yield { system: 'init', thread_id: String(obj.thread_id) };
            continue;
          }
          if (obj.error) { yield { error: obj.error }; return; }
          if (obj.delta) yield { delta: obj.delta };
          if (obj.done)  { yield { done: true }; return; }
        } catch {
          // ignora líneas no JSON
        }
      }
    }

    yield { done: true };
  }
}
