import { useEffect, useState } from 'react';
import { useAuth } from '@/app/providers/AuthProvider';
import { useAppUser } from '@/app/providers/AppUserProvider';

// Mínimo para a plataforma operar: WhatsApp (Zernio) e uma das três IAs.
const KEYS = ['zernio_api_key', 'openai_api_key', 'anthropic_api_key', 'gemini_api_key'] as const;

type ExistsMap = Record<string, { exists: boolean }>;

// Consulta GET /api/credentials (Bearer de admin) e retorna se alguma das
// chaves obrigatórias está ausente. Só roda para admin — operadores não têm
// permissão nem contexto para configurar credenciais.
export function useMissingCredentials(): { missing: boolean; loading: boolean } {
  const { session } = useAuth();
  const { role } = useAppUser();
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!session || role !== 'admin') {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const keys = KEYS.join(',');
    fetch(`/api/credentials?keys=${encodeURIComponent(keys)}`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
      .then((res) => res.json())
      .then((body: ExistsMap) => {
        if (cancelled) return;
        setMissing(!body.zernio_api_key?.exists || !(body.openai_api_key?.exists || body.anthropic_api_key?.exists || body.gemini_api_key?.exists));
      })
      .catch(() => {
        // Falha silenciosa: o banner é informativo, não bloqueia nada.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session, role]);

  return { missing, loading };
}
