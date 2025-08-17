// server/routes/vision-detect.js
const express = require('express');
const multer = require('multer');
const { createCanvas, loadImage } = require('canvas');
const { OpenAI } = require('openai');

const router = express.Router();
const upload = multer(); // memoria (Multipart -> Buffer)
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

router.post('/vision-detect', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'file required' });

    // DataURL para enviar a OpenAI
    const b64 = req.file.buffer.toString('base64');
    const mime = req.file.mimetype || 'image/jpeg';
    const dataUrl = `data:${mime};base64,${b64}`;

    // Pedimos detecciones en JSON estricto (coordenadas normalizadas 0..1)
    const resp = await openai.responses.create({
      model: 'gpt-4o-mini',
      input: [
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text:
`Detecta objetos principales en la imagen.
Devuélveme JSON ESTRICTO con este esquema:
{ "detections":[{"label":"string","score":number,"box":{"x":number,"y":number,"w":number,"h":number}}], "summary":"string" }
Usa coordenadas normalizadas (0..1) respecto al ancho/alto. Máximo 10 objetos.`
            },
            { type: 'input_image', image_url: dataUrl }
          ]
        }
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'detections_schema',
          schema: {
            type: 'object',
            properties: {
              detections: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    score: { type: 'number' },
                    box: {
                      type: 'object',
                      properties: {
                        x: { type: 'number' }, y: { type: 'number' },
                        w: { type: 'number' }, h: { type: 'number' }
                      },
                      required: ['x','y','w','h']
                    }
                  },
                  required: ['label','box']
                }
              },
              summary: { type: 'string' }
            },
            required: ['detections']
          }
        }
      }
    });

    // Extraer texto plano del SDK (compatibilidad)
    let outText = '';
    try { outText = resp.output_text || ''; } catch {}
    let json = {};
    try { json = outText ? JSON.parse(outText) : {}; } catch {}

    const detections = Array.isArray(json.detections) ? json.detections : [];
    const summary =
      json.summary ||
      (detections.length ? `Objetos: ${detections.map(d => d.label).join(', ')}` : 'No se detectaron objetos.');

    // Dibujo de recuadros sobre la imagen original
    const img = await loadImage(Buffer.from(b64, 'base64'));
    const W = img.width, H = img.height;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);

    ctx.lineWidth = Math.max(2, Math.round(Math.min(W, H) * 0.003));
    ctx.font = `${Math.max(12, Math.round(W * 0.025))}px sans-serif`;

    for (const d of detections) {
      const x = Math.max(0, Math.min(1, d?.box?.x ?? 0)) * W;
      const y = Math.max(0, Math.min(1, d?.box?.y ?? 0)) * H;
      const w = Math.max(0, Math.min(1, d?.box?.w ?? 0)) * W;
      const h = Math.max(0, Math.min(1, d?.box?.h ?? 0)) * H;

      // Área y contorno
      ctx.strokeStyle = '#00E0FF';
      ctx.fillStyle = 'rgba(0,224,255,0.15)';
      ctx.strokeRect(x, y, w, h);
      ctx.fillRect(x, y, w, h);

      // Etiqueta
      const label = `${d.label}${d.score ? ` ${(d.score * 100).toFixed(0)}%` : ''}`;
      const pad = 4;
      const metrics = ctx.measureText(label);
      const labelH = parseInt(ctx.font, 10) + pad * 2;

      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(x, Math.max(0, y - labelH), metrics.width + pad * 2, labelH);

      ctx.fillStyle = '#fff';
      ctx.fillText(label, x + pad, Math.max(pad + parseInt(ctx.font, 10), y - pad));
    }

    const outB64 = canvas.toBuffer('image/png').toString('base64');
    const outDataUrl = `data:image/png;base64,${outB64}`;

    res.json({ image: outDataUrl, detections, summary });
  } catch (err) {
    console.error('vision-detect error:', err);
    res.status(500).send(err?.message || 'vision-detect error');
  }
});

module.exports = router;
