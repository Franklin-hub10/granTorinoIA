import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import OpenAI, { toFile } from 'openai';

const app = express();

// CORS + JSON
app.use(cors({ origin: ['http://localhost:4200', 'http://127.0.0.1:4200'], credentials: true }));
app.use(express.json({ limit: '25mb' }));

// ==== helpers SSE ====
function sseHead(res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
}
function sseSend(res, event, payload) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}
function writeSSE(res, event, obj) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

// ==== OpenAI client ====
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const PORT = process.env.PORT || 8080;

// ====== Helpers visión/audio ======
function imgPartFromDataUrl(dataUrl) {
  // Chat Completions multimodal: type 'image_url'
  return { type: 'image_url', image_url: { url: dataUrl } };
}

async function openaiVisionClassify(imageDataUrl) {
  // ⚠️ ahora devuelve descripción breve (dinámico)
  const messages = [
    {
      role: 'system',
      content:
        'Eres un experto en visión. Describe la imagen en español de forma breve y natural (1–2 frases). ' +
        'Menciona qué es y algún detalle relevante. Si dudas, dilo.'
    },
    {
      role: 'user',
      content: [ imgPartFromDataUrl(imageDataUrl), { type: 'text', text: 'Describe esta imagen de forma breve.' } ]
    }
  ];
  const r = await client.chat.completions.create({
    model: process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
    messages,
    temperature: 0.5
  });
  return r.choices[0]?.message?.content?.trim() || 'No estoy seguro de lo que muestra.';
}

// —— NUEVO: streaming de detección ——
// Emite por SSE:
//   - durante el stream: eventos "delta" con líneas tipo "- objeto @ x=..% y=..% w=..% h=..%"
//   - al final: evento "objects" con {objects:[{label, box:{x,y,w,h}}...]}, en porcentajes 0..100
async function openaiVisionDetectStream(imageDataUrl, res) {
  const sys =
    'Eres un detector de objetos. Responde en español, de forma estricta.\n' +
    '1) Mientras analizas la imagen, VE listando (una por línea) los objetos encontrados con el formato EXACTO:\n' +
    '- <etiqueta> @ x=<X>% y=<Y>% w=<W>% h=<H>%\n' +
    '   * Usa porcentajes ENTEROS 0..100 (coordenadas relativas a la imagen).\n' +
    '   * Si hay animales, usa etiquetas como: perro, gato, ave, etc.\n' +
    '   * Si no estás 100% seguro, igual propone la mejor hipótesis con cajas aproximadas.\n' +
    '2) Al terminar de listar, escribe una línea que diga exactamente: JSON:\n' +
    '   y a continuación SOLO un JSON compacto con esta estructura EXACTA:\n' +
    '   {"objects":[{"label":"pizza","box":{"x":10,"y":20,"w":40,"h":30}}, ...]}\n' +
    '   (sin texto adicional después del JSON).';

  const messages = [
    { role: 'system', content: sys },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: imageDataUrl } },
        { type: 'text', text: 'Detecta objetos y coordenadas (en %). Sigue el formato solicitado.' }
      ]
    }
  ];

  // 1) STREAMING de texto (líneas - objeto ...)
  const stream = await client.chat.completions.create({
    model: process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
    messages,
    temperature: 0,
    stream: true,
    // max_tokens opcional para alargar si corta pronto:
    // max_tokens: 600,
  });

  let full = '';
  for await (const chunk of stream) {
    const delta = chunk.choices?.[0]?.delta?.content || '';
    if (delta) {
      full += delta;
      // Envía lo que llega en vivo
      writeSSE(res, 'delta', { delta });
    }
  }

  // 2) Intentar extraer el JSON del final
  let objectsSent = false;
  const m = full.match(/JSON:\s*({[\s\S]+})/);
  if (m) {
    try {
      const parsed = JSON.parse(m[1]);
      const objs = Array.isArray(parsed.objects) ? parsed.objects : [];
      const norm = objs.map(o => {
        const b = o.box || {};
        const clamp = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
        return { label: String(o.label ?? '').trim() || 'objeto',
                 box: { x: clamp(b.x), y: clamp(b.y), w: clamp(b.w), h: clamp(b.h) } };
      });
      writeSSE(res, 'objects', { objects: norm });
      objectsSent = true;
    } catch { /* sigue con fallback */ }
  }

  // 3) Fallback: pedir SOLO JSON en una segunda llamada (no-streaming)
  if (!objectsSent) {
    const sysJSON =
      'Devuelve SOLO un JSON compacto con la forma {"objects":[{"label":"...","box":{"x":10,"y":20,"w":40,"h":30}},...]}. ' +
      'Coordenadas en PORCENTAJE enteros 0..100. Sin texto extra.';
    const r2 = await client.chat.completions.create({
      model: process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: sysJSON },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: imageDataUrl } },
            { type: 'text', text: 'Solo JSON con objetos y cajas (x,y,w,h en % enteros 0..100).' }
          ]
        }
      ],
      temperature: 0,
      response_format: { type: 'json_object' }
    });

    try {
      const txt = r2.choices?.[0]?.message?.content || '{}';
      const parsed = JSON.parse(txt);
      const objs = Array.isArray(parsed.objects) ? parsed.objects : [];
      const clamp = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
      const norm = objs.map(o => ({
        label: String(o.label ?? '').trim() || 'objeto',
        box: { x: clamp(o.box?.x), y: clamp(o.box?.y), w: clamp(o.box?.w), h: clamp(o.box?.h) }
      }));
      writeSSE(res, 'objects', { objects: norm });

      if (norm.length === 0) {
        writeSSE(res, 'delta', { delta: 'No se detectaron objetos.\n' });
      }
    } catch {
      writeSSE(res, 'delta', { delta: 'No se detectaron objetos.\n' });
    }
  }
}

// ================== /vision-label (OpenAI) ==================
const upload = multer({ storage: multer.memoryStorage() });

app.post('/vision-label', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se encontró el archivo' });

    const mime = req.file.mimetype || 'image/jpeg';
    const b64  = req.file.buffer.toString('base64');
    const dataUrl = `data:${mime};base64,${b64}`;

    const label = await openaiVisionClassify(dataUrl);
    return res.json({ prediction: label });
  } catch (err) {
    console.error('[POST /vision-label]', err);
    return res.status(500).json({ error: 'Fallo al clasificar la imagen' });
  }
});

// ====== (Opcional) Proxys GCP existentes (sin cambios) ======
app.post('/gcp/classify', async (req, res) => {
  try {
    const { imageBase64 } = req.body || {};
    if (!imageBase64) return res.status(400).send('imageBase64 requerido');

    const url = process.env.GCP_CLASSIFY_URL;
    if (!url) return res.status(500).send('GCP_CLASSIFY_URL no configurada');

    const gr = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: imageBase64 })
    });

    if (!gr.ok) {
      const txt = await gr.text().catch(() => '');
      return res.status(502).send(`GCP classify error: ${txt || gr.status}`);
    }

    const data = await gr.json().catch(() => ({}));
    const label = data.label ?? data.prediction ?? data.result ?? 'Etiqueta no disponible';
    const score = data.score ?? data.confidence;

    sseHead(res);
    const texto = score != null ? `Etiqueta: ${label} (conf: ${Math.round(score * 100) / 100})`
                                : `Etiqueta: ${label}`;
    sseSend(res, 'delta', { delta: texto });
    sseSend(res, 'done', { done: true });
    res.end();
  } catch (e) {
    res.status(500).send(String(e));
  }
});

app.post('/gcp/detect', async (req, res) => {
  try {
    const { imageBase64 } = req.body || {};
    if (!imageBase64) return res.status(400).send('imageBase64 requerido');

    const url = process.env.GCP_DETECT_URL;
    if (!url) return res.status(500).send('GCP_DETECT_URL no configurada');

    const gr = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: imageBase64 })
    });

    if (!gr.ok) {
      const txt = await gr.text().catch(() => '');
      return res.status(502).send(`GCP detect error: ${txt || gr.status}`);
    }

    const data = await gr.json().catch(() => ({}));
    const objects = Array.isArray(data.objects) ? data.objects : [];

    sseHead(res);
    const nombres = objects.map(o => o.label).filter(Boolean);
    const texto = nombres.length ? `Detectados: ${nombres.join(', ')}` : 'No se detectaron objetos.';
    sseSend(res, 'delta', { delta: texto, objects });
    sseSend(res, 'done', { done: true });
    res.end();
  } catch (e) {
    res.status(500).send(String(e));
  }
});

// ====== Transcripción (Whisper) y TTS ======
async function openaiTranscribe(audioBase64) {
  // Convierte base64 -> File compatible con SDK
  const buffer = Buffer.from(audioBase64, 'base64');
  const file = await toFile(buffer, 'audio.webm', { type: 'audio/webm' });

  // Usa Whisper-1 (o gpt-4o-transcribe si lo prefieres)
  const response = await client.audio.transcriptions.create({
    file,
    model: 'whisper-1',
    response_format: 'text'
  });

  // En el SDK v4, el campo de texto viene como `text` (string)
  const text = (response?.text ?? '').toString().trim();
  return text || '(sin transcripción)';
}

async function openaiTTS(text) {
  const speech = await client.audio.speech.create({
    model: 'tts-1',       // o 'tts-1-hd'
    voice: 'nova',        // alloy | echo | fable | onyx | nova | shimmer
    input: text
  });

  const buffer = Buffer.from(await speech.arrayBuffer());
  return buffer.toString('base64');
}

// ====== CHAT STREAM ======
app.post('/chat-stream', async (req, res) => {
  const { message, imageBase64, audioBase64, settings } = req.body || {};
  const provider = settings?.provider || 'openai';

  sseHead(res);

  try {
    // 1) Visión
    if (imageBase64 && settings?.visionMode && settings.visionMode !== 'none') {
      if (provider === 'gcp') {
        // aquí podrías redirigir a tus endpoints GCP si quisieras
      } else {
        if (settings.visionMode === 'classify') {
          const desc = await openaiVisionClassify(imageBase64);
          writeSSE(res, 'delta', { delta: `🖼️ ${desc}\n` });
          // seguimos con chat si además hay texto del usuario...
        } else if (settings.visionMode === 'detect') {
          // —— STREAMING detección —— (texto incremental + JSON final con boxes)
          await openaiVisionDetectStream(imageBase64, res);
          writeSSE(res, 'done', { done: true });
          res.end();
          return; // no mezclamos con chat para este caso
        }
      }
    }

    // 2) Audio
    let finalUserMsg = message || '';
    if (audioBase64) {
      if (settings?.audioMode === 'transcribe') {
        const text = await openaiTranscribe(audioBase64);
        finalUserMsg = (finalUserMsg ? finalUserMsg + '\n\n' : '') + `Transcripción: ${text}`;
        writeSSE(res, 'delta', { delta: `(🎙 ${text})\n` });
      } else {
        finalUserMsg = (finalUserMsg ? finalUserMsg + '\n\n' : '') + '[Audio del usuario adjunto]';
      }
    }

    // 3) Texto (OpenAI)
    if (provider === 'gcp') {
      writeSSE(res, 'delta', { delta: 'Estás usando GCP (placeholder de prueba). ' });
    } else {
      const sys = `Rol: Asistente del restaurante Grand Torino. Responde en español con tono cercano-profesional.`;
      const parts = [{ type: 'text', text: finalUserMsg || 'Hola' }];
      if (imageBase64 && (!settings || settings.visionMode === 'none')) {
        parts.unshift({ type: 'image_url', image_url: { url: imageBase64 } });
      }

      const completion = await client.chat.completions.create({
        model: process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: sys },
          { role: 'user',   content: parts }
        ],
        temperature: 0.3,
        stream: true
      });

      let full = '';
      for await (const chunk of completion) {
        const delta = chunk.choices?.[0]?.delta?.content || '';
        if (delta) {
          full += delta;
          writeSSE(res, 'delta', { delta });
        }
      }

      // 4) TTS opcional
      if (settings?.voiceReply && full.trim()) {
        try {
          const b64 = await openaiTTS(full);
          // Espaciadores para separar el texto del binario en front que parsea SSE como deltas
          for (let i = 0; i < 20; i++) writeSSE(res, 'delta', { delta: '' });
          writeSSE(res, 'delta', { ttsAudio: b64 });
        } catch {}
      }
    }

    writeSSE(res, 'done', { done: true });
    res.end();
  } catch (e) {
    writeSSE(res, 'done', { done: true });
    res.end();
  }
});

app.listen(PORT, () => console.log('OpenAI chat-stream on', PORT));
