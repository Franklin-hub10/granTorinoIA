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
function writeSSE(res, event, obj) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

// ==== OpenAI client ====
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const PORT = process.env.PORT || 8080;

// ====== Utilidades ======
function dataUrlParts(str) {
  if (typeof str !== 'string') return null;
  if (!str.startsWith('data:')) return null;
  const [head, b64] = str.split(',', 2);
  const mime = (head.match(/^data:(.*?);base64$/) || [])[1] || 'application/octet-stream';
  return { mime, b64 };
}
function guessExt(mime) {
  if (!mime) return 'bin';
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('mp3')) return 'mp3';
  if (mime.includes('m4a')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  return 'bin';
}

// ================== VISIÓN ==================
function imgPartFromDataUrl(dataUrl) {
  return { type: 'image_url', image_url: { url: dataUrl } };
}

async function openaiVisionClassify(imageDataUrl) {
  const messages = [
    { role: 'system', content: 'Eres experto en visión. Describe brevemente la imagen en español (1–2 frases).' },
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

// —— STREAM de detección (para visionMode=detect) ——
async function openaiVisionDetectStream(imageDataUrl, res) {
  const sys =
    'Eres un detector de objetos. Responde en español.\n' +
    '1) Mientras analizas, lista líneas con "- <etiqueta> @ x=<X>% y=<Y>% w=<W>% h=<H>%".\n' +
    '2) Luego escribe "JSON:" y SOLO {"objects":[{"label":"...","box":{"x":10,"y":20,"w":40,"h":30}},...]} (enteros 0..100).';

  const messages = [
    { role: 'system', content: sys },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: imageDataUrl } },
        { type: 'text', text: 'Detecta objetos y coordenadas (en %).' }
      ]
    }
  ];

  const stream = await client.chat.completions.create({
    model: process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
    messages,
    temperature: 0,
    stream: true,
  });

  let full = '';
  for await (const chunk of stream) {
    const delta = chunk.choices?.[0]?.delta?.content || '';
    if (delta) {
      full += delta;
      writeSSE(res, 'delta', { delta });
    }
  }

  // Intentar extraer JSON de objetos
  let sent = false;
  const m = full.match(/JSON:\s*({[\s\S]+})/);
  if (m) {
    try {
      const parsed = JSON.parse(m[1]);
      const objs = Array.isArray(parsed.objects) ? parsed.objects : [];
      const clamp = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
      const norm = objs.map(o => ({
        label: String(o.label ?? '').trim() || 'objeto',
        box: { x: clamp(o.box?.x), y: clamp(o.box?.y), w: clamp(o.box?.w), h: clamp(o.box?.h) }
      }));
      writeSSE(res, 'objects', { objects: norm });
      sent = true;
    } catch {}
  }

  if (!sent) writeSSE(res, 'delta', { delta: 'No se detectaron objetos.\n' });
}

// —— NO-STREAM: detección JSON para /vision-detect ——
async function openaiVisionDetectJSON(imageDataUrl) {
  const sys =
    'Devuelve SOLO {"objects":[{"label":"...","box":{"x":10,"y":20,"w":40,"h":30}},...]}. Coordenadas en porcentaje enteros 0..100.';
  const r = await client.chat.completions.create({
    model: process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
    messages: [
      { role: 'system', content: sys },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: imageDataUrl } },
          { type: 'text', text: 'Solo JSON con objetos (x,y,w,h en % enteros 0..100).' }
        ]
      }
    ],
    temperature: 0,
    response_format: { type: 'json_object' }
  });

  let detections = [];
  try {
    const parsed = JSON.parse(r.choices?.[0]?.message?.content || '{}');
    const objs = Array.isArray(parsed.objects) ? parsed.objects : [];
    const clamp = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
    detections = objs.map(o => ({
      label: String(o.label ?? '').trim() || 'objeto',
      box: { x: clamp(o.box?.x), y: clamp(o.box?.y), w: clamp(o.box?.w), h: clamp(o.box?.h) }
    }));
  } catch {
    detections = [];
  }

  const names = detections.map(d => d.label).filter(Boolean);
  const summary = names.length ? `Objetos detectados: ${names.join(', ')}.` : 'No se detectaron objetos.';
  return { image: undefined, detections, summary };
}

// ================== UPLOAD helper ==================
const upload = multer({ storage: multer.memoryStorage() });

// ================== /vision-label ==================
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

// ================== /vision-detect ==================
app.post('/vision-detect', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se encontró el archivo' });
    const mime = req.file.mimetype || 'image/jpeg';
    const b64  = req.file.buffer.toString('base64');
    const dataUrl = `data:${mime};base64,${b64}`;
    const out = await openaiVisionDetectJSON(dataUrl);
    return res.json(out);
  } catch (err) {
    console.error('[POST /vision-detect]', err);
    return res.status(500).json({ error: 'Fallo en detección' });
  }
});

// ====== Transcripción (arreglado) ======
async function openaiTranscribe(audioBase64) {
  // Permitir base64 “puro” o dataURL
  let b64 = audioBase64;
  let mime = 'audio/webm';
  const parts = dataUrlParts(audioBase64);
  if (parts) { b64 = parts.b64; mime = parts.mime || mime; }
  const ext = guessExt(mime);

  const buffer = Buffer.from(b64, 'base64');
  const file = await toFile(buffer, `audio.${ext}`, { type: mime });

  // 1) Intentar con gpt-4o-mini-transcribe (nuevo)
  try {
    const r1 = await client.audio.transcriptions.create({
      file,
      model: process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe',
      // sin response_format: la SDK devuelve objeto { text }
      language: 'es'
    });
    const text1 = (typeof r1 === 'string' ? r1 : (r1.text ?? '')).toString().trim();
    if (text1) return text1;
  } catch (e) {
    // sigue al fallback
  }

  // 2) Fallback a whisper-1 (clásico)
  const r2 = await client.audio.transcriptions.create({
    file,
    model: 'whisper-1',
    language: 'es'
    // OJO: no usar response_format:'text' para que siempre venga { text }
  });
  const text2 = (typeof r2 === 'string' ? r2 : (r2.text ?? '')).toString().trim();
  return text2 || '(sin transcripción)';
}

// ====== TTS opcional ======
async function openaiTTS(text) {
  const speech = await client.audio.speech.create({
    model: 'tts-1',
    voice: 'nova',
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
      if (settings.visionMode === 'classify') {
        const desc = await openaiVisionClassify(imageBase64);
        writeSSE(res, 'delta', { delta: `🖼️ ${desc}\n` });
      } else if (settings.visionMode === 'detect') {
        await openaiVisionDetectStream(imageBase64, res);
        writeSSE(res, 'done', { done: true });
        res.end();
        return;
      }
    }

    // 2) Audio
    let finalUserMsg = (message || '').trim();
    if (audioBase64) {
      if (settings?.audioMode === 'transcribe') {
        const text = await openaiTranscribe(audioBase64);
        finalUserMsg = (finalUserMsg ? finalUserMsg + '\n\n' : '') + `Transcripción: ${text}`;
        writeSSE(res, 'delta', { delta: `(🎙 ${text})\n` });
      } else {
        // ENTENDER DIRECTO (no mostrar la transcripción)
        const text = await openaiTranscribe(audioBase64);
        finalUserMsg = (finalUserMsg ? finalUserMsg + '\n\n' : '') + text;
      }
    }

    // 3) Texto (OpenAI)
    if (provider !== 'openai') {
      writeSSE(res, 'delta', { delta: 'Estás usando GCP (placeholder).' });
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

      if (settings?.voiceReply && full.trim()) {
        try {
          const b64 = await openaiTTS(full);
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
