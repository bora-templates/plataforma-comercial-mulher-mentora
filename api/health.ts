// Diz se a plataforma já tem as chaves do projeto. Nunca devolve segredo.
type ApiRequest = { method?: string };
type ApiResponse = { status: (code: number) => ApiResponse; json: (body: unknown) => void; end: () => void };

export default function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method && req.method !== 'GET') return res.status(405).end();
  const ready = Boolean(process.env.SUPABASE_URL);
  return res.status(ready ? 200 : 503).json({ ready });
}
