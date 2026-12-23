import { useEffect, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { brl } from './ui';

export interface Venda { produto: string; valor: number; etapa: string; pago: number }

interface Linha {
  contact_id: string; title: string; value: number | null; status: string;
  stages: { name: string } | null; deal_products: { products: { name: string } | null }[] | null;
}

export const textoDaVenda = (v: Venda) => [v.produto, v.valor ? brl(v.valor) : ''].filter(Boolean).join(', ');

// Produto, valor e etapa da venda mais recente de cada contato, e quanto a pessoa já comprou.
export function useVendasPorContato(ids: string[]): Map<string, Venda> {
  const [mapa, setMapa] = useState<Map<string, Venda>>(() => new Map());
  const chave = [...new Set(ids)].sort().join(',');
  useEffect(() => {
    if (!chave) return;
    let vale = true;
    const lista = chave.split(',');
    const partes = Array.from({ length: Math.ceil(lista.length / 100) }, (_, i) => lista.slice(i * 100, (i + 1) * 100));
    void Promise.all(partes.map((p) => getSupabase().from('deals')
      .select('contact_id, title, value, status, stages(name), deal_products(products:product_id(name))')
      .in('contact_id', p).is('archived_at', null).order('updated_at', { ascending: false }))).then((r) => {
      if (!vale) return;
      const m = new Map<string, Venda>();
      for (const d of r.flatMap((x) => (x.data ?? []) as unknown as Linha[])) {
        const pago = d.status === 'won' ? Number(d.value) || 0 : 0;
        const ja = m.get(d.contact_id);
        if (ja) { ja.pago += pago; continue; }
        m.set(d.contact_id, {
          produto: (d.deal_products ?? []).map((x) => x.products?.name).filter(Boolean).join(', '),
          valor: Number(d.value) || 0, etapa: d.stages?.name ?? '', pago,
        });
      }
      setMapa(m);
    });
    return () => { vale = false; };
  }, [chave]);
  return mapa;
}
