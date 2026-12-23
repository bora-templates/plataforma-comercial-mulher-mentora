// Em que fila cada conversa entra. Sem import de código de propósito: o teste
// tests/functions/filas.test.mjs roda este arquivo direto no Node.
import type { ConversationWithContact } from '../types/inbox';

export type Quem = 'ia' | 'eu' | 'colega' | 'ninguem';
export type Fila = 'vez' | 'atendente' | 'colegas' | 'fechada';

export interface IA {
  is_active: boolean;
  active_whatsapp: boolean;
  active_instagram: boolean;
  test_mode?: boolean;
  test_allowlist?: string[] | null;
}

type C = Pick<
  ConversationWithContact,
  'status' | 'ai_paused' | 'handoff_at' | 'assigned_to' | 'channel' | 'provider' | 'waitingSince' | 'lastSender' | 'lastInboundAt'
>;

// Segue o motor da IA: ela só responde com a conversa em ai_active, sem pausa,
// com o canal ligado e, no modo de teste, só para números de WhatsApp da lista.
export function quemAtende(c: C, eu: string | null, ia: IA | null, numeroLiberado: boolean): Quem {
  const canalLigado = !ia || (ia.is_active && (c.channel === 'instagram' ? ia.active_instagram : ia.active_whatsapp));
  const liberado = !ia?.test_mode || numeroLiberado;
  if (!c.ai_paused && c.status === 'ai_active' && canalLigado && liberado) return 'ia';
  if (!c.assigned_to) return 'ninguem';
  return c.assigned_to === eu ? 'eu' : 'colega';
}

// A IA responde em menos de um minuto. Passou disto, alguém precisa olhar.
export const IA_PARADA_MS = 5 * 60 * 1000;

export const iaParada = (c: C, quem: Quem, agora: number): boolean =>
  quem === 'ia' && Boolean(c.waitingSince) && agora - new Date(c.waitingSince!).getTime() >= IA_PARADA_MS;

// A pessoa espera resposta da equipe. Quando a IA passa a conversa, a última
// mensagem é dela ("vou chamar a equipe"), mas quem deve é a equipe. Quem só
// assumiu uma conversa já respondida não deve nada.
export const equipeDeve = (c: C): boolean =>
  Boolean(c.waitingSince) || Boolean(c.ai_paused && c.handoff_at && c.lastSender === 'ai');

// A fila diz quem cuida da conversa. "vez" junta o que precisa de alguém agora:
// o que é meu ou de ninguém, e a conversa em que a IA não respondeu.
export function filaDe(c: C, quem: Quem, agora: number): Fila {
  if (c.status === 'closed') return 'fechada';
  if (quem === 'ia') return iaParada(c, quem, agora) ? 'vez' : 'atendente';
  return equipeDeve(c) && quem !== 'colega' ? 'vez' : 'colegas';
}

// A Meta só aceita texto livre até 24 horas depois da última fala da pessoa. O
// WhatsApp por QR code (uazapi) não tem esse limite.
export function foraDoPrazo(c: C, agora: number): boolean {
  if (c.provider === 'uazapi' && c.channel !== 'instagram') return false;
  return !c.lastInboundAt || agora - new Date(c.lastInboundAt).getTime() >= 24 * 60 * 60 * 1000;
}
