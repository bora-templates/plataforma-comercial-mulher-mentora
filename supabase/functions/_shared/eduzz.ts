// Leitura dos avisos da Eduzz (webhook do console.eduzz.com, eventos myeduzz.* e
// sun.*). Cada aviso é traduzido para a mesma linguagem dos avisos da Hotmart e entra
// na mesma tabela, hotmart_events: funil, Resultados, retorno e reembolso valem para as
// duas sem regra repetida. O que é da Eduzz leva "eduzz:" na frente do id do aviso, da
// fatura e do produto, para nunca se confundir com um número da Hotmart.
// Formato lido em developers.eduzz.com em 23/12/2026. Sem banco nem rede, para testar com node --test.
import { hotmartPhone, type HotmartEvent } from './hotmart.ts';

export const EDUZZ_PREFIX = 'eduzz:';

type EduzzJson = Record<string, unknown>;
const edzObj = (v: unknown): EduzzJson => (v && typeof v === 'object' && !Array.isArray(v) ? v as EduzzJson : {});
const edzStr = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
  return s || null;
};
const edzNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const edzId = (v: unknown): string | null => { const s = edzStr(v); return s ? EDUZZ_PREFIX + s : null; };

const PAYMENT: Record<string, string> = {
  creditcard: 'CREDIT_CARD', pix: 'PIX', bankslip: 'BILLET',
  installmentbankslip: 'HOTMART_INSTALLMENTS', // é assim que os Resultados conhecem boleto parcelado
};
const paymentOf = (v: unknown): string | null => {
  const s = edzStr(v);
  return s ? PAYMENT[s.toLowerCase().replace(/[^a-z]/g, '')] ?? s.toUpperCase() : null;
};

export interface EduzzItem { eduzz_id: string; name: string | null; value: number | null }
export interface EduzzEvent extends HotmartEvent {
  contract_id: string | null; // assinatura: a 2ª fatura do mesmo contrato é renovação
  extras: EduzzItem[];        // order bump na mesma fatura
}

// Evento da Eduzz -> nome que o funil conhece. null: não é de venda, não se guarda.
function eventName(event: string, data: EduzzJson, payment: string | null): string | null {
  switch (event) {
    case 'myeduzz.invoice_paid': return 'PURCHASE_APPROVED';
    // Cartão em análise ainda não é desistência; boleto e Pix gerados esperam pagamento.
    case 'myeduzz.invoice_opened':
    case 'myeduzz.invoice_waiting_payment':
      return payment === 'BILLET' || payment === 'PIX' || payment === 'HOTMART_INSTALLMENTS' ? 'PURCHASE_BILLET_PRINTED' : 'PURCHASE_OPENED';
    case 'myeduzz.invoice_canceled': return 'PURCHASE_CANCELED';
    case 'myeduzz.invoice_expired': return 'PURCHASE_EXPIRED';
    case 'myeduzz.invoice_recovering': return 'PURCHASE_DELAYED';
    case 'myeduzz.invoice_waiting_refund': return 'PURCHASE_PROTEST';
    case 'myeduzz.invoice_refunded': return 'PURCHASE_REFUNDED';
    // A contestação passa por análise. Só a perdida desfaz a venda.
    case 'myeduzz.invoice_chargeback':
      return edzStr(edzObj(data.chargeback).status) === 'refunded' ? 'PURCHASE_CHARGEBACK' : 'DISPUTE_IN_REVIEW';
    case 'sun.cart_abandonment': {
      const step = (edzStr(data.lastStep) ?? '').replace(/-/g, '_');
      if (step === 'payment_success') return null;
      return step === 'payment_failed' ? 'PURCHASE_CANCELED' : 'PURCHASE_OUT_OF_SHOPPING_CART';
    }
    default: return null;
  }
}

// Marcação do link. O código da conversa (wa-) e o do pré-checkout (pc-) podem vir em
// qualquer campo de rastreio; a origem do anúncio fica no formato fonte|mídia|campanha.
function tracking(data: EduzzJson): { origin_code: string | null; site_code: string | null } {
  const utm = edzObj(data.utm);
  const t = edzObj(data.tracker);
  const v = (a: string, b: string) => edzStr(utm[a]) ?? edzStr(t[b]);
  const parts = [v('source', 'utmSource'), v('medium', 'utmMedium'), v('campaign', 'utmCampaign'), v('content', 'utmContent'), v('term', 'utmTerm')];
  const codes = [t.code1, t.code2, t.code3].map(edzStr);
  const find = (re: RegExp) => [...codes, ...parts].find((c) => c && re.test(c)) ?? null;
  const site = find(/^pc-[0-9a-f]{12}$/);
  const origin = parts[0] ? parts.map((p) => (p ?? '').replace(/\|/g, ' ')).join('|') : codes.find((c) => c && c !== site) ?? null;
  return { origin_code: find(/^wa-[0-9a-f]{12}$/) ?? origin, site_code: site };
}

// O exemplo de teste da Eduzz usa um comprador fictício com e-mail comum.
const isSample = (email: string | null, phone: string | null) =>
  Boolean(email && /@example\.(com|org|net)$/i.test(email)) || (email?.toLowerCase() === 'johndoe@gmail.com' && /9{9}$/.test((phone ?? '').replace(/\D/g, '')));

/** 'ping': teste do endereço. null: aviso sem id. 'ignorado': evento que não é de venda. */
export function parseEduzzEvent(body: unknown): EduzzEvent | 'ping' | 'ignorado' | null {
  const root = edzObj(body);
  const name = edzStr(root.event);
  if (name === 'ping') return 'ping';
  const id = edzStr(root.id);
  if (!name || !id) return null;
  const data = edzObj(root.data);
  const cart = name === 'sun.cart_abandonment';
  const payment = paymentOf(data.paymentMethod ?? edzObj(data.payment).method);
  const event = eventName(name, data, payment);
  if (!event) return 'ignorado';

  const buyer = edzObj(cart ? data.customer : data.buyer);
  const country = edzStr(edzObj(buyer.address).country);
  const iso = !country || /^(br|bra|brasil|brazil)$/i.test(country) ? 'BR' : country;
  const phones = [buyer.cellphone, buyer.phone, buyer.phone2].map(edzStr);
  const phone = phones.map((p) => hotmartPhone(p, null, iso)).find(Boolean) ?? null;
  const email = edzStr(buyer.email)?.toLowerCase() ?? null;

  const items = (Array.isArray(data.items) ? data.items : []).map(edzObj).filter((i) => edzStr(i.productId));
  const main = items.find((i) => i.isBump !== true) ?? items[0] ?? {};
  const cartProduct = Array.isArray(data.productId) ? data.productId[0] : data.productId;
  const refund = edzObj(data.refund);
  const dates: unknown[] = event === 'PURCHASE_APPROVED' ? [data.paidAt, root.sentDate, data.createdAt]
    : event === 'PURCHASE_REFUNDED' ? [data.refundedAt, refund.refundedAt, root.sentDate] : [root.sentDate, data.updatedAt, data.createdAt];
  // Data fora da realidade vira a hora de chegada.
  const when = dates.map((d) => Date.parse(edzStr(d) ?? '')).find((t) => t > 1_500_000_000_000 && t < Date.now() + 86_400_000);
  const price = edzObj(data.price);
  const paid = edzObj(data.paid);

  return {
    event_id: EDUZZ_PREFIX + id, event,
    purchase_status: event === 'PURCHASE_REFUNDED' && edzStr(refund.type) === 'partial' ? 'PARTIALLY_REFUNDED' : edzStr(data.status),
    transaction: edzId(cart ? data.transactionId : data.id),
    occurred_at: new Date(when ?? Date.now()).toISOString(),
    buyer_name: edzStr(buyer.name), buyer_phone: phone,
    buyer_email: isSample(email, phone) ? 'testecomprador@example.com' : email,
    hotmart_product_id: edzId(cart ? cartProduct : main.productId), product_name: edzStr(main.name),
    offer_code: null, coupon: edzStr(edzObj(main.coupon).key),
    amount: edzNum(price.value) ?? edzNum(paid.value), currency: edzStr(price.currency) ?? edzStr(paid.currency),
    payment_type: payment, recurrence: edzNum(edzObj(data.bankSlipInstallment).installmentNumber),
    contract_id: edzId(edzObj(data.contract).id), ...tracking(data),
    extras: items.filter((i) => i !== main).map((i) => ({ eduzz_id: edzId(i.productId)!, name: edzStr(i.name), value: edzNum(edzObj(i.price).value) })),
  };
}

// x-signature: HMAC-SHA256 do corpo recebido, com a chave de acesso. A documentação não
// diz se vem em hexadecimal ou base64, então valem os dois.
export async function eduzzSignatureOk(header: string | null, rawBody: string, secret: string): Promise<boolean> {
  const got = (header ?? '').trim().replace(/^sha256=/i, '');
  if (!got || !secret) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(rawBody)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const same = (a: string, b: string) => {
    let diff = a.length ^ b.length;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
    return diff === 0;
  };
  return same(got.toLowerCase(), hex) || same(got, btoa(String.fromCharCode(...mac)));
}
