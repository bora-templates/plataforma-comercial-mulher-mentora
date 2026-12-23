// Quem chegou na tela de pagamento da Hotmart e não concluiu: quem chamar e
// quando. Sem acesso a banco nem rede, para testar com node --test.

export type PaymentKind = 'recusado' | 'aberto';
export interface PaymentEvent {
  id: string; event: string; result: string | null; contact_id: string | null; product_id: string | null;
  payment_type: string | null; recurrence: number | null; occurred_at: string;
}

// Quem teve o cartão recusado costuma tentar de novo na mesma hora. Quem largou
// a página às vezes volta sozinho.
export const PAYMENT_WAIT_MIN: Record<PaymentKind, number> = { recusado: 20, aberto: 60 };
// Deixou nome e WhatsApp no site antes de abrir o pagamento. Se a Hotmart avisar
// qualquer coisa depois disso, vale o aviso dela.
export const PRE_CHECKOUT = 'PRE_CHECKOUT';
export const PRE_CHECKOUT_WAIT_MIN = 60; // 15 min era cedo: a pessoa só estava vendo o valor
export const PAYMENT_WINDOW_H = 36;
export const PAYMENT_QUIET_DAYS = 7;

// Boleto e Pix gerados ficam de fora: a pessoa ainda pode pagar. Se vencer, a
// Hotmart avisa com PURCHASE_EXPIRED. Parcela de compra antiga é com o suporte.
export function paymentKind(e: Pick<PaymentEvent, 'event' | 'payment_type' | 'recurrence'>): PaymentKind | null {
  if ((e.recurrence ?? 1) > 1) return null;
  if (e.event === 'PURCHASE_CANCELED') return /CARD|_PAY$/i.test(e.payment_type ?? '') ? 'recusado' : 'aberto';
  return e.event === PRE_CHECKOUT || e.event === 'PURCHASE_EXPIRED' || e.event === 'PURCHASE_OUT_OF_SHOPPING_CART' ? 'aberto' : null;
}

// Um por pessoa: vale o último aviso dela, e só depois do tempo de espera.
export function duePayments(events: PaymentEvent[], now: Date): { event: PaymentEvent; kind: PaymentKind }[] {
  const latest = new Map<string, PaymentEvent>();
  for (const e of events) {
    if (e.result !== 'pendente' || !e.contact_id) continue;
    const seen = latest.get(e.contact_id);
    if (!seen || seen.occurred_at < e.occurred_at) latest.set(e.contact_id, e);
  }
  return [...latest.values()].flatMap((event) => {
    const kind = paymentKind(event);
    const age = now.getTime() - new Date(event.occurred_at).getTime();
    return kind && event.product_id && age >= (event.event === PRE_CHECKOUT ? PRE_CHECKOUT_WAIT_MIN : PAYMENT_WAIT_MIN[kind]) * 60_000 && age <= PAYMENT_WINDOW_H * 3600_000 ? [{ event, kind }] : [];
  });
}

// Variáveis do modelo de pagamento: {{1}} primeiro nome, {{2}} nome do produto.
export function paymentValues(contactName: string | null | undefined, productName: string): [string, string] {
  const first = (contactName ?? '').trim().match(/^\p{L}{2,}/u)?.[0];
  return [first ? first[0].toUpperCase() + first.slice(1).toLowerCase() : 'tudo bem', productName.trim()];
}
