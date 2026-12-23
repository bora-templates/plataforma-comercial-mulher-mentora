// ============================================================================
// transcribe-audio  (trigger target)
// ----------------------------------------------------------------------------
// Called by the `on_audio_inbound` trigger whenever a contact sends an audio
// message. No modelo Zernio, o webhook ja entrega a URL do attachment direto em
// messages.media_url (nao ha mais lookup de media id na Graph API). O fluxo:
//
//   1. Load the message. Bail if it isn't an inbound audio row.
//   2. Download the audio bytes from media_url (URL do Zernio).
//   3. POST the bytes to OpenAI's `/v1/audio/transcriptions` endpoint
//      as multipart/form-data.
//   4. Update message.content with the transcription so the Inbox can render
//      text + preserve media_url for replay.
//
// On any failure we write a marker into content so the operator sees something
// actionable instead of a blank audio bubble.
// ============================================================================

import { getAdminClient } from '../_shared/supabase-admin.ts';
import { loadAppCredentials } from '../_shared/tenant-credentials.ts';
import { jsonResponse, preflight } from '../_shared/cors.ts';
import { requireServiceRole } from '../_shared/auth.ts';
import { internalToken } from '../_shared/keys.ts';
import { fetchInboundMedia } from '../_shared/inbound-media.ts';
import { bytesToBase64, callLLM, LLM_MODELS } from '../_shared/llm.ts';

interface MessageRow {
  id: string;
  org_id: string;
  direction: 'inbound' | 'outbound';
  sender_type: string;
  content_type: string;
  media_url: string | null;
  content: string | null;
}

async function downloadAudio(url: string, zernioApiKey: string | null): Promise<{ blob: Blob; mime: string }> {
  // A URL do Zernio (media/upload-direct ou attachment do webhook) e
  // diretamente baixavel — sem Bearer da Meta.
  const res = await fetchInboundMedia(url, zernioApiKey);
  if (!res.ok) throw new Error(`Download do audio ${res.status}`);
  const blob = await res.blob();
  const mime = res.headers.get('content-type') ?? 'audio/ogg';
  return { blob, mime };
}

// Re-dispara o pipeline da IA agora que o áudio virou texto (o trigger
// on_inbound_message só roda no INSERT; o UPDATE do content não re-dispara).
// Assim o agente responde a áudios (transcritos).
function reinvokeAiPipeline(messageId: string): void {
  const url = Deno.env.get('SUPABASE_URL');
  const key = internalToken();
  if (!url || !key) return;
  const run = fetch(`${url}/functions/v1/process-ai-message`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message_id: messageId }),
  })
    .then(() => undefined)
    .catch((err) => console.error(JSON.stringify({ event: 'transcribe_reinvoke_error', error: String(err) })));
  (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } })
    .EdgeRuntime?.waitUntil?.(run);
}

// Quem transcreve, na ordem: Groq, OpenAI e Google, conforme as chaves salvas. Quando
// uma recusa (a Groq tem limite diário no plano gratuito), a próxima assume.
interface HttpTranscriber { name: string; url: string; key: string; fields: [string, string][] }
type Transcriber = HttpTranscriber | { name: 'Google'; key: string };
function transcribers(creds: { groq_api_key: string | null; openai_api_key: string | null; gemini_api_key: string | null }, words: string): Transcriber[] {
  const list: Transcriber[] = [];
  if (creds.groq_api_key) {
    list.push({
      name: 'Groq', url: 'https://api.groq.com/openai/v1/audio/transcriptions', key: creds.groq_api_key,
      fields: [['model', 'whisper-large-v3'], ['language', 'pt'], ['temperature', '0'], ...(words ? [['prompt', words] as [string, string]] : [])],
    });
  }
  if (creds.openai_api_key) {
    list.push({
      name: 'OpenAI', url: 'https://api.openai.com/v1/audio/transcriptions', key: creds.openai_api_key,
      fields: [['model', 'gpt-transcribe'], ['languages[]', 'pt']],
    });
  }
  if (creds.gemini_api_key) list.push({ name: 'Google', key: creds.gemini_api_key });
  return list;
}

// O Gemini recusa audio/mp4 (o formato do Instagram e do iPhone): o nome que ele
// aceita para o mesmo arquivo é audio/m4a. Tipo genérico ou vazio vira OGG, o do WhatsApp.
function geminiAudioMime(mime: string): string {
  const type = mime.split(';')[0].trim().toLowerCase();
  if (/mp4|m4a/.test(type)) return 'audio/m4a';
  return type.startsWith('audio/') ? type : 'audio/ogg';
}

// O Google transcreve no modelo padrão: o econômico troca palavra e nome próprio em
// áudio de WhatsApp (fala rápida, ruído, sotaque).
const PEDIDO_DE_TRANSCRICAO = [
  'Transcreva este áudio de WhatsApp, falado em português do Brasil.',
  'Escreva palavra por palavra o que a pessoa disse, sem resumir, corrigir nem completar.',
  'Ouça o áudio inteiro antes de escrever e use o sentido da frase para decidir as palavras parecidas.',
  'Trecho que não dá para entender vira [inaudível]: nunca invente palavra nem nome.',
  'Responda só com a transcrição, sem comentário nem aspas. Se não houver fala, responda com uma linha vazia.',
].join(' ');

async function transcribeWithGoogle(geminiKey: string, blob: Blob, mime: string): Promise<string> {
  const { content } = await callLLM({
    provider: 'gemini',
    apiKey: geminiKey,
    model: LLM_MODELS.gemini.default,
    file: { mime: geminiAudioMime(mime), base64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) },
    userPrompt: PEDIDO_DE_TRANSCRICAO,
  });
  if (!content.trim()) throw new Error('Google: a transcrição voltou vazia');
  return content.trim();
}

async function transcribe(t: Transcriber, blob: Blob, mime: string): Promise<string> {
  if (!('url' in t)) return transcribeWithGoogle(t.key, blob, mime);
  const form = new FormData();
  // A API reconhece o formato pela extensão. Áudio do WhatsApp costuma vir em OGG Opus.
  const ext = mime.includes('mpeg') ? 'mp3' : mime.includes('wav') ? 'wav' : mime.includes('mp4') ? 'mp4' : 'ogg';
  form.append('file', blob, `audio.${ext}`);
  for (const [k, v] of t.fields) form.append(k, v);
  const res = await fetch(t.url, { method: 'POST', headers: { Authorization: `Bearer ${t.key}` }, body: form, signal: AbortSignal.timeout(45_000) });
  if (!res.ok) throw new Error(`${t.name} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const text = (await res.json())?.text;
  if (typeof text !== 'string' || !text.trim()) throw new Error(`${t.name}: a transcrição voltou vazia`);
  return text.trim();
}

// Siglas dos produtos ajudam a escrever certo. Vai uma frase curta:
// com a lista inteira de nomes, o modelo passou a errar palavras comuns.
async function productWords(orgId: string): Promise<string> {
  const { data } = await getAdminClient().from('products').select('name').eq('org_id', orgId).eq('is_active', true).order('position').limit(60);
  const names = ((data ?? []) as { name: string }[]).map((p) => p.name).join(' ');
  const siglas = [...new Set(names.match(/\b[A-Z][A-Za-z]*[A-Z][A-Za-z]*\b/g) ?? [])].slice(0, 25);
  return siglas.length ? `Quero saber de ${siglas.join(', ')}.` : '';
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  try {
    await requireServiceRole(req);
  } catch {
    return jsonResponse({ ok: false, error: 'Forbidden' }, { status: 403 });
  }

  let body: { message_id?: string; so_texto?: boolean };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: 'JSON inválido.' }, { status: 400 });
  }
  if (!body.message_id) {
    return jsonResponse({ ok: false, error: 'message_id ausente.' }, { status: 400 });
  }

  const admin = getAdminClient();

  const { data: row, error: rowErr } = await admin
    .from('messages')
    .select('id, org_id, direction, sender_type, content_type, media_url, content')
    .eq('id', body.message_id)
    .maybeSingle();
  if (rowErr || !row) {
    return jsonResponse({ ok: false, error: 'Mensagem não encontrada.' }, { status: 404 });
  }
  const message = row as MessageRow;

  // Áudio do contato, ou áudio que o dono do número gravou no celular: os dois
  // viram texto na conversa. Só o do contato chama a IA depois.
  const doContato = message.direction === 'inbound';
  const doDono = message.direction === 'outbound' && message.sender_type === 'owner';
  if (message.content_type !== 'audio' || (!doContato && !doDono)) {
    return jsonResponse({ ok: true, skipped: 'not inbound audio' });
  }
  // so_texto: refaz só a transcrição (conferência de qualidade), sem acordar a IA.
  const chamaIA = doContato && body.so_texto !== true;
  const avisaIA = () => { if (chamaIA) reinvokeAiPipeline(message.id); };
  if (!message.media_url) {
    return jsonResponse({ ok: true, skipped: 'no media_url' });
  }

  const markFailure = async (reason: string) => {
    console.error(JSON.stringify({ event: 'transcribe_audio_error', message_id: message.id, reason }));
    // O aviso escrito é para a IA responder ao contato. Áudio do dono fica só com o player.
    if (!chamaIA) return;
    await admin
      .from('messages')
      .update({ content: '[o cliente enviou um áudio que não foi possível ouvir]' })
      .eq('id', message.id);
  };

  const creds = await loadAppCredentials(message.org_id);
  const engines = transcribers(creds, creds.groq_api_key ? await productWords(message.org_id) : '');
  if (engines.length === 0) {
    await markFailure('nenhuma chave de transcrição');
    avisaIA();
    return jsonResponse({ ok: false, error: 'Nenhuma chave de transcrição salva. Configure na tela IA, aba Modelos e chaves.' }, { status: 400 });
  }

  try {
    const { blob, mime } = await downloadAudio(message.media_url, creds.zernio_api_key);
    let transcript = '';
    let engine = '';
    const errors: string[] = [];
    for (const t of engines) {
      try { transcript = await transcribe(t, blob, mime); engine = t.name; break; } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        console.error(JSON.stringify({ event: 'transcribe_engine_error', message_id: message.id, engine: t.name, error: errors.at(-1) }));
      }
    }
    if (!transcript) throw new Error(errors.join(' | '));

    await admin
      .from('messages')
      .update({ content: transcript })
      .eq('id', message.id);

    // Com o texto pronto, aciona a IA (ela pulou este áudio no INSERT).
    avisaIA();

    return jsonResponse({ ok: true, chars: transcript.length, engine });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'erro desconhecido';
    await markFailure(reason);
    // A IA responde pedindo para escrever, em vez de deixar o contato no vácuo.
    avisaIA();
    return jsonResponse({ ok: false, error: reason }, { status: 502 });
  }
});
