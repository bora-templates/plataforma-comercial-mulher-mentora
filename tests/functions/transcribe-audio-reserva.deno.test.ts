// Quem transcreve o áudio: Groq primeiro, OpenAI quando ela falta ou recusa.
import assert from 'node:assert/strict';
import { cronRequest, loadEdgeHandler, type Row } from './lib/fake-backend.ts';
import { newScenario, type Scenario } from './lib/scenario.ts';
import { encryptValue } from '../../supabase/functions/_shared/credentials.ts';

const handler = await loadEdgeHandler(new URL('../../supabase/functions/transcribe-audio/index.ts', import.meta.url).href);

type Reply = () => Response;
async function transcribe(keys: string[], groq: Reply, openai: Reply, google = 'pelo Google'): Promise<{ content: string; calls: string[]; groqForm?: FormData; avisouIA: boolean }> {
  const s: Scenario = await newScenario();
  const before = globalThis.fetch;
  const calls: string[] = [];
  let groqForm: FormData | undefined; let avisouIA = false;
  try {
    for (const key of keys) s.backend.seed('public.org_settings', { org_id: s.orgId, key, value_encrypted: await encryptValue('chave') });
    s.backend.seed('products', { id: crypto.randomUUID(), org_id: s.orgId, name: 'Completo EXCL', is_active: true, position: 1 });
    const { conversationId } = s.addLead({ phone: '+5511999990000', lastMessage: null, idleHours: 0 });
    const id = crypto.randomUUID();
    s.backend.seed('messages', {
      id, org_id: s.orgId, conversation_id: conversationId, direction: 'inbound', sender_type: 'contact', content_type: 'audio',
      content: null, media_url: 'https://audio.test/a.ogg', is_private_note: false, created_at: new Date().toISOString(),
    });
    s.backend.openaiReply = (b: Row) => { calls.push(String(b.provider)); return google; };
    globalThis.fetch = (async (r: RequestInfo | URL, i?: RequestInit) => {
      const url = String(r instanceof Request ? r.url : r);
      if (url.startsWith('https://audio.test/')) return new Response(new Uint8Array([1]), { headers: { 'content-type': 'audio/ogg' } });
      if (url.startsWith('https://api.groq.com/')) { calls.push('groq'); groqForm = i?.body as FormData; return groq(); }
      if (url.startsWith('https://api.openai.com/v1/audio')) { calls.push('openai'); return openai(); }
      if (url.endsWith('/functions/v1/process-ai-message')) { avisouIA = true; return Response.json({ ok: true }); }
      return before(r, i);
    }) as typeof fetch;
    await handler(cronRequest('transcribe-audio', { message_id: id }));
    const row = s.backend.rows('messages').find((m: Row) => m.id === id) as Row;
    return { content: String(row.content), calls, groqForm, avisouIA };
  } finally { globalThis.fetch = before; s.done(); }
}
const diz = (text: string): Reply => () => Response.json({ text });
const limite: Reply = () => Response.json({ error: { message: 'Rate limit reached' } }, { status: 429 });
const caso = (name: string, fn: () => Promise<void>) => Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn });

caso('com a chave da Groq, ela transcreve com os nomes dos produtos de referência', async () => {
  const r = await transcribe(['groq_api_key', 'openai_api_key'], diz('quanto custa a EXCL?'), diz('não devia'));
  assert.deepEqual([r.content, r.calls, r.avisouIA], ['quanto custa a EXCL?', ['groq'], true]);
  assert.equal(r.groqForm?.get('model'), 'whisper-large-v3');
  assert.match(String(r.groqForm?.get('prompt')), /EXCL/);
});
caso('limite da Groq estourado: a OpenAI transcreve e a pessoa tem resposta', async () => {
  const r = await transcribe(['groq_api_key', 'openai_api_key'], limite, diz('pela OpenAI'));
  assert.deepEqual([r.content, r.calls, r.avisouIA], ['pela OpenAI', ['groq', 'openai'], true]);
});
caso('sem chave da Groq, a OpenAI transcreve como antes', async () => {
  const r = await transcribe(['openai_api_key'], diz('não devia'), diz('oi'));
  assert.deepEqual([r.content, r.calls], ['oi', ['openai']]);
});
caso('as duas recusam: a IA é avisada e pede para a pessoa escrever', async () => {
  const r = await transcribe(['groq_api_key', 'openai_api_key'], limite, limite);
  assert.match(r.content, /não foi possível ouvir/);
  assert.equal(r.avisouIA, true);
});
caso('só com a chave do Google, ele transcreve', async () => {
  const r = await transcribe(['gemini_api_key'], diz('não devia'), diz('não devia'));
  assert.deepEqual([r.content, r.calls, r.avisouIA], ['pelo Google', ['gemini'], true]);
});
caso('Groq e OpenAI recusam: o Google é a última reserva', async () => {
  const r = await transcribe(['groq_api_key', 'openai_api_key', 'gemini_api_key'], limite, limite);
  assert.deepEqual([r.content, r.calls], ['pelo Google', ['groq', 'openai', 'gemini']]);
});
