import { useCallback, useEffect, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { useAppUser } from '@/app/providers/AppUserProvider';
import type { Product, ProductType } from '@/types/crm';

// CRUD do catálogo de produtos (Configurações → Produtos). Os produtos podem
// ser atribuídos a leads/negócios via deal_products (DealDrawer).

export type ProductInput = Omit<Product, 'id'>;

const COLUMNS =
  'id, name, product_type, quantity, description, code, category, audience, price_full, price_promo, promo_name, promo_coupon, promo_starts_at, promo_ends_at, installments, installment_factor, checkout_url, checkout_url_alt, page_url, is_active, position';

interface UseProductsResult {
  products: Product[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  create: (input: Partial<ProductInput> & { name: string; product_type: ProductType }) => Promise<Product | null>;
  update: (id: string, patch: Partial<ProductInput>) => Promise<void>;
  // Várias alterações de uma vez (promoção em lote): recarrega só no fim.
  updateMany: (changes: Array<{ id: string; patch: Partial<ProductInput> }>) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

// Quantidade agora é opcional para qualquer tipo (classes personalizadas
// como imóveis podem ter estoque) — só sanitiza negativos.
function normalize<T extends Partial<ProductInput>>(input: T): T {
  if (input.quantity != null && input.quantity < 0) {
    return { ...input, quantity: null };
  }
  return input;
}

export function useProducts(): UseProductsResult {
  const { userId } = useAppUser();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setError(null);
    const supabase = getSupabase();
    const { data, error: err } = await supabase
      .from('products')
      .select(COLUMNS)
      .order('position', { ascending: true })
      .order('name', { ascending: true });
    if (err) setError(err.message);
    else setProducts((data ?? []) as Product[]);
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const create: UseProductsResult['create'] = async (input) => {
    if (!userId) return null;
    const supabase = getSupabase();
    const payload = normalize({ ...input, name: input.name.trim() });
    const { data, error: err } = await supabase
      .from('products')
      .insert(payload)
      .select(COLUMNS)
      .single();
    if (err) {
      setError(err.message);
      throw new Error(translateDbError(err.message));
    }
    await reload();
    return data as Product;
  };

  const update: UseProductsResult['update'] = async (id, patch) => {
    const supabase = getSupabase();
    const { error: err } = await supabase
      .from('products')
      .update(normalize(patch))
      .eq('id', id);
    if (err) {
      setError(err.message);
      throw new Error(translateDbError(err.message));
    }
    await reload();
  };

  const updateMany: UseProductsResult['updateMany'] = async (changes) => {
    const supabase = getSupabase();
    const results = await Promise.all(
      changes.map(({ id, patch }) => supabase.from('products').update(normalize(patch)).eq('id', id)),
    );
    await reload();
    const failed = results.find((r) => r.error);
    if (failed?.error) throw new Error(translateDbError(failed.error.message));
  };

  const remove: UseProductsResult['remove'] = async (id) => {
    const supabase = getSupabase();
    const { error: err } = await supabase.from('products').delete().eq('id', id);
    if (err) {
      setError(err.message);
      throw new Error(translateDbError(err.message));
    }
    await reload();
  };

  return { products, loading, error, reload, create, update, updateMany, remove };
}

// Maps the most common Postgres/PostgREST errors to actionable pt-BR messages.
function translateDbError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('products_org_code_key')) return 'Já existe um produto com esse código.';
  if (lower.includes('duplicate key')) return 'Já existe um produto com esse nome.';
  if (lower.includes('products_sales_values_chk')) return 'Confira o código (minúsculas, números e hífen), as parcelas e as datas da promoção.';
  if (lower.includes('row-level security') || lower.includes('permission denied')) return 'Você não tem permissão para esta ação.';
  if (lower.includes('violates foreign key')) return 'Não é possível excluir: o produto está vinculado a oportunidades.';
  if (lower.includes('violates check constraint') || lower.includes('invalid input')) return 'Dados inválidos. Revise os campos e tente novamente.';
  return message || 'Não foi possível concluir a operação.';
}
