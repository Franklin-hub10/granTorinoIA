// server/index.ts
import path from 'path';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import OpenAI from 'openai';

/* ============================================================================
   1) Carga .env
============================================================================ */
dotenv.config({ path: path.join(process.cwd(), '.env') });

/* ============================================================================
   2) App
============================================================================ */
const app = express();
app.use(cors());
app.use(express.json({ limit: '15mb' }));

/* ============================================================================
   3) OpenAI + Entorno
============================================================================ */
type Env = Record<string, string | undefined>;
const env = process.env as Env;

const apiKey = env['OPENAI_API_KEY'];
if (!apiKey) {
  console.error('❌ Falta OPENAI_API_KEY en .env');
  process.exit(1);
}
const openai = new OpenAI({ apiKey });

/* ============================================================================
   4) IDs de asistentes (defínelos en .env)
============================================================================ */
const ORQ_ID = env['GT_ORQUESTADOR'];
const AGENTS: Record<string, string | undefined> = {
  reservas:  env['GT_RESERVAS'],
  menu:      env['GT_COCINA'],
  cocina:    env['GT_COCINA'], // alias
  admin:     env['GT_ADMIN'],
  anfitrion: env['GT_ANFITRION'],
};
const AGENT_LABELS: Record<string, string> = {
  reservas:  'GT-Reservas',
  menu:      'GT-Cocina',
  cocina:    'GT-Cocina',
  admin:     'GT-Admin',
  anfitrion: 'GT-Anfitrión',
};

const log = (...a: any[]) => console.log(new Date().toISOString(), '-', ...a);

/* ============================================================================
   5) Imagen (para tools generate_ref_image / generate_space_image)
============================================================================ */
function buildImagePromptFromArgs(fnName: string, args: any): string {
  if (fnName === 'generate_ref_image') {
    const nombre  = args?.nombre || 'plato principal';
    const orient  = args?.orientacion || 'horizontal';
    const estilo  = args?.estilo || 'elegante';
    return `Fotografía ${orient} realista de ${nombre}, emplatado ${estilo} en restaurante, iluminación cálida, estilo gastronómico profesional.`;
  }
  // generate_space_image
  const espacio  = args?.espacio || 'salón principal';
  const momento  = args?.momento || 'noche';
  const tematica = args?.tematica || 'elegante';
  const personas = args?.personas ? `${args.personas} personas` : 'clientes';
  return `Vista horizontal realista del ${espacio}, ${momento}, ambientación ${tematica}, con ${personas}, iluminación cálida.`;
}

async function generateImageDataUrl(prompt: string): Promise<string> {
  try {
    const img = await openai.images.generate({
      model: 'gpt-image-1',
      prompt,
      // tamaños válidos: '1024x1024' | '1536x1024' | '1024x1536'
      size: '1536x1024',
    });
    const b64 = img.data?.[0]?.b64_json;
    if (!b64) throw new Error('Sin b64_json');
    return `data:image/png;base64,${b64}`;
  } catch {
    // Fallback gratuito si falla imágenes o no está habilitado
    return `https://picsum.photos/seed/${encodeURIComponent(prompt.slice(0, 60))}/1024/768`;
  }
}

/* ============================================================================
   6) Ejecutar agente hijo (thread nuevo) + resolver sus tools
============================================================================ */
async function runChildAssistant(_parentThreadId: string, assistantId: string, userQuery: string) {
  const childThread = await openai.beta.threads.create();

  await openai.beta.threads.messages.create(childThread.id, {
    role: 'user',
    content: [{ type: 'text', text: userQuery }]
  });

  let childRun = await openai.beta.threads.runs.create(childThread.id, { assistant_id: assistantId });

  while (['queued', 'in_progress', 'requires_action'].includes(childRun.status)) {
    if (childRun.status === 'requires_action') {
      const calls = childRun.required_action?.submit_tool_outputs?.tool_calls || [];
      const outputs: Array<{ tool_call_id: string; output: string }> = [];

      for (const call of calls) {
        const callId = call.id;
        const fnName = call.function?.name as string | undefined;
        const argsStr = call.function?.arguments ?? '{}';

        let args: any = {};
        try { args = JSON.parse(argsStr); } catch {}

        if (fnName === 'generate_ref_image' || fnName === 'generate_space_image') {
          const prompt = buildImagePromptFromArgs(fnName, args);
          const url = await generateImageDataUrl(prompt);
          outputs.push({ tool_call_id: callId, output: url });
        } else {
          // Tool desconocida: siempre responde algo para no colgar el run
          outputs.push({ tool_call_id: callId, output: `Function '${fnName ?? 'desconocida'}' no implementada en hijo.` });
        }
      }

      // Red de seguridad: nunca 0 outputs si hubo calls
      if ((calls?.length || 0) > 0 && outputs.length === 0) {
        for (const c of calls) outputs.push({ tool_call_id: c.id, output: 'OK' });
      }

      await openai.beta.threads.runs.submitToolOutputs(childThread.id, childRun.id, { tool_outputs: outputs });
    }

    await new Promise(r => setTimeout(r, 200));
    childRun = await (openai.beta.threads.runs.retrieve as any)(childThread.id, childRun.id as string);
  }

  if (childRun.status !== 'completed') return '(hijo no completó)';

  const msgs = await openai.beta.threads.messages.list(childThread.id, { order: 'asc' });
  const last = msgs.data.filter(m => m.role === 'assistant').pop();
  return last?.content?.[0]?.type === 'text'
    ? ((last.content[0] as any).text?.value as string) || ''
    : '';
}

/* ============================================================================
   7) Manejo requires_action del ORQ (siempre devuelve outputs)
============================================================================ */
async function handleRequiresAction(orqThreadId: string, run: any) {
  const toolCalls = run?.required_action?.submit_tool_outputs?.tool_calls || [];
  const outputs: Array<{ tool_call_id: string; output: string }> = [];

  for (const call of toolCalls) {
    const callId = call.id;
    const fnName = call.function?.name as string | undefined;
    const argsStr = call.function?.arguments ?? '{}';

    let args: any = {};
    try { args = JSON.parse(argsStr); } catch {}

    if (fnName === 'route_to_agent') {
      const agentKey: string  = args.agente || args.agent || args.tipo || '';
      const userQuery: string = args.entrada_usuario || args.user_query || args.pregunta || '';
      const childId = AGENTS[agentKey];
      const label   = AGENT_LABELS[agentKey] ?? agentKey;

      log(`➡️  Orq → ${label}:`, childId || '(sin ID)', '| query:', userQuery);

      if (!childId) {
        outputs.push({ tool_call_id: callId, output: `Agente '${agentKey}' no configurado.` });
      } else {
        const childText = await runChildAssistant(orqThreadId, childId, userQuery || '(sin consulta)');
        outputs.push({ tool_call_id: callId, output: childText || '' });
      }
      continue;
    }

    if (fnName === 'generate_ref_image' || fnName === 'generate_space_image') {
      const prompt = buildImagePromptFromArgs(fnName, args);
      const url = await generateImageDataUrl(prompt);
      outputs.push({ tool_call_id: callId, output: url });
      continue;
    }

    outputs.push({
      tool_call_id: callId,
      output: `Function '${fnName ?? 'desconocida'}' no implementada en el servidor.`
    });
  }

  // Red de seguridad
  while (outputs.length < toolCalls.length) {
    const missing = toolCalls[outputs.length];
    outputs.push({ tool_call_id: missing.id, output: 'OK' });
  }

  await openai.beta.threads.runs.submitToolOutputs(orqThreadId, run.id, { tool_outputs: outputs });
}

/* ============================================================================
   8) Streaming NDJSON + soporte de contexto (thread_id)
   - Enviamos un primer chunk {thread_id} si el server crea el hilo.
   - Emitimos deltas de texto y resolvemos tools durante el loop.
============================================================================ */
async function streamAssistant(
  threadId: string,
  runId: string,
  writer: (obj: unknown) => void
) {
  let lastText = '';
  while (true) {
    const run = await openai.beta.threads.runs.retrieve(threadId, runId);

    const msgs = await openai.beta.threads.messages.list(threadId, { order: 'asc' });
    const last = msgs.data.filter(m => m.role === 'assistant').pop();
    const text = last?.content?.[0]?.type === 'text'
      ? ((last.content[0] as any).text?.value as string) || ''
      : '';

    if (text.length > lastText.length) {
      writer({ delta: text.slice(lastText.length) });
      lastText = text;
    }

    if (run.status === 'requires_action') {
      await handleRequiresAction(threadId, run);
    }

    if (!['queued', 'in_progress', 'requires_action'].includes(run.status)) {
      writer({ done: true });
      break;
    }

    await new Promise(r => setTimeout(r, 200));
  }
}

/* ============================================================================
   9) Endpoint principal
   - Recibe opcionalmente body.thread_id para mantener contexto.
   - Si no viene, crea uno y lo emite en el primer chunk: { thread_id }
============================================================================ */
app.post('/chat-stream', async (req, res) => {
  try {
    const { orq_id, message, thread_id: clientThreadId } = req.body || {};
    const orq = orq_id || ORQ_ID;
    if (!orq) {
      res.status(400).json({ error: 'Falta GT_ORQUESTADOR (env o body.orq_id)' });
      return;
    }

    // 1) thread: reusar si llega, crear si no
    const thread = clientThreadId
      ? { id: String(clientThreadId) }
      : await openai.beta.threads.create();

    // 2) cabeceras streaming
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Transfer-Encoding', 'chunked');
    const write = (obj: unknown) => res.write(JSON.stringify(obj) + '\n');

    // si el server creó el thread, informar al cliente
    if (!clientThreadId) write({ thread_id: thread.id });

    // 3) mensaje del usuario
    await openai.beta.threads.messages.create(thread.id, {
      role: 'user',
      content: [{ type: 'text', text: (message || '').toString() }]
    });

    // 4) ejecutar ORQ y streamear
    const run = await openai.beta.threads.runs.create(thread.id, { assistant_id: orq });

    try {
      await streamAssistant(thread.id, run.id, write);
    } catch (e: any) {
      log('💥 Error en streaming:', e?.message || e);
      write({ error: e?.message || 'stream error' });
    } finally {
      res.end();
    }
  } catch (e: any) {
    log('💥 Error en /chat-stream:', e?.message || e);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.write(JSON.stringify({ error: e?.message || 'server error' }) + '\n');
    res.end();
  }
});

/* ============================================================================
   10) Listen
============================================================================ */
const port = Number(env['PORT']) || 8080;
app.listen(port, () => log(`Servidor en http://localhost:${port}`));
