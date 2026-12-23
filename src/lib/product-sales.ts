// Conversões da tela de Produtos. O preço que a IA informa é calculado em
// supabase/functions/_shared/sales-catalog.ts; aqui só se prepara o cadastro.
import type { Product } from '@/types/crm';

const num = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** "1.297,50", "297" ou "297.5" → número. Vazio → null. Inválido → undefined. */
export function parseMoney(raw: string): number | null | undefined {
  const t = raw.replace(/[R$\s]/g, '');
  if (!t) return null;
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined;
}

export const moneyInput = (v: number | string | null): string => {
  const n = num(v);
  return n === null ? '' : n.toFixed(2).replace('.', ',');
};

export const brl = (v: number | string | null): string => {
  const n = num(v);
  return n === null ? 'sem preço' : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

export type PromoState = 'none' | 'active' | 'scheduled' | 'ended';

export function promoState(p: Pick<Product, 'price_full' | 'price_promo' | 'promo_starts_at' | 'promo_ends_at'>, now = new Date()): PromoState {
  const promo = num(p.price_promo);
  const full = num(p.price_full);
  if (promo === null || (full !== null && promo >= full)) return 'none';
  if (p.promo_starts_at && now < new Date(p.promo_starts_at)) return 'scheduled';
  if (p.promo_ends_at && now > new Date(p.promo_ends_at)) return 'ended';
  return 'active';
}

// <input type="datetime-local"> trabalha no horário do computador de quem edita.
export const toLocalInput = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
export const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);

/** Preço com desconto em % ou em reais, sem passar de zero. */
export function discounted(full: number | string | null, kind: 'percent' | 'amount', value: number): number | null {
  const price = num(full);
  if (price === null) return null;
  const cut = kind === 'percent' ? price * (1 - value / 100) : price - value;
  return cut <= 0 || cut >= price ? null : Math.round(cut * 100) / 100;
}

/** "Plano Anual 2027" → "plano-anual-2027". */
export const codeFromName = (name: string): string =>
  name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
