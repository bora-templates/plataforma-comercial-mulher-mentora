import { createClient } from '@supabase/supabase-js';
import { credentialDates, getCredential, setCredential } from '../src/lib/credentials.js';
import { requireAdmin } from '../src/lib/admin-auth.js';
import { setupConfig } from '../setup.config.js';

type ApiRequest = {
  method?: string;
  query: { keys?: string; testar?: string };
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
};

type ApiResponse = {
  status: (code: number) => ApiResponse;
  json: (body: unknown) => void;
  end: () => void;
};

function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase core nao configurado.');
  return createClient(url, key, { auth: { persistSession: false } });
}

function normalizeBody(body: unknown): Record<string, string> {
  const source =
    body && typeof body === 'object' && 'credentials' in body
      ? (body as { credentials: unknown }).credentials
      : body;
  if (!source || typeof source !== 'object') return {};
  const entries = Object.entries(source as Record<string, unknown>);
  return Object.fromEntries(
    entries.filter(([, value]) => typeof value === 'string'),
  ) as Record<string, string>;
}

async function markAppCredentialsSaved() {
  const supabase = getSupabaseAdmin();
  await supabase.schema('public').from('_bootstrap_state').upsert({
    step: 'app_credentials_saved',
    completed_at: new Date().toISOString(),
    metadata: { source: 'api/credentials' },
  });
}

async function validateCredential(key: string, value: string) {
  const field = setupConfig.appCredentials.find((item) => item.key === key);
  if (!field || value.trim() === '') return { ok: true };
  return field.validate(value);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();

    const auth = await requireAdmin(req.headers?.authorization ?? req.headers?.Authorization);
    if (!auth.ok) {
      return res.status(auth.status).json({ success: false, message: auth.message });
    }

    if (req.method === 'GET') {
      const keys = String(req.query.keys ?? '')
        .split(',')
        .map((key) => key.trim())
        .filter(Boolean);
      const dates = await credentialDates(auth.orgId, keys);
      // testar=1: confere na empresa dona de cada chave salva. Devolve só o resultado.
      const entries = await Promise.all(keys.map(async (key) => {
        const base = { exists: Boolean(dates[key]), saved_at: dates[key] ?? null };
        if (req.query.testar !== '1' || !base.exists) return [key, base] as const;
        try {
          const check = await validateCredential(key, (await getCredential(auth.orgId, key)) ?? '');
          return [key, { ...base, ok: check.ok, message: check.message ?? null }] as const;
        } catch {
          return [key, { ...base, ok: null, message: 'Não deu para conferir agora.' }] as const;
        }
      }));
      return res.status(200).json(Object.fromEntries(entries));
    }

    const credentials = normalizeBody(req.body);
    for (const [key, value] of Object.entries(credentials)) {
      const result = await validateCredential(key, value);
      if (!result.ok) {
        return res.status(400).json({
          success: false,
          error_code: 'INVALID_CREDENTIAL',
          key,
          message: result.message ?? 'Credencial invalida.',
        });
      }
    }

    for (const [key, value] of Object.entries(credentials)) {
      if (value.trim() === '') continue;
      await setCredential(auth.orgId, key, value.trim());
    }
    await markAppCredentialsSaved();
    return res.status(200).json({ success: true });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err instanceof Error ? err.message : 'Erro interno',
    });
  }
}
