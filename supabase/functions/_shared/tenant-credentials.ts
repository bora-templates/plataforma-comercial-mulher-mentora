// Reads app credentials from encrypted public.org_settings rows — one set per
// organization (multi-tenant build). Fonte de verdade: public.org_settings (KV
// cifrado), via getCredential. Este modulo e apenas um wrapper tipado — nao le
// env vars de aplicacao.

import { getCredentials } from './credentials.ts';

export interface AppCredentials {
  zernio_api_key: string | null;
  zernio_account_id: string | null;
  zernio_profile_id: string | null;
  openai_api_key: string | null;
  anthropic_api_key: string | null;
  gemini_api_key: string | null;
  /** Opcional: transcreve áudio. Sem ela, ou se ela recusar, a OpenAI transcreve. */
  groq_api_key: string | null;
}

function nonEmpty(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

// Qual das chaves responde quem decide é o modelo do agente (chooseLLM).
export async function loadAppCredentials(orgId: string): Promise<AppCredentials> {
  const values = await getCredentials(orgId, [
    'zernio_api_key', 'zernio_account_id', 'zernio_profile_id', 'openai_api_key', 'anthropic_api_key', 'gemini_api_key', 'groq_api_key',
  ]);
  return {
    zernio_api_key: nonEmpty(values.zernio_api_key),
    zernio_account_id: nonEmpty(values.zernio_account_id),
    zernio_profile_id: nonEmpty(values.zernio_profile_id),
    openai_api_key: nonEmpty(values.openai_api_key),
    anthropic_api_key: nonEmpty(values.anthropic_api_key),
    gemini_api_key: nonEmpty(values.gemini_api_key),
    groq_api_key: nonEmpty(values.groq_api_key),
  };
}
