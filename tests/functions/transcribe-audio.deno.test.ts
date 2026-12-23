// Áudio recebido: transcrito com a chave da OpenAI. Sem ela (quem usa só a
// Anthropic), a IA é chamada do mesmo jeito, para pedir que a pessoa escreva.
import assert from 'node:assert/strict';
import { cronRequest, loadEdgeHandler } from './lib/fake-backend.ts';
import { newScenario } from './lib/scenario.ts';
import { encryptValue } from '../../supabase/functions/_shared/credentials.ts';

const handler = await loadEdgeHandler(new URL('../../supabase/functions/transcribe-audio/index.ts', import.meta.url).href);

async function ouvir(comChave: boolean, gemini = false, mime = 'audio/ogg', extra: { dono?: boolean; soTexto?: boolean } = {}) {
  const s = await newScenario();
  const real = globalThis.fetch;
  let chamouIA = 0;
  let form: FormData | null = null;
  let pedidoGemini: Record<string, unknown> | null = null;
  globalThis.fetch = (async (r: RequestInfo | URL, i?: RequestInit) => {
    const url = String(r instanceof Request ? r.url : r);
    if (url === 'https://audio.test/a.ogg') return new Response(new Uint8Array([1]), { headers: { 'content-type': mime } });
    if (url === 'https://api.openai.com/v1/audio/transcriptions') { form = i!.body as FormData; return Response.json({ text: ' quero comprar ', languages: [] }); }
    if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
      pedidoGemini = JSON.parse(String(i!.body));
      return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: ' quero abrir empresa ' }] }] });
    }
    if (url.endsWith('/functions/v1/process-ai-message')) { chamouIA++; return Response.json({}); }
    return real(r, i);
  }) as typeof fetch;
  try {
    const id = crypto.randomUUID();
    s.backend.seed('messages', { id, org_id: s.orgId, conversation_id: crypto.randomUUID(), direction: extra.dono ? 'outbound' : 'inbound', sender_type: extra.dono ? 'owner' : 'contact', content_type: 'audio', content: null, media_url: 'https://audio.test/a.ogg' });
    if (comChave) s.backend.seed('public.org_settings', { org_id: s.orgId, key: 'openai_api_key', value_encrypted: await encryptValue('sk-teste') });
    if (gemini) s.backend.seed('public.org_settings', { org_id: s.orgId, key: 'gemini_api_key', value_encrypted: await encryptValue('chave-do-gemini-de-teste') });
    await (await handler(cronRequest('transcribe-audio', extra.soTexto ? { message_id: id, so_texto: true } : { message_id: id }))).text();
    return { texto: s.backend.rows('messages').find((m) => m.id === id)?.content, chamouIA, form: form as FormData | null, pedidoGemini: pedidoGemini as Record<string, unknown> | null };
  } finally { globalThis.fetch = real; s.done(); }
}
const opcoes = { sanitizeOps: false, sanitizeResources: false };

Deno.test({ ...opcoes, name: 'com a chave da OpenAI: o áudio vira texto e a IA responde', async fn() {
  const r = await ouvir(true);
  assert.equal(r.texto, 'quero comprar');
  assert.equal(r.chamouIA, 1);
  assert.equal(r.form!.get('model'), 'gpt-transcribe');
  assert.equal(r.form!.get('languages[]'), 'pt');
  assert.equal(r.form!.has('language'), false);
} });
Deno.test({ ...opcoes, name: 'sem a chave da OpenAI: a IA é avisada do áudio, e a pessoa não fica sem resposta', async fn() {
  const r = await ouvir(false);
  assert.match(String(r.texto), /áudio que não foi possível ouvir/);
  assert.equal(r.chamouIA, 1);
} });
Deno.test({ ...opcoes, name: 'só com a chave do Gemini: quem ouve o áudio é ele, no modelo padrão, com pedido de fidelidade', async fn() {
  const r = await ouvir(false, true);
  assert.equal(r.texto, 'quero abrir empresa');
  assert.equal(r.chamouIA, 1);
  assert.equal(r.form, null);
  const [audio, texto] = r.pedidoGemini!.input as Array<Record<string, unknown>>;
  assert.deepEqual([r.pedidoGemini!.model, r.pedidoGemini!.store, audio.type, audio.mime_type, texto.type], ['gemini-3.8-flash', false, 'audio', 'audio/ogg', 'text']);
  assert.match(String(texto.text), /palavra por palavra/);
  assert.match(String(texto.text), /\[inaudível\]/);
} });
Deno.test({ ...opcoes, name: 'Gemini: cada formato de áudio vai com um nome que ele aceita', async fn() {
  for (const [mime, esperado] of [['audio/mp4', 'audio/m4a'], ['video/mp4', 'audio/m4a'], ['audio/ogg; codecs=opus', 'audio/ogg'], ['audio/mpeg', 'audio/mpeg'], ['application/octet-stream', 'audio/ogg']]) {
    const r = await ouvir(false, true, mime);
    const [audio] = r.pedidoGemini!.input as Array<Record<string, unknown>>;
    assert.deepEqual([audio.type, audio.mime_type], ['audio', esperado], mime);
  }
} });
Deno.test({ ...opcoes, name: 'com as duas chaves: o áudio continua indo para a OpenAI', async fn() {
  const r = await ouvir(true, true);
  assert.equal(r.texto, 'quero comprar');
  assert.equal(r.pedidoGemini, null);
} });
Deno.test({ ...opcoes, name: 'áudio enviado pelo celular do dono: vira texto e a IA não é chamada', async fn() {
  const r = await ouvir(false, true, 'audio/ogg', { dono: true });
  assert.equal(r.texto, 'quero abrir empresa');
  assert.equal(r.chamouIA, 0);
} });
Deno.test({ ...opcoes, name: 'áudio do dono sem chave de transcrição: fica só o áudio, sem aviso escrito e sem IA', async fn() {
  const r = await ouvir(false, false, 'audio/ogg', { dono: true });
  assert.equal(r.texto, null);
  assert.equal(r.chamouIA, 0);
} });
Deno.test({ ...opcoes, name: 'pedido de só refazer o texto: transcreve de novo e não chama a IA', async fn() {
  const r = await ouvir(false, true, 'audio/ogg', { soTexto: true });
  assert.equal(r.texto, 'quero abrir empresa');
  assert.equal(r.chamouIA, 0);
} });
