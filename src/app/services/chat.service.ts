import { Injectable } from '@angular/core';
import { environment } from '../../environments/environment';
import { ChatPayload, StreamDelta } from '../models/chat';
import { readSSE } from '../utils/sse';

export interface PredictionResponse {
  prediction?: string;
  label?: string;
  index?: number;
  score?: number;
}

export type Detection = {
  label: string;
  box?: { x: number; y: number; w: number; h: number };
};

export interface DetectionResponse {
  image?: string;          // dataURL con recuadros dibujados
  detections: Detection[]; // [{ label, score?, box }]
  summary?: string;        // resumen en texto
}

@Injectable({ providedIn: 'root' })
export class ChatService {
  /**
   * Streaming del chat (OpenAI via SSE)
   */
  async *streamChat(payload: ChatPayload): AsyncGenerator<StreamDelta> {
    const base = (environment.BACKEND_OPENAI_URL || 'http://localhost:8080').replace(/\/+$/, '');
    const url  = /\/chat-stream$/.test(base) ? base : `${base}/chat-stream`;

    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (e: any) {
      yield { error: e?.message || 'No se pudo conectar al servidor.' };
      return;
    }

    if (!resp.ok || !resp.body) {
      let msg = `HTTP ${resp.status}`;
      try { msg += ` ${await resp.text()}`; } catch {}
      yield { error: msg };
      return;
    }

    for await (const evt of readSSE(resp.body)) {
      yield evt as StreamDelta;
    }
  }

  // ===================== CLASIFICACIÓN (FLASK LOCAL) =====================

  async classifyImageGCP(imageBase64: string): Promise<string> {
    return this.classifyImageLocalFromDataUrl(imageBase64);
  }

  async classifyImageLocalFromDataUrl(dataUrl: string, filename = 'upload.jpg'): Promise<string> {
    const file = this.dataUrlToFile(dataUrl, filename);
    return this.classifyImageLocalFromFile(file);
  }

  async classifyImageLocalFromFile(file: File): Promise<string> {
    const base = (environment.BACKEND_GCP_URL || 'http://127.0.0.1:5000').replace(/\/+$/, '');
    const url = `${base}/predict`;

    const form = new FormData();
    form.append('file', file, file.name);

    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        body: form,
        headers: { Accept: 'application/json' }
      });
    } catch (e: any) {
      throw new Error(`fetch error: ${e?.message ?? 'Network error'}`);
    }

    const text = await resp.text().catch(() => '');
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${text}`);

    let data: PredictionResponse = {};
    try { data = text ? JSON.parse(text) : {}; } catch {}
    const label = (data.prediction ?? data.label) as string | undefined;
    if (!label) throw new Error('Respuesta inválida del backend');
    return label;
  }

  // ===================== DETECCIÓN LOCAL (FLASK) =====================

  async detectObjectsLocalFromDataUrl(dataUrl: string, filename = 'upload.jpg'): Promise<Detection[]> {
    const file = this.dataUrlToFile(dataUrl, filename);
    return this.detectObjectsLocalFromFile(file);
  }

  async detectObjectsLocalFromFile(file: File): Promise<Detection[]> {
    const base = (environment.BACKEND_GCP_URL || 'http://127.0.0.1:5000').replace(/\/+$/, '');
    const url = `${base}/detect_boxes`;

    const form = new FormData();
    form.append('file', file, file.name);

    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        body: form,
        headers: { Accept: 'application/json' }
      });
    } catch (e: any) {
      throw new Error(`fetch error: ${e?.message ?? 'Network error'}`);
    }

    const text = await resp.text().catch(() => '');
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${text}`);

    let data: { detections?: Detection[] } = {};
    try { data = text ? JSON.parse(text) : {}; } catch {}
    const arr = Array.isArray(data.detections) ? data.detections : [];
    return arr;
  }

  async getAnnotatedImageLocalFromDataUrl(dataUrl: string, filename = 'upload.jpg'): Promise<string> {
    const file = this.dataUrlToFile(dataUrl, filename);
    return this.getAnnotatedImageLocalFromFile(file);
  }

  async getAnnotatedImageLocalFromFile(file: File): Promise<string> {
    const base = (environment.BACKEND_GCP_URL || 'http://127.0.0.1:5000').replace(/\/+$/, '');
    const url = `${base}/detect`;

    const form = new FormData();
    form.append('file', file, file.name);

    let resp: Response;
    try {
      resp = await fetch(url, { method: 'POST', body: form });
    } catch (e: any) {
      throw new Error(`fetch error: ${e?.message ?? 'Network error'}`);
    }

    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const blob = await resp.blob();
    return this.blobToDataUrl(blob);
  }

  // -------- STREAM de detección local (Flask /detect_stream) --------
  async *detectObjectsLocalStreamFromDataUrl(dataUrl: string, filename = 'upload.jpg'): AsyncGenerator<any> {
    const file = this.dataUrlToFile(dataUrl, filename);
    const base = (environment.BACKEND_GCP_URL || 'http://127.0.0.1:5000').replace(/\/+$/, '');
    const url  = `${base}/detect_stream`;

    const form = new FormData();
    form.append('file', file, file.name);

    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        body: form,
        headers: { 'Accept': 'text/event-stream' }
      });
    } catch (e: any) {
      yield { error: e?.message ?? 'Network error' };
      return;
    }

    if (!resp.ok || !resp.body) {
      let msg = `HTTP ${resp.status}`;
      try { msg += ` ${await resp.text()}`; } catch {}
      yield { error: msg };
      return;
    }

    for await (const evt of readSSE(resp.body)) {
      yield evt as any;
    }
  }

  // ===================== DETECCIÓN CON OPENAI (backend Node) =====================

  async detectObjectsOpenAIFromDataUrl(dataUrl: string, filename = 'upload.jpg'): Promise<DetectionResponse> {
    const file = this.dataUrlToFile(dataUrl, filename);
    return this.detectObjectsOpenAIFromFile(file);
  }

  async detectObjectsOpenAIFromFile(file: File): Promise<DetectionResponse> {
    const baseRaw = (environment.BACKEND_OPENAI_URL || 'http://localhost:8080').replace(/\/+$/, '');
    const base = baseRaw.replace(/\/chat-stream$/, '');
    const url = `${base}/vision-detect`;

    const form = new FormData();
    form.append('file', file, file.name);

    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        body: form,
        headers: { Accept: 'application/json' }
      });
    } catch (e: any) {
      throw new Error(`fetch error: ${e?.message ?? 'Network error'}`);
    }

    const text = await resp.text().catch(() => '');

    if (resp.status === 404) {
      const label = await this.classifyImageOpenAIFromFile(file);
      return {
        detections: [{ label }],
        image: undefined,
        summary: `Objeto principal: ${label}`
      };
    }

    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${text}`);

    let data: DetectionResponse = { detections: [] };
    try { data = text ? JSON.parse(text) : { detections: [] }; } catch {}
    if (!Array.isArray(data.detections)) data.detections = [];
    return data;
  }

  // ===================== CLASIFICACIÓN CON OPENAI (backend Node) =====================

  async classifyImageOpenAIFromDataUrl(dataUrl: string, filename = 'upload.jpg'): Promise<string> {
    const file = this.dataUrlToFile(dataUrl, filename);
    return this.classifyImageOpenAIFromFile(file);
  }

  async classifyImageOpenAIFromFile(file: File): Promise<string> {
    const baseRaw = (environment.BACKEND_OPENAI_URL || 'http://localhost:8080').replace(/\/+$/, '');
    const base = baseRaw.replace(/\/chat-stream$/, '');
    const url = `${base}/vision-label`;

    const form = new FormData();
    form.append('file', file, file.name);

    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        body: form,
        headers: { Accept: 'application/json' }
      });
    } catch (e: any) {
      throw new Error(`fetch error: ${e?.message ?? 'Network error'}`);
    }

    const text = await resp.text().catch(() => '');
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${text}`);

    let data: PredictionResponse = {};
    try { data = text ? JSON.parse(text) : {}; } catch {}
    const label = (data.prediction ?? data.label) as string | undefined;
    if (!label) throw new Error('Respuesta inválida del backend');
    return label;
  }

  // ===================== DETECCIÓN EN CLOUD RUN (nuevo) =====================

  async detectObjectsCloudFromDataUrl(dataUrl: string, filename = 'upload.jpg'): Promise<DetectionResponse> {
    const file = this.dataUrlToFile(dataUrl, filename);
    return this.detectObjectsCloudFromFile(file);
  }

  /**
   * Envía la imagen al endpoint Cloud Run indicado en environment.BACKEND_GCP_DETECT_URL.
   * Espera formatos comunes y los normaliza a { detections:[{label, box?}], summary }.
   */
  async detectObjectsCloudFromFile(file: File): Promise<DetectionResponse> {
    const base = (environment.BACKEND_GCP_DETECT_URL || '').replace(/\/+$/, '');
    if (!base) throw new Error('BACKEND_GCP_DETECT_URL no configurado');

    // Intentamos primero raíz (POST /), si falla probamos /detect y /detect_boxes.
    const candidates = [base, `${base}/detect`, `${base}/detect_boxes`];

    const form = new FormData();
    form.append('file', file, file.name);

    let lastErr = '';
    for (const url of candidates) {
      try {
        const resp = await fetch(url, {
          method: 'POST',
          body: form,
          headers: { Accept: 'application/json' }
        });

        const text = await resp.text().catch(() => '');
        if (!resp.ok) { lastErr = `HTTP ${resp.status} ${text}`; continue; }

        const data = text ? JSON.parse(text) : {};

        // Normalización de formas comunes
        let detections: Detection[] = [];

        if (Array.isArray(data)) {
          // p.ej. [{label, x,y,w,h}] o [{class, bbox:[x,y,w,h]}]
          detections = this.normalizeArrayDetections(data);
        } else if (Array.isArray(data?.detections)) {
          detections = this.normalizeArrayDetections(data.detections);
        } else if (Array.isArray(data?.objects)) {
          detections = this.normalizeArrayDetections(data.objects);
        } else if (typeof data?.label === 'string') {
          detections = [{ label: String(data.label) }];
        }

        const names = detections.map(d => d.label).filter(Boolean);
        const summary = names.length ? `Objetos detectados: ${names.join(', ')}.` : 'No se detectaron objetos.';

        return { image: data?.image, detections, summary };
      } catch (e: any) {
        lastErr = e?.message || 'Network/parse error';
      }
    }
    throw new Error(`Cloud Run detect error: ${lastErr || 'sin respuesta válida'}`);
  }

  private normalizeArrayDetections(arr: any[]): Detection[] {
    const clamp = (v: any) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
    return arr.map((o: any) => {
      const label = String(o?.label ?? o?.name ?? o?.class ?? 'objeto');
      // Intentar distintas estructuras de bbox
      let box: Detection['box'] | undefined;

      if (o?.box && typeof o.box === 'object') {
        box = {
          x: clamp(o.box.x), y: clamp(o.box.y),
          w: clamp(o.box.w ?? o.box.width), h: clamp(o.box.h ?? o.box.height)
        };
      } else if (Array.isArray(o?.bbox) && o.bbox.length >= 4) {
        // [x,y,w,h] ya en porcentaje
        box = { x: clamp(o.bbox[0]), y: clamp(o.bbox[1]), w: clamp(o.bbox[2]), h: clamp(o.bbox[3]) };
      }
      return { label, box };
    });
  }

  // ===================== Utilidades =====================

  /** dataURL -> File */
  private dataUrlToFile(dataUrl: string, filename: string): File {
    const [header, b64] = dataUrl.split(',');
    const mime = (header?.match(/data:(.*?);base64/) || [])[1] || 'image/jpeg';
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new File([u8], filename, { type: mime });
  }

  /** Blob -> dataURL (para imagen anotada de /detect) */
  private blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = e => resolve(String(e.target?.result || ''));
      reader.onerror = () => reject(new Error('blobToDataUrl failed'));
      reader.readAsDataURL(blob);
    });
  }
}
