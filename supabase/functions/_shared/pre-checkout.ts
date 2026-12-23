// Leitura do que o site manda antes de abrir o pagamento. Sem acesso a banco nem
// rede, para testar com node --test.
import { hotmartPhone } from './hotmart.ts';

export interface CheckoutProduct {
  id: string; name: string; checkout_url: string | null; checkout_url_alt: string | null; page_url: string | null; hotmart_ids: string[] | null;
}
export interface PreCheckout { name: string; phone: string; siteCode: string | null; code: string; offer: string | null }

// "https://pay.hotmart.com/A100000001B?off=abc" -> código do produto e da oferta
// "https://chk.eduzz.com/984923" -> "eduzz:984923"
export function checkoutCode(raw: unknown): { code: string; offer: string | null } | null {
  try {
    const url = new URL(String(raw));
    if (url.protocol === 'https:' && /^(chk|sun)\.eduzz\.com$/.test(url.hostname)) {
      const id = url.pathname.match(/^\/([A-Za-z0-9]{3,20})\/?$/)?.[1];
      return id ? { code: `eduzz:${id}`, offer: null } : null;
    }
    const code = url.pathname.match(/^\/([A-Z]\d{5,12}[A-Z])\/?$/)?.[1];
    return url.protocol === 'https:' && url.hostname === 'pay.hotmart.com' && code ? { code, offer: url.searchParams.get('off') } : null;
  } catch { return null; }
}

export function parsePreCheckout(body: unknown): PreCheckout | null {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (typeof b.site === 'string' && b.site.trim()) return null; // campo invisível: só robô preenche
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim() : '';
  const phone = typeof b.phone === 'string' ? hotmartPhone(b.phone, null, 'BR') : null;
  const checkout = checkoutCode(b.checkout);
  if (!/\p{L}{2,}/u.test(name) || name.length > 80 || /[<>{}@]|https?:/i.test(name)) return null;
  if (!phone || !/^\+55[1-9][1-9]9\d{8}$/.test(phone) || !checkout) return null;
  const siteCode = typeof b.code === 'string' && /^pc-[0-9a-f]{12}$/.test(b.code) ? b.code : null;
  return { name, phone, siteCode, ...checkout };
}

// Um produto só: o mesmo produto tem link de cartão e de boleto com o mesmo código.
export function productByCheckout(code: string, products: CheckoutProduct[]): CheckoutProduct | null {
  const found = products.filter((p) => [p.checkout_url, p.checkout_url_alt].some((u) => checkoutCode(u)?.code === code));
  return found.length === 1 ? found[0] : null;
}

// Só aceita pedido vindo do site que está nas páginas do catálogo.
export function originAllowed(origin: string | null, products: CheckoutProduct[]): boolean {
  if (!origin) return false;
  return products.some((p) => { try { return p.page_url ? new URL(p.page_url).origin === origin : false; } catch { return false; } });
}
