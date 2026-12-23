// As IAs e os modelos que a tela oferece. Mudou aqui, muda também em
// supabase/functions/_shared/llm.ts (tests/functions/llm.test.mjs confere).
export type AIProvider = 'openai' | 'claude' | 'gemini';

export const AI_PROVIDERS: Record<AIProvider, {
  nome: string; chave: 'openai_api_key' | 'anthropic_api_key' | 'gemini_api_key'; exemplo: string; site: string; padrao: string;
  modelos: { id: string; nome: string }[];
}> = {
  openai: {
    nome: 'OpenAI', chave: 'openai_api_key', exemplo: 'sk-...', site: 'https://platform.openai.com/api-keys', padrao: 'gpt-6.1-terra',
    modelos: [
      { id: 'gpt-6-luna', nome: 'Econômico (GPT-6 Luna)' },
      { id: 'gpt-6.1-terra', nome: 'Equilibrado (GPT-6.1 Terra)' },
      { id: 'gpt-6.2-sol', nome: 'Mais capaz (GPT-6.2 Sol)' },
    ],
  },
  claude: {
    nome: 'Anthropic (Claude)', chave: 'anthropic_api_key', exemplo: 'sk-ant-...', site: 'https://platform.claude.com/settings/keys', padrao: 'claude-sonnet-5-5',
    modelos: [
      { id: 'claude-haiku-5-5', nome: 'Econômico (Claude Haiku 5.5)' },
      { id: 'claude-sonnet-5-5', nome: 'Equilibrado (Claude Sonnet 5.5)' },
      { id: 'claude-opus-5-5', nome: 'Mais capaz (Claude Opus 5.5)' },
    ],
  },
  gemini: {
    nome: 'Google (Gemini)', chave: 'gemini_api_key', exemplo: 'Cole a chave do Gemini', site: 'https://aistudio.google.com/apikey', padrao: 'gemini-3.8-flash',
    modelos: [
      { id: 'gemini-3.5-flash-lite', nome: 'Econômico (Gemini 3.5 Flash-Lite)' },
      { id: 'gemini-3.8-flash', nome: 'Equilibrado (Gemini 3.8 Flash)' },
      { id: 'gemini-4-carbon', nome: 'Mais capaz (Gemini 4 Carbon)' },
    ],
  },
};

export const providerOf = (model: string): AIProvider =>
  (model.startsWith('claude') ? 'claude' : model.startsWith('gemini') ? 'gemini' : 'openai');

// Modelos antigos da OpenAI, aceitos até 14/01/2027 (mesma regra em _shared/llm.ts).
export const isLegacy = (model: string | null | undefined): boolean => /^gpt-4(\.1|o)/.test(model ?? '') && Date.now() < Date.parse('2027-01-13T00:00:00-03:00');

// Modelo que saiu de linha aparece como o padrão do mesmo provedor.
export function currentModel(model: string | null | undefined): string {
  if (isLegacy(model)) return model!;
  const p = AI_PROVIDERS[providerOf(model ?? '')];
  return p.modelos.some((m) => m.id === model) ? model! : p.padrao;
}
