// Testa a chave com o que a IA usa de verdade. Listar modelos não servia:
// recusava chave restrita que funciona e aceitava conta sem crédito. Custa uma
// fração de centavo.
type Result = { ok: boolean; message?: string };
const no = (message: string): Result => ({ ok: false, message });
const CORTADA = 'A chave veio cortada ou com espaço no meio. Crie uma nova e use o botão de copiar.';
const cortada = (v: string) => /\s/.test(v) || v.includes('...') || v.includes('*');

const OPENAI_CHECKS = [
  ['https://api.openai.com/v1/responses', { model: 'gpt-6-luna', store: false, reasoning: { effort: 'none' }, max_output_tokens: 16, input: 'oi' }],
  ['https://api.openai.com/v1/embeddings', { model: 'text-embedding-3-small', input: 'oi' }],
] as const;

export async function validateOpenAIKey(raw: string): Promise<Result> {
  const value = raw.trim();
  if (value.startsWith('sk-ant-')) return no('Essa é uma chave da Anthropic. Aqui precisa ser a da OpenAI.');
  if (!value.startsWith('sk-')) return no('A chave da OpenAI começa com sk-. Copie de novo, inteira.');
  if (cortada(value)) return no(CORTADA);
  for (const [url, body] of OPENAI_CHECKS) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) continue;
    const error = ((await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null)?.error;
    const text = `${error?.code ?? ''} ${error?.message ?? ''}`;
    if (/insufficient_quota|billing/i.test(text)) return no('A chave está certa, mas a conta da OpenAI está sem crédito. Adicione saldo em Billing e tente de novo.');
    if (res.status === 404 || error?.code === 'model_not_found') return no('O projeto dessa chave não tem acesso aos modelos que a IA usa.');
    if (/missing scopes|insufficient permissions/i.test(text) || res.status === 403) return no('A chave é restrita. Na OpenAI, crie uma chave com permissão "All".');
    if (res.status === 401) return no('A OpenAI não reconheceu essa chave. Ela pode ter sido apagada ou copiada pela metade.');
    if (res.status === 429) continue; // limite por minuto: a chave vale
    return no(`A OpenAI respondeu ${res.status}. Tente de novo em um minuto.`);
  }
  return { ok: true };
}

export async function validateAnthropicKey(raw: string): Promise<Result> {
  const value = raw.trim();
  if (!value.startsWith('sk-ant-')) return no('A chave da Anthropic começa com sk-ant-. Copie de novo, inteira.');
  if (cortada(value)) return no(CORTADA);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': value, 'anthropic-version': '2026-10-21', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'oi' }] }),
  });
  if (res.ok || res.status === 429) return { ok: true };
  const text = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? '';
  if (/credit balance|billing/i.test(text)) return no('A chave está certa, mas a conta da Anthropic está sem crédito. Adicione saldo em Billing e tente de novo.');
  if (res.status === 401) return no('A Anthropic não reconheceu essa chave. Ela pode ter sido apagada ou copiada pela metade.');
  if (res.status === 403 || res.status === 404) return no('Essa chave não tem acesso aos modelos que a IA usa.');
  return no(`A Anthropic respondeu ${res.status}. Tente de novo em um minuto.`);
}

export async function validateGeminiKey(raw: string): Promise<Result> {
  const value = raw.trim();
  if (value.startsWith('sk-')) return no('Essa é uma chave da OpenAI ou da Anthropic. Aqui precisa ser a do Gemini.');
  if (value.length < 20) return no('A chave do Gemini veio curta demais. Copie de novo, inteira.');
  if (cortada(value)) return no(CORTADA);
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'x-goog-api-key': value, 'Api-Revision': '2026-05-20', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gemini-3.5-flash-lite', store: false, generation_config: { max_output_tokens: 64, thinking_level: 'minimal' }, input: 'oi' }),
  });
  if (res.ok || res.status === 429) return { ok: true }; // limite por minuto: a chave vale
  const error = ((await res.json().catch(() => null)) as { error?: { code?: string | number; message?: string } } | null)?.error;
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`;
  if (res.status === 402 || /billing|payment_required|failed_precondition/i.test(text)) return no('A chave está certa, mas a conta do Google está sem cobrança ativa ou sem saldo. Confira em Billing no AI Studio e tente de novo.');
  if (res.status === 401 || /api[ _]key/i.test(text)) return no('O Google não reconheceu essa chave. Ela pode ter sido apagada ou copiada pela metade. Chave criada agora leva um minuto para valer.');
  if (res.status === 403 || res.status === 404) return no('Essa chave não tem acesso aos modelos que a IA usa.');
  return no(`O Google respondeu ${res.status}. Tente de novo em um minuto.`);
}

// A Groq (com Q) só transcreve áudio. Não confundir com o Grok, da xAI.
export async function validateGroqKey(raw: string): Promise<Result> {
  const value = raw.trim();
  if (value.startsWith('xai-')) return no('Essa é uma chave do Grok, da xAI. Aqui precisa ser a da Groq, com Q, criada em console.groq.com.');
  if (!value.startsWith('gsk_')) return no('A chave da Groq começa com gsk_. Copie de novo, inteira.');
  if (cortada(value)) return no(CORTADA);
  const res = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${value}` } });
  if (res.status === 429) return { ok: true }; // limite por minuto: a chave vale
  if (res.status === 401) return no('A Groq não reconheceu essa chave. Ela pode ter sido apagada ou copiada pela metade.');
  if (!res.ok) return no(`A Groq respondeu ${res.status}. Tente de novo em um minuto.`);
  const models = ((await res.json().catch(() => null)) as { data?: { id: string }[] } | null)?.data ?? [];
  return models.some((m) => m.id === 'whisper-large-v3') ? { ok: true } : no('Essa chave não tem acesso ao modelo de áudio da Groq.');
}
