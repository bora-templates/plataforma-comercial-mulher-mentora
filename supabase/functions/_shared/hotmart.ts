// Leitura dos avisos (webhook 2.0.0) da Hotmart. Sem acesso a banco nem rede,
// para testar com node --test.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
const str = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
  return s || null;
};
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export interface HotmartEvent {
  event_id: string; event: string; purchase_status: string | null; transaction: string | null; occurred_at: string;
  buyer_name: string | null; buyer_email: string | null; buyer_phone: string | null;
  hotmart_product_id: string | null; product_name: string | null; offer_code: string | null; coupon: string | null;
  amount: number | null; currency: string | null; payment_type: string | null; recurrence: number | null;
  origin_code: string | null; // `sck` do link: diz de qual conversa a compra saiu
  site_code: string | null;   // `xcod` do link: diz quem preencheu o pré-checkout do site
}

// A compra traz DDD e número em campos separados; o carrinho traz tudo junto com
// o 55. Número que não fecha com um telefone é descartado: melhor achar a pessoa
// pelo e-mail do que criar contato com telefone errado.
export function hotmartPhone(phone: unknown, areaCode: unknown, countryIso: unknown): string | null {
  const brazil = !str(countryIso) || str(countryIso)!.toUpperCase() === 'BR';
  let d = (str(phone) ?? '').replace(/\D/g, '').replace(/^0+/, '');
  const ddd = (str(areaCode) ?? '').replace(/\D/g, '').replace(/^0+/, '');
  if (!d) return null;
  if (!brazil) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if ((d.length === 8 || d.length === 9) && ddd.length === 2) d = `${ddd}${d}`;
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return /^55[1-9][1-9]\d{8,9}$/.test(d) ? `+${d}` : null;
}

// No Parcelado Hotmart todos os valores do aviso são de uma parcela. A compra
// (primeira cobrança) entra pelo total contratado; as seguintes ficam como vieram.
function purchaseAmount(purchase: Record<string, unknown>): number | null {
  const value = num(obj(purchase.price).value);
  const payment = obj(purchase.payment);
  const times = num(payment.installments_number) ?? 1;
  if (value === null || str(payment.type) !== 'HOTMART_INSTALLMENTS' || times <= 1 || (num(purchase.recurrence_number) ?? 1) > 1) return value;
  return Math.round(value * times * 100) / 100;
}

export function parseHotmartEvent(body: unknown): HotmartEvent | null {
  const root = obj(body);
  const event = str(root.event);
  const id = str(root.id);
  if (!event || !id) return null;
  const data = obj(root.data);
  const product = obj(data.product);
  const buyer = obj(data.buyer);
  const purchase = obj(data.purchase);
  const offer = obj(purchase.offer ?? data.offer);
  const price = obj(purchase.price);
  const country = obj(purchase.checkout_country ?? data.checkout_country).iso ?? obj(buyer.address).country_iso;
  const when = num(purchase.approved_date) ?? num(root.creation_date);
  // Data fora da realidade (o teste da Hotmart manda 1970) vira a hora de chegada.
  const at = when && when > 1_500_000_000_000 && when < Date.now() + 86_400_000 ? new Date(when) : new Date();
  return {
    event_id: id, event: event.toUpperCase(), purchase_status: str(purchase.status), transaction: str(purchase.transaction),
    occurred_at: at.toISOString(), buyer_name: str(buyer.name), buyer_email: str(buyer.email)?.toLowerCase() ?? null,
    buyer_phone: hotmartPhone(buyer.checkout_phone ?? buyer.phone, buyer.checkout_phone_code, country),
    hotmart_product_id: str(product.id), product_name: str(product.name), offer_code: str(offer.code),
    coupon: str(offer.coupon_code), amount: purchaseAmount(purchase), currency: str(price.currency_value),
    payment_type: str(obj(purchase.payment).type), recurrence: num(purchase.recurrence_number),
    origin_code: str(obj(purchase.origin ?? data.origin).sck), site_code: str(obj(purchase.origin ?? data.origin).xcod),
  };
}

export interface LinkableProduct {
  id: string; name: string; checkout_url: string | null; checkout_url_alt: string | null; hotmart_ids: string[] | null;
}
const plain = (s: string): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Produto do catálogo: número já ligado, código da oferta no link de pagamento,
// número dentro do link e, por último, nome idêntico. Na dúvida fica sem produto e
// a tela pede para ligar: nome parecido já trocou um produto por outro.
export function matchProduct(e: HotmartEvent, products: LinkableProduct[]): string | null {
  const only = (list: LinkableProduct[]) => (list.length === 1 ? list[0].id : null);
  const urls = (p: LinkableProduct) => [p.checkout_url, p.checkout_url_alt].filter(Boolean) as string[];
  const id = e.hotmart_product_id;
  // O número da Eduzz vem com "eduzz:" na frente e só vale em link da Eduzz.
  const eduzz = id?.startsWith('eduzz:') ? id.slice(6).replace(/\W/g, '') : null;
  const inLink = eduzz ? new RegExp(`(chk|sun)\\.eduzz\\.com/${eduzz}([/?]|$)`) : new RegExp(`hotmart\\.com/[A-Z]${id?.replace(/\D/g, '') || 'x'}[A-Z](\\?|$)`);
  return (id && only(products.filter((p) => p.hotmart_ids?.includes(id))))
    || (e.offer_code && only(products.filter((p) => urls(p).some((u) => new RegExp(`[?&]off=${e.offer_code!.replace(/\W/g, '')}(&|$)`).test(u)))))
    || (id && only(products.filter((p) => urls(p).some((u) => inLink.test(u)))))
    || (e.product_name && only(products.filter((p) => plain(p.name) === plain(e.product_name!))))
    || null;
}

export interface PurchaseRow {
  event_id?: string; event: string; result: string | null; product_name: string | null; transaction: string | null; occurred_at: string; created_at?: string;
  products?: { name: string } | null;
}

// O que a Hotmart ou a Eduzz sabe da pessoa, em frases para o prompt. Recebe do mais novo
// para o mais antigo.
export function purchaseSituation(rows: PurchaseRow[], tz = 'America/Sao_Paulo'): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  const refunded = new Set(rows.filter((r) => r.result === 'reembolso').map((r) => r.transaction));
  // O pedido de reembolso vem primeiro: a Hotmart repete nele a data da compra, e a compra não pode tapar o pedido.
  const ordered = [...rows.filter((r) => r.event === 'PURCHASE_PROTEST'), ...rows.filter((r) => r.event !== 'PURCHASE_PROTEST')];
  for (const r of ordered) {
    const name = r.products?.name ?? r.product_name ?? 'produto não identificado';
    const day = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit' }).format(new Date(r.occurred_at));
    const sale = r.result === 'venda' || r.result === 'ja_registrada';
    if (r.event === 'PURCHASE_PROTEST' && r.result !== 'teste') {
      if (seen.has(name)) continue;
      seen.add(name);
      const bought = rows.find((x) => x.transaction === r.transaction && (x.event === 'PURCHASE_APPROVED' || x.event === 'PURCHASE_COMPLETE'));
      // No pedido de reembolso a Hotmart repete a data da compra: vale a chegada do aviso.
      const asked = r.created_at ?? r.occurred_at;
      const days = bought ? Math.floor((Date.parse(asked) - Date.parse(bought.occurred_at)) / 86_400_000) : null;
      const prazo = days === null ? 'Não dá para saber a data da compra.'
        : days <= 7 ? `Comprou ${days === 0 ? 'no mesmo dia' : `${days} ${days === 1 ? 'dia' : 'dias'} antes`}, dentro dos 7 dias de garantia.`
          : `Comprou ${days} dias antes, fora dos 7 dias de garantia.`;
      const askedDay = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit' }).format(new Date(asked));
      lines.push(`A pessoa pediu reembolso de ${name} em ${askedDay}. ${prazo} Pergunte com calma o que aconteceu, sem tentar segurar e sem oferecer nada em troca. Quando ela disser o motivo, escreva numa linha própria [MOTIVO_REEMBOLSO: o motivo em poucas palavras]. Quem faz o reembolso é o suporte, e se ela quiser seguir com o pedido, passe o contato do suporte.`);
      continue;
    }
    if (!sale && r.result !== 'pendente' && r.result !== 'reembolso') continue;
    if (sale && refunded.has(r.transaction)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    if (sale) lines.push(`A ${r.event_id?.startsWith('eduzz:') ? 'Eduzz' : 'Hotmart'} confirmou o pagamento de ${name} em ${day}. A pessoa já comprou esse produto: não ofereça ele de novo.`);
    else if (r.result === 'reembolso') lines.push(`A compra de ${name} foi reembolsada ou contestada em ${day}. Se ela tocar no assunto, passe para a equipe.`);
    else if (r.event === 'PURCHASE_BILLET_PRINTED') lines.push(`A pessoa gerou boleto ou Pix de ${name} em ${day} e o pagamento ainda não foi confirmado.`);
    else if (r.event === 'PURCHASE_CANCELED') lines.push(`A pessoa tentou pagar ${name} em ${day} e o pagamento não passou.`);
    else lines.push(`A pessoa abriu o pagamento de ${name} em ${day} e não concluiu.`);
  }
  return lines.join(' ');
}

// Comparação que não revela, pelo tempo, quantos caracteres acertou.
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ (y[i % (y.length || 1)] ?? 0);
  return diff === 0 && x.length > 0;
}
