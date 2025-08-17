// utils/sse.ts
export type ParsedSSE =
  | { delta: string }
  | { objects: any[] }
  | { done: true }
  | { start?: any }
  | { error: string }
  | { ttsAudio: string };   // <-- NUEVO

/** Lee Response.body (ReadableStream<Uint8Array>) y EMITE {delta}/{objects}/{done}/{ttsAudio} */
export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<ParsedSSE> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (!chunk.trim()) continue;

      // Parseamos event + data (puede venir en varias líneas "data:")
      let event = 'message';
      let dataText = '';
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataText += line.slice(5).trim();
      }

      let data: any = dataText;
      try { data = dataText ? JSON.parse(dataText) : {}; } catch { /* se queda string */ }

      // Normalizamos por tipo de evento
      if (event === 'delta') {
        // 1) Si llega TTS, lo emitimos aunque no haya texto
        if (typeof data === 'object' && data && typeof data.ttsAudio === 'string' && data.ttsAudio.length) {
          yield { ttsAudio: data.ttsAudio };
        }
        // 2) Emitimos delta de texto si llega
        const delta = typeof data === 'string' ? data : (data?.delta ?? '');
        if (delta) yield { delta };
      } else if (event === 'objects') {
        const objects = Array.isArray(data?.objects) ? data.objects
                       : Array.isArray(data) ? data
                       : [];
        if (objects.length) yield { objects };
      } else if (event === 'done') {
        yield { done: true };
      } else if (event === 'start') {
        yield { start: data };
      } else if (event === 'audio') {
        // Por si algún backend envía event: audio
        const b64 = (typeof data === 'string') ? data : (data?.ttsAudio ?? data?.audio ?? '');
        if (b64) yield { ttsAudio: b64 };
      } else {
        // Si llega algo no etiquetado, lo pasamos como delta de texto
        if (typeof data === 'string' && data) yield { delta: data };
      }
    }
  }
}
