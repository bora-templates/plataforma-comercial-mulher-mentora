// ============================================================================
//  Adaptador das rotas de api/
//  ---------------------------------------------------------------------------
//  As rotas de api/ usam o formato handler(req, res). O Worker recebe um Request
//  e devolve um Response, e este arquivo faz a ponte entre os dois.
// ============================================================================

// Cada rota declara só o pedaço de req/res que usa, então aqui o tipo é aberto.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NodeHandler = (req: any, res: any) => unknown;

type ResponseBody = NonNullable<ConstructorParameters<typeof Response>[0]>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// ?keys=a&keys=b vira ['a', 'b'].
function queryOf(params: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = all.length > 1 ? all : all[0];
  }
  return out;
}

async function bodyOf(request: Request): Promise<unknown> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  const text = await request.text();
  if (!text) return undefined;
  const isJson = (request.headers.get('content-type') ?? '').includes('json');
  return isJson ? JSON.parse(text) : text;
}

export async function runNodeHandler(handler: NodeHandler, request: Request): Promise<Response> {
  const url = new URL(request.url);

  let body: unknown;
  try {
    body = await bodyOf(request);
  } catch {
    return json(400, { success: false, message: 'Corpo da requisição não é um JSON válido.' });
  }

  const headers = new Headers();
  let status = 200;
  let payload: ResponseBody | null = null;

  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    setHeader(name: string, value: string) {
      headers.set(name, String(value));
      return res;
    },
    json(value: unknown) {
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json; charset=utf-8');
      payload = JSON.stringify(value);
    },
    send(value: ResponseBody) {
      payload = value;
    },
    end(value?: ResponseBody) {
      if (value !== undefined) payload = value;
    },
  };

  try {
    await handler(
      {
        method: request.method,
        url: url.pathname + url.search,
        // Endereço em que o Worker atendeu. Serve para montar link, porque não vem de quem pede.
        origin: url.origin,
        headers: Object.fromEntries(request.headers),
        query: queryOf(url.searchParams),
        body,
      },
      res,
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'api_unhandled_error',
        path: url.pathname,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return json(500, { success: false, message: 'Erro interno.' });
  }

  // Resposta de API não pode ficar guardada, a não ser que a rota peça.
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
  return new Response(payload, { status, headers });
}

export function createApiRouter(routes: Record<string, NodeHandler>) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    const handler = Object.hasOwn(routes, path) ? routes[path] : undefined;
    if (!handler) return json(404, { success: false, message: 'Rota não encontrada.' });
    return runNodeHandler(handler, request);
  };
}
