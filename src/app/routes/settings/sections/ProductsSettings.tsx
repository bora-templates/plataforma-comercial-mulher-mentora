import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Loader2, Package, Pencil, Plus, Tag, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { useProducts, type ProductInput } from '@/hooks/useProducts';
import { PRODUCT_TYPE_LABELS, type Product } from '@/types/crm';
import { LoadErrorBanner } from '@/components/LoadErrorBanner';
import {
  brl, codeFromName, discounted, fromLocalInput, moneyInput, parseMoney, promoState, toLocalInput,
} from '@/lib/product-sales';

const CUSTOM = '__custom__';
const fieldCls =
  'w-full rounded-lg border border-[var(--color-border-card)] bg-white/[0.03] px-4 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--accent-primary)]';
const PROMO_BADGE = {
  active: ['Promoção valendo', 'bg-[var(--color-success)]/15 text-[var(--color-success)]'],
  scheduled: ['Promoção agendada', 'bg-white/10 text-[var(--color-text-label)]'],
  ended: ['Promoção encerrada', 'bg-white/5 text-[var(--color-text-secondary)]'],
} as const;

interface FormState {
  name: string; code: string; type: string; customType: string; quantity: string; category: string; audience: string;
  description: string; priceFull: string; pricePromo: string; promoName: string; promoCoupon: string;
  promoStart: string; promoEnd: string; installments: string; checkout: string; checkoutAlt: string; page: string;
  active: boolean;
}

const EMPTY: FormState = {
  name: '', code: '', type: 'servico', customType: '', quantity: '', category: '', audience: '', description: '',
  priceFull: '', pricePromo: '', promoName: '', promoCoupon: '', promoStart: '', promoEnd: '', installments: '12',
  checkout: '', checkoutAlt: '', page: '', active: true,
};

function toForm(p: Product): FormState {
  const known = Boolean(PRODUCT_TYPE_LABELS[p.product_type]);
  return {
    name: p.name, code: p.code ?? '', type: known ? p.product_type : CUSTOM, customType: known ? '' : p.product_type,
    quantity: p.quantity != null ? String(p.quantity) : '', category: p.category ?? '', audience: p.audience ?? '',
    description: p.description ?? '', priceFull: moneyInput(p.price_full), pricePromo: moneyInput(p.price_promo),
    promoName: p.promo_name ?? '', promoCoupon: p.promo_coupon ?? '', promoStart: toLocalInput(p.promo_starts_at),
    promoEnd: toLocalInput(p.promo_ends_at), installments: p.installments != null ? String(p.installments) : '',
    checkout: p.checkout_url ?? '', checkoutAlt: p.checkout_url_alt ?? '', page: p.page_url ?? '', active: p.is_active,
  };
}

const isUrl = (v: string): boolean => /^https?:\/\/\S+$/i.test(v);

// Devolve o cadastro pronto ou a mensagem do que falta.
function fromForm(f: FormState): { data: Omit<ProductInput, 'position' | 'installment_factor'> } | { error: string } {
  const type = f.type === CUSTOM ? codeFromName(f.customType).replace(/-/g, '_') : f.type;
  if (!type) return { error: 'Informe o nome da classe personalizada.' };
  const priceFull = parseMoney(f.priceFull);
  const pricePromo = parseMoney(f.pricePromo);
  if (priceFull === undefined || pricePromo === undefined) return { error: 'Preço inválido. Escreva como 297,00.' };
  if (pricePromo !== null && priceFull !== null && pricePromo >= priceFull) {
    return { error: 'O preço promocional precisa ser menor que o preço cheio.' };
  }
  for (const [label, v] of [['cartão', f.checkout], ['boleto', f.checkoutAlt], ['página', f.page]]) {
    if (v.trim() && !isUrl(v.trim())) return { error: `O link de ${label} precisa começar com https://.` };
  }
  if (f.promoStart && f.promoEnd && f.promoStart >= f.promoEnd) return { error: 'A promoção termina antes de começar.' };
  const qty = Number.parseInt(f.quantity, 10);
  const parcels = Number.parseInt(f.installments, 10);
  const text = (v: string) => v.trim() || null;
  return {
    data: {
      name: f.name.trim(), product_type: type, quantity: Number.isFinite(qty) && qty >= 0 ? qty : null,
      code: codeFromName(f.code) || codeFromName(f.name) || null, category: text(f.category), audience: text(f.audience),
      description: text(f.description), price_full: priceFull, price_promo: pricePromo, promo_name: text(f.promoName),
      promo_coupon: text(f.promoCoupon), promo_starts_at: fromLocalInput(f.promoStart), promo_ends_at: fromLocalInput(f.promoEnd),
      installments: Number.isFinite(parcels) && parcels > 0 ? parcels : null, checkout_url: text(f.checkout),
      checkout_url_alt: text(f.checkoutAlt), page_url: text(f.page), is_active: f.active,
    },
  };
}

function Field({ id, label, hint, children, className }: {
  id: string; label: string; hint?: string; children: ReactNode; className?: string;
}) {
  return (
    <div className={`space-y-2 ${className ?? ''}`}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-[var(--color-text-secondary)]">{hint}</p>}
    </div>
  );
}

function ProductForm({ initial, saving, submitLabel, onSubmit, onCancel }: {
  initial: FormState; saving: boolean; submitLabel: string;
  onSubmit: (f: FormState) => Promise<void>; onCancel: () => void;
}) {
  const [f, setF] = useState(initial);
  const set = (key: keyof FormState) => (e: { target: { value: string } }) => setF((prev) => ({ ...prev, [key]: e.target.value }));
  const input = (key: keyof FormState, id: string, props: Record<string, unknown> = {}) => (
    <Input id={id} value={String(f[key])} onChange={set(key)} disabled={saving} {...props} />
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void onSubmit(f);
  };
  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Field id="p_name" label="Nome *">{input('name', 'p_name', { placeholder: 'Ex.: Plano Anual', required: true })}</Field>
        <Field id="p_code" label="Código" hint="A IA usa para achar o link. Vazio, sai do nome.">{input('code', 'p_code', { placeholder: 'plano-anual' })}</Field>
        <Field id="p_category" label="Grupo">{input('category', 'p_category', { placeholder: 'Ex.: Planos mensais' })}</Field>
        <Field id="p_type" label="Tipo">
          <select id="p_type" value={f.type} onChange={set('type')} disabled={saving} className={`${fieldCls} h-11`}>
            {Object.entries(PRODUCT_TYPE_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            <option value={CUSTOM}>Personalizado…</option>
          </select>
          {f.type === CUSTOM && input('customType', 'p_custom', { placeholder: 'Nome da classe (ex.: Imóvel)' })}
        </Field>
        <Field id="p_audience" label="Para quem é" className="md:col-span-2">{input('audience', 'p_audience', { placeholder: 'Ex.: quem está começando do zero' })}</Field>
      </div>

      <Field id="p_desc" label="O que a IA precisa saber" hint="O que está incluído, o que não está e o que ela não pode prometer.">
        <textarea id="p_desc" value={f.description} onChange={set('description')} rows={5} disabled={saving} className={`${fieldCls} py-3`} />
      </Field>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Field id="p_full" label="Preço cheio (R$)">{input('priceFull', 'p_full', { placeholder: '297,00', inputMode: 'decimal' })}</Field>
        <Field id="p_promo" label="Preço promocional (R$)">{input('pricePromo', 'p_promo', { placeholder: 'Vazio sem promoção', inputMode: 'decimal' })}</Field>
        <Field id="p_parcels" label="Parcelas no cartão">{input('installments', 'p_parcels', { type: 'number', min: 1, max: 24 })}</Field>
        <Field id="p_pname" label="Nome da promoção">{input('promoName', 'p_pname', { placeholder: 'Ex.: Promoção de Natal' })}</Field>
        <Field id="p_coupon" label="Cupom da loja">{input('promoCoupon', 'p_coupon', { placeholder: 'natal26' })}</Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:col-span-3">
          <Field id="p_start" label="Promoção começa em">{input('promoStart', 'p_start', { type: 'datetime-local' })}</Field>
          <Field id="p_end" label="Promoção termina em" hint="Depois disso a IA volta sozinha ao preço cheio.">{input('promoEnd', 'p_end', { type: 'datetime-local' })}</Field>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4">
        <Field id="p_checkout" label="Link de pagamento: cartão ou à vista" hint="Sem o cupom. Ele entra sozinho enquanto a promoção vale.">{input('checkout', 'p_checkout', { placeholder: 'https://pay.hotmart.com/... ou https://chk.eduzz.com/...' })}</Field>
        <Field id="p_alt" label="Link de pagamento: boleto ou Pix parcelado">{input('checkoutAlt', 'p_alt', { placeholder: 'Vazio se não houver' })}</Field>
        <Field id="p_page" label="Página do produto">{input('page', 'p_page', { placeholder: 'https://...' })}</Field>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-[var(--color-text-label)]">
          <input type="checkbox" checked={f.active} disabled={saving} className="accent-[var(--accent-primary)]"
            onChange={(e) => setF((prev) => ({ ...prev, active: e.target.checked }))} />
          À venda (a IA pode oferecer)
        </label>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>Cancelar</Button>
          <Button type="submit" disabled={saving || !f.name.trim()}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}{submitLabel}
          </Button>
        </div>
      </div>
    </form>
  );
}

// Promoção em vários produtos de uma vez: começa e termina sozinha.
function BulkPromotion({ products, onApply }: {
  products: Product[];
  onApply: (changes: Array<{ id: string; patch: Partial<ProductInput> }>, message: string) => Promise<void>;
}) {
  const priced = products.filter((p) => p.price_full != null && p.is_active);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [kind, setKind] = useState<'percent' | 'amount'>('percent');
  const [value, setValue] = useState('');
  const [name, setName] = useState('');
  const [coupon, setCoupon] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const amount = parseMoney(value) ?? 0;
  const chosen = priced.filter((p) => selected.has(p.id));

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const run = async (changes: Array<{ id: string; patch: Partial<ProductInput> }>, message: string) => {
    setSaving(true);
    try {
      await onApply(changes, message);
      setSelected(new Set());
    } finally {
      setSaving(false);
    }
  };
  const apply = () => {
    if (!chosen.length) return toast.error('Escolha pelo menos um produto.');
    if (!amount) return toast.error('Informe o desconto.');
    if (!coupon.trim()) return toast.error('Informe o cupom criado na Hotmart ou na Eduzz. Sem ele o link cobra o preço cheio.');
    if (start && end && start >= end) return toast.error('A promoção termina antes de começar.');
    const bad = chosen.filter((p) => discounted(p.price_full, kind, amount) === null);
    if (bad.length) return toast.error(`O desconto não cabe no preço de: ${bad.map((p) => p.name).join(', ')}.`);
    return run(chosen.map((p) => ({
      id: p.id,
      patch: {
        price_promo: discounted(p.price_full, kind, amount), promo_name: name.trim() || null, promo_coupon: coupon.trim(),
        promo_starts_at: fromLocalInput(start), promo_ends_at: fromLocalInput(end),
      },
    })), `Promoção aplicada em ${chosen.length} produto(s).`);
  };
  const clear = () => {
    if (!chosen.length) return toast.error('Escolha pelo menos um produto.');
    return run(chosen.map((p) => ({
      id: p.id,
      patch: { price_promo: null, promo_name: null, promo_coupon: null, promo_starts_at: null, promo_ends_at: null },
    })), `Promoção retirada de ${chosen.length} produto(s).`);
  };

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-bold">Promoção em vários produtos</h3>
          <p className="text-sm text-[var(--color-text-secondary)]">
            A IA passa a oferecer o preço novo no começo e volta ao preço cheio no fim, sem ninguém precisar avisar.
          </p>
        </div>
        <Button variant="secondary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Tag className="h-4 w-4" />{open ? 'Fechar' : 'Montar promoção'}
        </Button>
      </div>
      {open && (
        <div className="mt-6 space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Field id="b_value" label="Desconto">
              <div className="flex gap-2">
                <Input id="b_value" value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === 'percent' ? '25' : '100,00'} inputMode="decimal" disabled={saving} />
                <select aria-label="Tipo de desconto" value={kind} onChange={(e) => setKind(e.target.value as 'percent' | 'amount')} disabled={saving} className={`${fieldCls} h-11 max-w-24`}>
                  <option value="percent">%</option>
                  <option value="amount">R$</option>
                </select>
              </div>
            </Field>
            <Field id="b_coupon" label="Cupom da loja *"><Input id="b_coupon" value={coupon} onChange={(e) => setCoupon(e.target.value)} placeholder="natal26" disabled={saving} /></Field>
            <Field id="b_name" label="Nome da promoção"><Input id="b_name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Promoção de Natal" disabled={saving} /></Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:col-span-3">
              <Field id="b_start" label="Começa em"><Input id="b_start" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} disabled={saving} /></Field>
              <Field id="b_end" label="Termina em"><Input id="b_end" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} disabled={saving} /></Field>
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-label">{chosen.length} de {priced.length} escolhidos</span>
            <Button type="button" variant="link" size="sm" onClick={() => setSelected(chosen.length === priced.length ? new Set() : new Set(priced.map((p) => p.id)))}>
              {chosen.length === priced.length ? 'Desmarcar todos' : 'Marcar todos'}
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {priced.map((p) => {
              const after = amount && selected.has(p.id) ? discounted(p.price_full, kind, amount) : null;
              return (
                <label key={p.id} className="flex items-center gap-3 rounded-lg border border-[var(--color-border-soft)] bg-white/[0.02] px-3 py-2.5 text-sm">
                  <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} disabled={saving} className="accent-[var(--accent-primary)]" />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className="shrink-0 text-[var(--color-text-secondary)]">{brl(p.price_full)}{after !== null && <strong className="text-[var(--accent-primary)]"> → {brl(after)}</strong>}</span>
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => void clear()} disabled={saving}>Retirar promoção</Button>
            <Button type="button" onClick={() => void apply()} disabled={saving}>{saving && <Loader2 className="h-4 w-4 animate-spin" />}Aplicar promoção</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

// Ajustes › Produtos. É daqui que a IA tira preço, promoção e link de pagamento.
export function ProductsSettings() {
  const { products, loading, error, reload, create, update, updateMany, remove } = useProducts();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [saving, setSaving] = useState(false);

  const groups = useMemo(() => {
    const map = new Map<string, Product[]>();
    for (const p of products) map.set(p.category ?? 'Sem grupo', [...(map.get(p.category ?? 'Sem grupo') ?? []), p]);
    return [...map];
  }, [products]);

  const save = (id: string | null) => async (f: FormState) => {
    const parsed = fromForm(f);
    if ('error' in parsed) {
      toast.error(parsed.error);
      return;
    }
    setSaving(true);
    try {
      if (id) await update(id, parsed.data);
      else await create({ ...parsed.data, position: products.length + 1 });
      toast.success(id ? 'Produto atualizado.' : 'Produto cadastrado.');
      setEditing(null);
    } catch (err) {
      toast.error('Falha ao salvar', { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const applyMany = async (changes: Array<{ id: string; patch: Partial<ProductInput> }>, message: string) => {
    try {
      await updateMany(changes);
      toast.success(message);
    } catch (err) {
      toast.error('Falha ao aplicar', { description: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleRemove = async (p: Product) => {
    if (!confirm(`Excluir o produto "${p.name}"? Ele será desvinculado das oportunidades.`)) return;
    try {
      await remove(p.id);
      toast.success('Produto excluído.');
    } catch (err) {
      toast.error('Falha ao excluir', { description: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <header className="space-y-1">
            <h2 className="text-xl font-bold text-display">Produtos</h2>
            <p className="text-sm text-[var(--color-text-secondary)]">
              Preço, promoção e link de pagamento que a IA usa para vender. O que mudar aqui vale na próxima mensagem dela.
            </p>
          </header>
          {editing !== 'new' && <Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />Novo produto</Button>}
        </div>
        {editing === 'new' && (
          <div className="mt-6">
            <ProductForm key="new" initial={EMPTY} saving={saving} submitLabel="Cadastrar" onSubmit={save(null)} onCancel={() => setEditing(null)} />
          </div>
        )}
      </Card>

      {products.some((p) => p.price_full != null) && <BulkPromotion products={products} onApply={applyMany} />}

      <Card>
        {error && <LoadErrorBanner message={error} onRetry={() => void reload()} />}
        {loading ? (
          <div className="py-8 text-center text-label opacity-60">Carregando...</div>
        ) : products.length === 0 ? (
          <div className="py-8 text-center text-sm text-[var(--color-text-secondary)]">
            <Package className="mx-auto mb-2 h-6 w-6 opacity-50" />
            Nenhum produto cadastrado ainda.
          </div>
        ) : (
          <div className="space-y-7">
            {groups.map(([category, items]) => (
              <section key={category} className="space-y-2">
                <h3 className="text-label">{category} · {items.length}</h3>
                {items.map((p) => {
                  const state = promoState(p);
                  return editing === p.id ? (
                    <div key={p.id} className="rounded-lg border border-[var(--color-border-card)] bg-white/[0.03] p-4">
                      <ProductForm initial={toForm(p)} saving={saving} submitLabel="Salvar" onSubmit={save(p.id)} onCancel={() => setEditing(null)} />
                    </div>
                  ) : (
                    <div key={p.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[var(--color-border-soft)] bg-white/[0.02] p-3 ${p.is_active ? '' : 'opacity-60'}`}>
                      <div className="min-w-48 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{p.name}</span>
                          {state !== 'none' && <span className={`rounded-full px-2 py-0.5 text-[11px] ${PROMO_BADGE[state][1]}`}>{PROMO_BADGE[state][0]}</span>}
                          {!p.is_active && <span className="rounded-full bg-white/5 px-2 py-0.5 text-[11px]">Fora de venda</span>}
                          {p.is_active && p.price_full != null && !p.checkout_url && <span className="rounded-full bg-[var(--color-error)]/15 px-2 py-0.5 text-[11px] text-[var(--color-error)]">Sem link</span>}
                        </div>
                        {p.audience && <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">{p.audience}</p>}
                      </div>
                      <div className="text-right text-sm">
                        {state === 'active' && p.price_full != null && <span className="mr-2 text-xs text-[var(--color-text-secondary)] line-through">{brl(p.price_full)}</span>}
                        <strong>{brl(state === 'active' ? p.price_promo : p.price_full)}</strong>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button size="icon" variant="ghost" onClick={() => setEditing(p.id)} aria-label={`Editar ${p.name}`}><Pencil className="h-4 w-4" /></Button>
                        <Button size="icon" variant="ghost" onClick={() => void handleRemove(p)} aria-label={`Excluir ${p.name}`}><Trash2 className="h-4 w-4 text-[var(--color-error)]" /></Button>
                      </div>
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
