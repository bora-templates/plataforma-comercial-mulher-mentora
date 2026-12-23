// ============================================================================
// Catálogo que a IA usa para vender. Funções PURAS: preço do momento, texto do
// catálogo no prompt, troca dos marcadores de link e conferência da resposta.
//
// A IA nunca escreve endereço nem calcula preço. Ela escreve um marcador
// ([LINK:codigo], [BOLETO:codigo], [PAGINA:codigo]) e o código troca pelo
// endereço certo, com o cupom que estiver valendo na hora.
// ============================================================================

export interface CatalogProduct {
  code: string | null;
  name: string;
  category: string | null;
  audience: string | null;
  description: string | null;
  price_full: number | string | null;
  price_promo: number | string | null;
  promo_name: string | null;
  promo_coupon: string | null;
  promo_starts_at: string | null;
  promo_ends_at: string | null;
  installments: number | null;
  installment_factor: number | string | null;
  checkout_url: string | null;
  checkout_url_alt: string | null;
  page_url: string | null;
  is_active: boolean;
}

const catalogNumber = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export function formatBRL(value: number): string {
  const [int, dec] = value.toFixed(2).split('.');
  return `R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
}

// A promoção vale entre o começo e o fim. Sem data, vale até alguém tirar.
export function promoIsActive(p: CatalogProduct, now: Date): boolean {
  const promo = catalogNumber(p.price_promo);
  const full = catalogNumber(p.price_full);
  if (promo === null || (full !== null && promo >= full)) return false;
  if (p.promo_starts_at && now < new Date(p.promo_starts_at)) return false;
  if (p.promo_ends_at && now > new Date(p.promo_ends_at)) return false;
  return true;
}

export function currentPrice(p: CatalogProduct, now: Date): number | null {
  return promoIsActive(p, now) ? catalogNumber(p.price_promo) : catalogNumber(p.price_full);
}

// Parcela do cartão com o acréscimo da plataforma de pagamento.
export function installmentValue(p: CatalogProduct, now: Date): number | null {
  const price = currentPrice(p, now);
  const factor = catalogNumber(p.installment_factor);
  if (price === null || !p.installments || factor === null) return null;
  return Math.round(price * factor * 100 + 1e-6) / 100;
}

// Endereços de pagamento que a plataforma reconhece: Hotmart e Eduzz. Quem vende por
// outra loja inclui o endereço dela aqui e no conversation_funnel do banco.
const PAY_HOSTS = '(?:pay\\.hotmart|(?:chk|sun)\\.eduzz)\\.com';
export const hasPaymentLink = (text: string): boolean => new RegExp(`${PAY_HOSTS}/`).test(text);

// Endereço de pagamento com o cupom do momento. Promoção encerrada sai do link
// sozinha, porque o cupom é colocado aqui e não fica gravado no endereço.
export function checkoutUrl(raw: string | null, p: CatalogProduct, now: Date): string | null {
  if (!raw?.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.hostname.endsWith('hotmart.com')) {
    url.searchParams.delete('offDiscount');
    if (p.promo_coupon?.trim() && promoIsActive(p, now)) url.searchParams.set('offDiscount', p.promo_coupon.trim());
  } else if (url.hostname.endsWith('eduzz.com')) {
    url.searchParams.delete('cupom');
    if (p.promo_coupon?.trim() && promoIsActive(p, now)) url.searchParams.set('cupom', p.promo_coupon.trim());
  }
  return url.toString();
}

const catalogDay = (iso: string, tz: string): string =>
  new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit' }).format(new Date(iso));

const sellable = (products: CatalogProduct[]): CatalogProduct[] =>
  products.filter((p) => p.is_active !== false && p.code?.trim());

export function renderCatalog(products: CatalogProduct[], now: Date, tz = 'America/Sao_Paulo'): string {
  const list = sellable(products);
  if (!list.length) return 'Nenhum produto cadastrado.';
  const groups = new Map<string, CatalogProduct[]>();
  for (const p of list) {
    const key = p.category?.trim() || 'Outros';
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups].map(([category, items]) => {
    const blocks = items.map((p) => {
      const price = currentPrice(p, now);
      const full = catalogNumber(p.price_full);
      const promo = promoIsActive(p, now);
      const parcel = installmentValue(p, now);
      const lines = [`### ${p.name} (código: ${p.code})`];
      if (p.audience?.trim()) lines.push(`Para quem: ${p.audience.trim()}`);
      if (price === null) {
        lines.push('Preço: não cadastrado. Não informe valor deste produto, passe para a equipe.');
      } else {
        const cash = promo && full !== null
          ? `de ${formatBRL(full)} por ${formatBRL(price)} à vista`
          : `${formatBRL(price)} à vista`;
        const card = parcel !== null ? `, ou ${p.installments}x de ${formatBRL(parcel)} no cartão (com acréscimo)` : '';
        lines.push(`Preço de hoje: ${cash}${card}`);
        if (promo) {
          lines.push(
            `Promoção: ${p.promo_name?.trim() || 'ativa'}${p.promo_coupon ? `, cupom ${p.promo_coupon.toUpperCase()} já aplicado no link` : ''}. ` +
              (p.promo_ends_at ? `Termina em ${catalogDay(p.promo_ends_at, tz)}.` : 'Sem data de término informada: não diga quando acaba.'),
          );
        }
      }
      const links = [];
      if (p.checkout_url) links.push(`cartão ou à vista [LINK:${p.code}]`);
      links.push(p.checkout_url_alt ? `boleto ou Pix parcelado [BOLETO:${p.code}]` : 'sem opção de boleto ou Pix parcelado');
      if (p.page_url) links.push(`página do produto [PAGINA:${p.code}]`);
      lines.push(`Links: ${links.join('; ')}`);
      if (p.description?.trim()) lines.push(p.description.trim());
      return lines.join('\n');
    });
    return `## ${category}\n\n${blocks.join('\n\n')}`;
  }).join('\n\n');
}

// Produto do último link de pagamento de um texto. O código do produto está
// no caminho do endereço, e as opções de pagamento vêm depois do "?".
export function linkedProduct<T extends Pick<CatalogProduct, 'checkout_url' | 'checkout_url_alt'>>(text: string, products: T[]): T | null {
  const path = (u: string | null | undefined) => u?.match(new RegExp(`${PAY_HOSTS}/([A-Za-z0-9]+)`))?.[1] ?? null;
  const last = [...text.matchAll(new RegExp(`${PAY_HOSTS}/([A-Za-z0-9]+)`, 'g'))].pop()?.[1];
  return last ? products.find((p) => path(p.checkout_url) === last || path(p.checkout_url_alt) === last) ?? null : null;
}

// Troca os marcadores pelos endereços. Marcador de código que não existe, ou de
// link que o produto não tem, volta em `invalid` para a IA refazer a resposta.
export function resolveLinkMarkers(
  reply: string,
  products: CatalogProduct[],
  now: Date,
): { text: string; invalid: string[] } {
  const byCode = new Map(sellable(products).map((p) => [p.code!.trim().toLowerCase(), p]));
  const invalid: string[] = [];
  const text = reply.replace(/\[\s*(link|boleto|pagina|página)\s*:\s*([a-z0-9_-]+)\s*\]/gi, (whole, kind: string, code: string) => {
    const p = byCode.get(code.toLowerCase());
    const k = kind.toLowerCase();
    const url = !p
      ? null
      : k === 'link'
        ? checkoutUrl(p.checkout_url, p, now)
        : k === 'boleto'
          ? checkoutUrl(p.checkout_url_alt, p, now)
          : p.page_url;
    if (!url) {
      invalid.push(whole);
      return '';
    }
    return url;
  });
  return { text, invalid };
}

const plainWords = (text: string): string[] =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/https?:\/\/\S+/g, ' ').match(/[a-z0-9]{3,}/g) ?? [];

// Palavra que não separa um produto do outro: aparece na fala comum ou diz só o tipo.
const VAGUE_WORDS = new Set(['sao', 'dos', 'das', 'para', 'com', 'produto', 'curso', 'completo', 'pacote', 'plano', 'combo', 'kit', 'online']);

// Link de um produto enquanto a conversa está em outro. `messages` vai da mais nova
// para a mais antiga, começando pela própria resposta: vale a primeira que cita um
// produto do catálogo. Sem produto citado, não há o que conferir.
export function wrongProductMarkers(
  reply: string,
  messages: string[],
  products: CatalogProduct[],
): { markers: string[]; linked: string[]; mentioned: string[] } {
  const none = { markers: [], linked: [], mentioned: [] };
  const list = sellable(products);
  const markers = [...reply.matchAll(/\[\s*(?:link|boleto|pagina|página)\s*:\s*([a-z0-9_-]+)\s*\]/gi)];
  if (!markers.length) return none;

  const byWord = new Map<string, Set<CatalogProduct>>();
  for (const p of list) {
    for (const w of new Set(plainWords(`${p.code} ${p.name}`))) {
      if (!VAGUE_WORDS.has(w)) byWord.set(w, (byWord.get(w) ?? new Set()).add(p));
    }
  }
  // Palavra usada em muitos produtos também não separa.
  for (const [w, ps] of byWord) if (ps.size > 3) byWord.delete(w);

  const ownText = reply.replace(/\[[^\]]*\]/g, ' ');
  for (const message of [ownText, ...messages]) {
    const cited = new Set(plainWords(message).flatMap((w) => [...(byWord.get(w) ?? [])]));
    if (!cited.size) continue;
    const wrong = markers.filter((m) => {
      const p = list.find((x) => x.code!.trim().toLowerCase() === m[1].toLowerCase());
      return p && !cited.has(p);
    });
    if (!wrong.length) return none;
    return {
      markers: wrong.map((m) => m[0]),
      linked: [...new Set(wrong.map((m) => list.find((x) => x.code!.trim().toLowerCase() === m[1].toLowerCase())!.name))],
      mentioned: [...cited].map((p) => p.name),
    };
  }
  return none;
}

const urlsIn = (text: string): string[] =>
  (text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []).map((u) => u.replace(/[.,;:!?*_]+$/, ''));

// Endereços da resposta que não vieram do catálogo nem do texto que a IA recebeu.
export function foreignLinks(reply: string, products: CatalogProduct[], now: Date, trusted: string): string[] {
  const allowed = new Set<string>(urlsIn(trusted));
  for (const p of sellable(products)) {
    for (const u of [checkoutUrl(p.checkout_url, p, now), checkoutUrl(p.checkout_url_alt, p, now), p.page_url]) {
      if (u) allowed.add(u);
    }
  }
  return urlsIn(reply).filter((u) => !allowed.has(u));
}

const moneyIn = (text: string): string[] =>
  [...text.matchAll(/R\$\s?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/g)]
    .map((m) => `${m[1].replace(/\./g, '')}.${(m[2] ?? '0').padEnd(2, '0')}`);

// Valores em reais da resposta que não aparecem em nada que a IA recebeu.
export function unknownPrices(reply: string, trusted: string): string[] {
  const allowed = new Set(moneyIn(trusted));
  return moneyIn(reply).filter((v) => !allowed.has(v));
}

// O link de pagamento vai sozinho em uma mensagem, depois do texto. Devolve as
// mensagens na ordem de envio.
export function splitPaymentLinks(text: string): string[] {
  const links = [...new Set(text.match(new RegExp(`https://${PAY_HOSTS}/[^\\s)\\]]+`, 'g')) ?? [])].map((u) => u.replace(/[.,;:!]+$/, ''));
  if (!links.length) return text.trim() ? [text.trim()] : [];
  let rest = text;
  for (const u of links) rest = rest.split(u).join('');
  rest = rest.split('\n').map((l) => l.replace(/[ \t]{2,}/g, ' ').trim()).filter((l) => !/^[.,;:!()\[\]]+$/.test(l)).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim().replace(/\s*:\s*[.,;]?$/, '');
  return rest ? [rest, ...links] : links;
}

// Código da conversa no link de pagamento. A Hotmart devolve o `sck` no aviso da
// compra, e a venda é ligada à conversa mesmo com outro telefone e outro e-mail.
// Na Eduzz vai no utm_content, o campo que ela devolve, e no trk.
// Curto e neutro de propósito: a pessoa vê o endereço. A leitura está em hotmart_apply.
export function tagPaymentLink(message: string, conversationId: string): string {
  if (!new RegExp(`^https://${PAY_HOSTS}/\\S+$`).test(message)) return message;
  const url = new URL(message);
  const code = `wa-${conversationId.replace(/-/g, '').slice(0, 12)}`;
  for (const k of url.hostname.endsWith('eduzz.com') ? ['utm_content', 'trk'] : ['sck']) url.searchParams.set(k, code);
  return url.toString();
}
