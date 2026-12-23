// Chaves do projeto dentro das Edge Functions.

// Chave secreta nova (sb_secret_...), que o Supabase entrega em
// SUPABASE_SECRET_KEYS como um JSON por nome. A service_role antiga fica de
// reserva para projeto que ainda não tem as novas.
export function projectSecretKey(): string | null {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>;
    const key = keys.default ?? Object.values(keys)[0];
    if (key) return key;
  } catch { /* formato inesperado: usa a antiga */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? null;
}

// Senha das chamadas internas (rotinas do banco e uma função chamando outra).
// Nasce no /setup e é a mesma do cofre. Não é uma chave do Supabase, porque as
// chaves novas não podem ir em "Authorization: Bearer".
export function internalToken(): string | null {
  return Deno.env.get('TOKEN_INTERNO') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? null;
}
