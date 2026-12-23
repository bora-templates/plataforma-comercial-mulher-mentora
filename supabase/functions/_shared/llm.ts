// As três IAs que a plataforma aceita, com a mesma chamada para todas.
//
// O modelo salvo em ai_agent_config.model decide o provedor: claude-* usa a
// chave da Anthropic, gemini-* usa a do Google, e os outros usam a da OpenAI. Os
// modelos oferecidos na tela estão em src/lib/ai-models.ts, e um teste confere
// que as duas listas são iguais.
//
// Sem temperature: os modelos atuais das três recusam ou ignoram. Todos pensam
// antes de responder, e esse pensamento conta no limite de saída. Por isso o
// limite é folgado, e o tamanho da resposta se controla nas instruções.

export type LLMProvider = 'openai' | 'claude' | 'gemini';

export const LLM_MODELS: Record<LLMProvider, { default: string; light: string; all: string[] }> = {
  openai: { default: 'gpt-6.1-terra', light: 'gpt-6-luna', all: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'] },
  claude: { default: 'claude-sonnet-5-5', light: 'claude-haiku-5-5', all: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] },
  gemini: { default: 'gemini-3.8-flash', light: 'gemini-3.5-flash-lite', all: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-carbon'] },
};

export interface LLMKeys { openai_api_key: string | null; anthropic_api_key: string | null; gemini_api_key?: string | null }
const KEY_OF: Record<LLMProvider, keyof LLMKeys> = { openai: 'openai_api_key', claude: 'anthropic_api_key', gemini: 'gemini_api_key' };
/** Nome da credencial que o provedor usa, para a mensagem de chave ausente. */
export const keyNameOf = (provider: LLMProvider): string => KEY_OF[provider];

const MAX_OUTPUT_TOKENS = 16_000;

// Modelos antigos que continuam valendo até a OpenAI desligar, em 14/01/2027. No
// último dia a troca acontece sozinha para o padrão novo, e a IA não fica muda.
const LEGACY_UNTIL = Date.parse('2027-01-13T00:00:00-03:00');
export const isLegacyModel = (model: string | null | undefined): boolean => /^gpt-4(\.1|o)/.test(model?.trim() ?? '');

export interface LLMChoice { provider: LLMProvider; model: string; apiKey: string | null }

// Modelo que saiu de linha ou nome desconhecido cai no padrão do mesmo provedor.
export function chooseLLM(
  model: string | null | undefined,
  keys: LLMKeys,
  now: number = Date.now(),
): LLMChoice {
  const wanted = model?.trim() ?? '';
  const provider: LLMProvider = wanted.startsWith('claude') ? 'claude' : wanted.startsWith('gemini') ? 'gemini' : 'openai';
  const list = LLM_MODELS[provider];
  return {
    provider,
    model: list.all.includes(wanted) || (isLegacyModel(wanted) && now < LEGACY_UNTIL) ? wanted : list.default,
    apiKey: keys[KEY_OF[provider]] ?? null,
  };
}

/** Modelo econômico para tarefa simples. Quem ainda está no modelo antigo segue com o par antigo. */
export const lightModel = (provider: LLMProvider, model?: string | null): string =>
  (isLegacyModel(model) ? 'gpt-4.1-mini' : LLM_MODELS[provider].light);

export interface LLMCallInput {
  provider: LLMProvider;
  apiKey: string;
  systemPrompt?: string;
  userPrompt: string;
  json?: boolean;
  model?: string;
  /** Imagem ou PDF que acompanha o texto. Áudio, só no Gemini. */
  file?: { mime: string; base64: string };
  /** Só os modelos antigos da OpenAI usam estes dois; os atuais recusam. */
  temperature?: number;
  maxTokens?: number;
}

export interface LLMUsage { input: number; cached: number; output: number }
export interface LLMCallResult { content: string; model: string; usage?: LLMUsage }

export function callLLM(input: LLMCallInput): Promise<LLMCallResult> {
  if (input.provider === 'claude') return callClaude(input);
  return input.provider === 'gemini' ? callGemini(input) : callOpenAI(input);
}

const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
const geminiHeaders = (apiKey: string) => ({ 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' });

// API de Interactions (a atual do Gemini). store: false para a conversa do
// cliente não ficar guardada no Google. O pedido de JSON vai só nas instruções,
// como no Claude: quem chama já lê o JSON com tolerância.
async function callGemini(input: LLMCallInput): Promise<LLMCallResult> {
  const model = input.model ?? LLM_MODELS.gemini.default;
  const { file } = input;
  const mime = file?.mime.split(';')[0].trim() ?? '';
  const res = await fetch(`${GEMINI_API}/interactions`, {
    method: 'POST',
    headers: { ...geminiHeaders(input.apiKey), 'Api-Revision': '2026-05-20' },
    body: JSON.stringify({
      model,
      store: false,
      ...(input.systemPrompt ? { system_instruction: input.systemPrompt } : {}),
      generation_config: { max_output_tokens: MAX_OUTPUT_TOKENS, thinking_level: 'low' },
      input: [
        ...(file
          ? [{
            type: mime === 'application/pdf' ? 'document' : mime.startsWith('audio/') ? 'audio' : 'image',
            data: file.base64,
            mime_type: mime,
          }]
          : []),
        { type: 'text', text: input.userPrompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (body.status !== 'completed') throw new Error(`Gemini parou antes do fim: ${body.status ?? 'sem status'}`);
  const content = ((body.steps ?? []) as Array<{ type: string; content?: Array<{ type: string; text?: string }> }>)
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('');
  return { content, model };
}

// ---------------------------------------------------------------------------
// Vetores da base de conhecimento (busca por significado), sempre com 1536
// números. Com a chave da OpenAI é ela que gera; sem ela, o Gemini. Vetor de um
// modelo não se compara com o de outro: por isso cada trecho guarda o modelo
// que o gerou (knowledge_chunks.embedding_model), e a busca filtra por ele.
// ---------------------------------------------------------------------------
export const EMBED_DIMS = 1536;
export interface Embedder { provider: 'openai' | 'gemini'; model: string; apiKey: string }

export function chooseEmbedder(keys: LLMKeys): Embedder | null {
  if (keys.openai_api_key) return { provider: 'openai', model: 'text-embedding-3-small', apiKey: keys.openai_api_key };
  if (keys.gemini_api_key) return { provider: 'gemini', model: 'gemini-embedding-2', apiKey: keys.gemini_api_key };
  return null;
}

/** kind: o Gemini pede um prefixo diferente para a pergunta e para o documento. */
export async function embedTexts(e: Embedder, texts: string[], kind: 'query' | 'document'): Promise<number[][]> {
  if (e.provider === 'openai') {
    const res = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${e.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: e.model, input: texts }),
    });
    if (!res.ok) throw new Error(`OpenAI embeddings ${res.status}: ${await res.text()}`);
    const rows = ((await res.json())?.data ?? []) as Array<{ embedding: number[]; index: number }>;
    return rows.sort((a, b) => a.index - b.index).map((r) => r.embedding);
  }
  const prefix = (t: string) => (kind === 'query' ? `task: search result | query: ${t}` : `title: none | text: ${t}`);
  const res = await fetch(`${GEMINI_API}/models/${e.model}:batchEmbedContents`, {
    method: 'POST',
    headers: geminiHeaders(e.apiKey),
    body: JSON.stringify({
      requests: texts.map((t) => ({
        model: `models/${e.model}`,
        content: { parts: [{ text: prefix(t) }] },
        output_dimensionality: EMBED_DIMS,
      })),
    }),
  });
  if (!res.ok) throw new Error(`Gemini embeddings ${res.status}: ${await res.text()}`);
  const vectors = (((await res.json())?.embeddings ?? []) as Array<{ values?: number[] }>).map((v) => v.values ?? []);
  if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBED_DIMS)) {
    throw new Error('O Gemini devolveu os vetores em formato inesperado.');
  }
  return vectors;
}

async function callOpenAI(input: LLMCallInput): Promise<LLMCallResult> {
  const model = input.model ?? LLM_MODELS.openai.default;
  const legacy = isLegacyModel(model);
  const { file } = input;
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${input.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      store: false,
      ...(legacy
        ? { temperature: input.temperature ?? 0.7, max_output_tokens: input.maxTokens ?? 1500 }
        : { reasoning: { effort: 'low' }, max_output_tokens: MAX_OUTPUT_TOKENS }),
      input: [
        ...(input.systemPrompt ? [{ role: 'developer', content: input.systemPrompt }] : []),
        {
          role: 'user',
          content: [
            ...(!file ? [] : file.mime === 'application/pdf'
              ? [{ type: 'input_file', filename: 'documento.pdf', file_data: `data:${file.mime};base64,${file.base64}` }]
              : [{ type: 'input_image', image_url: `data:${file.mime};base64,${file.base64}` }]),
            { type: 'input_text', text: input.userPrompt },
          ],
        },
      ],
      ...(input.json ? { text: { format: { type: 'json_object' } } } : {}),
    }),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (body.status === 'incomplete' && !legacy) throw new Error(`OpenAI parou antes do fim: ${body.incomplete_details?.reason ?? 'sem motivo'}`);
  const content = ((body.output ?? []) as Array<{ type: string; content?: Array<{ type: string; text?: string }> }>)
    .filter((o) => o.type === 'message')
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === 'output_text')
    .map((c) => c.text ?? '')
    .join('');
  const u = body.usage as { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } | undefined;
  return { content, model, usage: u && { input: u.input_tokens ?? 0, cached: u.input_tokens_details?.cached_tokens ?? 0, output: u.output_tokens ?? 0 } };
}

async function callClaude(input: LLMCallInput): Promise<LLMCallResult> {
  const model = input.model ?? LLM_MODELS.claude.default;
  const { file } = input;
  // Se o filtro de segurança recusar por engano, a própria Anthropic refaz em
  // outro modelo. O Haiku não aceita esse recurso.
  const fallback = !model.startsWith('claude-haiku');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': input.apiKey,
      'anthropic-version': '2026-10-21',
      'Content-Type': 'application/json',
      ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      output_config: { effort: 'low' },
      ...(fallback ? { fallbacks: 'default' } : {}),
      ...(input.systemPrompt ? { system: input.systemPrompt } : {}),
      messages: [{
        role: 'user',
        content: [
          ...(file
            ? [{
              type: file.mime === 'application/pdf' ? 'document' : 'image',
              source: { type: 'base64', media_type: file.mime, data: file.base64 },
            }]
            : []),
          { type: 'text', text: input.userPrompt },
        ],
      }],
    }),
  });
  if (!res.ok) throw new Error(`Claude ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (body.stop_reason === 'refusal' || body.stop_reason === 'max_tokens') {
    throw new Error(`Claude parou antes do fim: ${body.stop_reason}`);
  }
  const content = ((body.content ?? []) as Array<{ type: string; text?: string }>)
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('');
  const u = body.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number } | undefined;
  return { content, model, usage: u && { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), cached: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0 } };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

/** O modelo às vezes envolve o JSON em ```json ou em texto. */
export function parseJsonContent<T>(raw: string): T {
  let cleaned = raw.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) cleaned = fence[1].trim();
  return JSON.parse(cleaned) as T;
}
