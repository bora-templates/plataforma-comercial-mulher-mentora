// Baixa a mídia que o contato mandou. A Zernio entrega áudio e imagem recebidos
// por uma rota que exige a API Key da organização; sem ela responde 401. A chave
// só vai para o endereço da própria Zernio, nunca para outro servidor.
const ZERNIO_MEDIA_PREFIX = 'https://zernio.com/api/v1/';

export function fetchInboundMedia(url: string, zernioApiKey: string | null): Promise<Response> {
  const headers: Record<string, string> =
    zernioApiKey && url.startsWith(ZERNIO_MEDIA_PREFIX) ? { Authorization: `Bearer ${zernioApiKey}` } : {};
  return fetch(url, { headers });
}
