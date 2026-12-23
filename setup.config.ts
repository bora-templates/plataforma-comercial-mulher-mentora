import { validateAnthropicKey, validateGeminiKey, validateGroqKey, validateOpenAIKey } from './src/lib/ai-keys.js';

export type CredentialField = {
  key: string;
  label: string;
  helpText?: string;
  docsUrl?: string;
  placeholder?: string;
  inputType?: 'text' | 'password';
  validate: (value: string) => Promise<{ ok: boolean; message?: string }>;
};

export type SetupConfig = {
  toolName: string;
  toolSlug: string;
  appCredentials: CredentialField[];
  postBootstrapRedirect: string;
};

const ok = { ok: true } as const;

// Base da API Zernio. Pode ser sobrescrita por env (testes/staging); cai no
// dominio publico por padrao. Lida server-side (api/validate, api/zernio-connect)
// e tambem aqui no validator de campo, que so roda no servidor.
export const ZERNIO_API_BASE_URL =
  (typeof process !== 'undefined' ? process.env?.ZERNIO_API_BASE_URL : undefined) ||
  'https://zernio.com/api/v1';

async function validateZernio(value: string) {
  const v = value.trim();
  if (!/^sk_[a-f0-9]{64}$/i.test(v)) {
    return {
      ok: false,
      message: 'A chave Zernio deve ter o formato sk_ seguido de 64 caracteres hex.',
    };
  }
  // Ping real: GET /accounts confirma que a chave autentica no Zernio. A
  // resolucao de accountId/profileId/numero acontece no salvar (zernio-connect).
  const res = await fetch(`${ZERNIO_API_BASE_URL}/accounts`, {
    headers: { Authorization: `Bearer ${v}` },
  });
  return res.ok
    ? ok
    : { ok: false, message: 'Chave Zernio invalida ou sem permissao.' };
}

export const setupConfig: SetupConfig = {
  toolName: 'Plataforma Comercial com IA',
  toolSlug: 'whatsapp-hub',
  postBootstrapRedirect: '/dashboard',
  // O aluno conecta o WhatsApp dentro do Zernio (Embedded Signup) e informa
  // apenas a Zernio API Key. accountId/profileId/tier/numero sao resolvidos
  // server-side no salvar (api/zernio-connect). Nada da Meta e coletado aqui.
  appCredentials: [
    {
      key: 'zernio_api_key',
      label: 'Zernio API Key',
      placeholder: 'sk_...',
      inputType: 'password',
      docsUrl: 'https://zernio.com/dashboard/api-keys',
      helpText:
        'Opcional. Atribuicao premium via Click-to-WhatsApp (ctwa_clid) + conformidade Meta. Conecte o WhatsApp no Zernio (Embedded Signup) e cole a API Key; numero, tier e webhook sao configurados automaticamente.',
      validate: validateZernio,
    },
    {
      key: 'uazapi_server_url',
      label: 'Uazapi Server URL',
      placeholder: 'https://seu-servidor.uazapi.com',
      inputType: 'text',
      helpText:
        'Opcional. Caminho acessivel (API nao-oficial). URL do seu servidor Uazapi.',
      validate: async (value) => {
        const v = value.trim();
        if (!v) return ok; // opcional
        return /^https:\/\/[^\s]+$/i.test(v)
          ? ok
          : { ok: false, message: 'Informe uma URL HTTPS valida (ex.: https://seu-servidor.uazapi.com).' };
      },
    },
    {
      key: 'uazapi_instance_token',
      label: 'Uazapi Instance Token',
      placeholder: 'token da instancia',
      inputType: 'password',
      helpText:
        'Opcional. Token da instancia Uazapi. Atribuicao via codigo de rastreio (Uazapi nao entrega ctwa_clid).',
      validate: async (value) => {
        const v = value.trim();
        if (!v) return ok; // opcional
        return v.length >= 8 ? ok : { ok: false, message: 'Token muito curto.' };
      },
    },
    {
      key: 'openai_api_key',
      label: 'Chave da OpenAI',
      placeholder: 'sk-...',
      inputType: 'password',
      docsUrl: 'https://platform.openai.com/api-keys',
      helpText: 'Responde com os modelos GPT, transcreve áudio e busca nos documentos.',
      validate: validateOpenAIKey,
    },
    {
      key: 'anthropic_api_key',
      label: 'Chave da Anthropic',
      placeholder: 'sk-ant-...',
      inputType: 'password',
      docsUrl: 'https://platform.claude.com/settings/keys',
      helpText: 'Responde com os modelos Claude.',
      validate: validateAnthropicKey,
    },
    {
      key: 'gemini_api_key',
      label: 'Chave do Gemini',
      placeholder: 'Cole a chave do Gemini',
      inputType: 'password',
      docsUrl: 'https://aistudio.google.com/apikey',
      helpText: 'Responde com os modelos Gemini, transcreve áudio e busca nos documentos.',
      validate: validateGeminiKey,
    },
    {
      key: 'groq_api_key',
      label: 'Chave da Groq',
      placeholder: 'gsk_...',
      inputType: 'password',
      docsUrl: 'https://console.groq.com/keys',
      helpText: 'Opcional: transcreve os áudios. Sem ela, a OpenAI transcreve.',
      validate: validateGroqKey,
    },
    {
      key: 'app_url',
      label: 'App URL',
      placeholder: 'https://plataforma-comercial.suaconta.workers.dev',
      inputType: 'text',
      helpText: 'Opcional. URL publica usada em links de convite. Derivada do deploy se vazia.',
      validate: async (value) => {
        const v = value.trim();
        if (!v) return ok; // opcional
        return /^https:\/\/.+/i.test(v)
          ? ok
          : { ok: false, message: 'Informe uma URL HTTPS publica.' };
      },
    },
    {
      // Token do canal Instagram (via Zernio). Gerenciado pelo card
      // "Canais" em Configuracoes; oculto da lista de Credenciais.
      key: 'instagram_access_token',
      label: 'Instagram Access Token',
      placeholder: 'IG...',
      inputType: 'password',
      helpText: 'Token do Instagram conectado no Zernio. Cifrado no banco (CRYPTO_KEY).',
      validate: async (value) => {
        const v = value.trim();
        if (!v) return ok; // opcional: sem token = canal desligado
        return v.length >= 8 ? ok : { ok: false, message: 'Token muito curto.' };
      },
    },
  ],
};
