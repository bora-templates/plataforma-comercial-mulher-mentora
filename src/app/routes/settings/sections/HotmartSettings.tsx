import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Copy, KeyRound, Loader2, RefreshCw } from 'lucide-react';
import { useAuth } from '@/app/providers/AuthProvider';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadErrorBanner } from '@/components/LoadErrorBanner';
import { useProducts } from '@/hooks/useProducts';
import { brl } from '@/lib/product-sales';
import { getSupabase, getSupabaseCredentials } from '@/lib/supabase';

// Ajustes → Hotmart e Ajustes → Eduzz. A loja avisa a função do servidor a cada compra
// e a cada desistência. Aqui ficam o endereço para cadastrar lá, a chave que prova que
// o aviso é dela e os últimos avisos recebidos. As duas gravam em hotmart_events; o
// aviso da Eduzz tem "eduzz:" na frente do event_id.

interface Loja {
  nome: string; funcao: string; credencial: string; daEduzz: boolean;
  chave: string; chaveSalva: string; comoCadastrar: ReactNode; sobreAChave: ReactNode; chavePrimeiro: boolean;
}
const HOTMART: Loja = {
  nome: 'Hotmart', funcao: 'hotmart-webhook', credencial: 'hotmart_hottok', daEduzz: false, chave: 'Hottok da conta', chaveSalva: 'Hottok salvo', chavePrimeiro: false,
  comoCadastrar: 'Na Hotmart, abra Ferramentas › Webhook, crie uma configuração na versão 2.0.0 para todos os produtos e marque os eventos de compra e o de abandono de carrinho.',
  sobreAChave: 'Fica na mesma tela de Webhook da Hotmart. Ele prova que o aviso veio da Hotmart, e sem ele nada entra.',
};
const EDUZZ: Loja = {
  nome: 'Eduzz', funcao: 'eduzz-webhook', credencial: 'eduzz_secret', daEduzz: true, chave: 'Chave de acesso', chaveSalva: 'Chave salva', chavePrimeiro: true,
  sobreAChave: 'Em console.eduzz.com, abra Configurações › Chaves de Acesso, clique em + Nova Secret, copie o valor e cole aqui. Ela prova que o aviso veio da Eduzz, e sem ela nada entra.',
  comoCadastrar: 'Ainda em Configurações, clique em + Nova configuração, escolha a mesma chave de acesso e cole este endereço. Marque os eventos de fatura (myeduzz.invoice) e o de abandono de carrinho (sun.cart_abandonment), ligue o backup e, no fim, ative a configuração.',
};
export const HotmartSettings = () => <LojaSettings loja={HOTMART} />;
export const EduzzSettings = () => <LojaSettings loja={EDUZZ} />;

interface EventRow {
  id: string; event: string; result: string | null; occurred_at: string; buyer_name: string | null;
  buyer_email: string | null; hotmart_product_id: string | null; product_name: string | null;
  amount: number | null; product_id: string | null; products: { name: string } | null;
}

const EVENTS: Record<string, string> = {
  PURCHASE_APPROVED: 'Compra aprovada', PURCHASE_COMPLETE: 'Compra completa', PURCHASE_REFUNDED: 'Reembolso',
  PURCHASE_CHARGEBACK: 'Compra contestada no cartão', PURCHASE_PROTEST: 'Pedido de reembolso',
  PURCHASE_CANCELED: 'Pagamento recusado ou cancelado', PURCHASE_BILLET_PRINTED: 'Boleto ou Pix gerado',
  PURCHASE_EXPIRED: 'Boleto ou Pix vencido', PURCHASE_DELAYED: 'Pagamento atrasado',
  PRE_CHECKOUT: 'Deixou o WhatsApp no site', PURCHASE_OPENED: 'Pagamento em análise', DISPUTE_IN_REVIEW: 'Contestação em análise',
  PURCHASE_OUT_OF_SHOPPING_CART: 'Desistiu no pagamento',
};
const RESULTS: Record<string, string> = {
  venda: 'Card em Fechou', ja_registrada: 'Venda já registrada', ja_comprou: 'Já tinha comprado', pendente: 'Card na etapa do link',
  reembolso: 'Card em Não fechou', reembolso_sem_venda: 'Reembolso de venda antiga', registrado: 'Só registrado',
  teste: 'Teste da loja', sem_contato: 'Veio sem telefone e sem e-mail', sem_funil: 'Nenhum funil comercial',
};
const fmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function LojaSettings({ loja }: { loja: Loja }) {
  const { session } = useAuth();
  const { products } = useProducts();
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [slug, setSlug] = useState<string | null>(null);
  const [rows, setRows] = useState<EventRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const avisos = getSupabase()
      .from('hotmart_events')
      .select('id, event, result, occurred_at, buyer_name, buyer_email, hotmart_product_id, product_name, amount, product_id, products:product_id(name)');
    const { data, error: err } = await (loja.daEduzz ? avisos.like('event_id', 'eduzz:%') : avisos.not('event_id', 'like', 'eduzz:%'))
      .order('created_at', { ascending: false })
      .limit(30);
    if (err) setError(err.message);
    else setRows((data ?? []) as unknown as EventRow[]);
  }, [loja]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const org = (session?.user.app_metadata as { org_id?: string } | undefined)?.org_id;
    if (!session || !org) return;
    void getSupabase().from('organizations').select('slug').eq('id', org).maybeSingle()
      .then(({ data }) => setSlug((data as { slug: string } | null)?.slug ?? null));
    fetch(`/api/credentials?keys=${loja.credencial}`, { headers: { Authorization: `Bearer ${session.access_token}` } })
      .then((r) => r.json())
      .then((b: Record<string, { exists?: boolean }>) => setHasToken(Boolean(b?.[loja.credencial]?.exists)))
      .catch(() => setHasToken(null));
  }, [session, loja]);

  const base = getSupabaseCredentials()?.url;
  const url = base ? `${base}/functions/v1/${loja.funcao}${slug ? `?org=${slug}` : ''}` : '';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Endereço copiado.');
    } catch {
      toast.error('Não consegui copiar. Selecione o endereço e copie.');
    }
  };

  const save = async () => {
    if (!session || !token.trim()) return;
    setSaving(true);
    try {
      const res = await fetch('/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ credentials: { [loja.credencial]: token.trim() } }),
      });
      const body = (await res.json()) as { success?: boolean; message?: string };
      if (!res.ok || !body.success) throw new Error(body.message ?? 'Falha ao salvar.');
      setToken('');
      setHasToken(true);
      toast.success(`${loja.chaveSalva}. Em até um minuto passa a valer.`);
    } catch (err) {
      toast.error('Não consegui salvar', { description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const link = async (hotmartId: string, productId: string) => {
    setLinking(hotmartId);
    const { error: err } = await getSupabase().rpc('hotmart_link_product', { p_hotmart_id: hotmartId, p_product: productId });
    setLinking(null);
    if (err) {
      toast.error('Não consegui ligar o produto', { description: err.message });
      return;
    }
    toast.success('Produto ligado. As próximas vendas dele entram sozinhas.');
    await load();
  };

  const campoUrl = (
    <div className="space-y-2">
      <Label htmlFor="hm_url">{loja.chavePrimeiro ? 2 : 1}. Endereço para cadastrar na {loja.nome}</Label>
      <div className="flex gap-2">
        <Input id="hm_url" value={url} readOnly onFocus={(e) => e.target.select()} />
        <Button type="button" variant="outline" onClick={() => void copy()} disabled={!url}>
          <Copy className="h-4 w-4" /> Copiar
        </Button>
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">
        {loja.comoCadastrar}
      </p>
    </div>
  );
  const campoChave = (
    <div className="space-y-2">
      <Label htmlFor="hm_token">{loja.chavePrimeiro ? 1 : 2}. {loja.chave} {hasToken ? (loja.daEduzz ? '(salva)' : '(salvo)') : ''}</Label>
      <div className="flex gap-2">
        <Input id="hm_token" type="password" autoComplete="off" value={token} disabled={saving}
          onChange={(e) => setToken(e.target.value)} placeholder={!hasToken ? 'Cole aqui' : loja.daEduzz ? 'Cole outra para trocar' : 'Cole outro para trocar'} />
        <Button type="button" onClick={() => void save()} disabled={saving || !token.trim()}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Salvar
        </Button>
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">
        {loja.sobreAChave}
      </p>
    </div>
  );

  return (
    <div className="space-y-6">
      <Card className="space-y-6">
        <div>
          <h2 className="text-lg font-semibold">{loja.nome}</h2>
          <p className="text-sm text-[var(--color-text-secondary)]">
            A compra confirmada leva o card para Fechou e registra a venda. Quem abre o pagamento e desiste entra na
            última etapa antes de fechar, com o produto que escolheu.
          </p>
        </div>
        {loja.chavePrimeiro ? <>{campoChave}{campoUrl}</> : <>{campoUrl}{campoChave}</>}
      </Card>

      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-base font-semibold">Últimos avisos recebidos</h3>
          <Button type="button" size="sm" variant="ghost" onClick={() => void load()}>
            <RefreshCw className="h-4 w-4" /> Atualizar
          </Button>
        </div>
        {error && <LoadErrorBanner message={error} onRetry={() => void load()} />}
        {!error && rows === null && <p className="py-6 text-center text-sm opacity-60">Carregando...</p>}
        {rows?.length === 0 && (
          <p className="py-6 text-center text-sm text-[var(--color-text-secondary)]">Nenhum aviso recebido ainda.</p>
        )}
        <div className="space-y-2">
          {rows?.map((r) => {
            const unknown = !r.product_id && Boolean(r.hotmart_product_id) && r.result !== 'teste';
            return (
              <div key={r.id} className="grid grid-cols-1 gap-x-4 gap-y-1 rounded-lg border border-[var(--color-border-soft)] bg-white/[0.02] p-3 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem] md:items-center">
                <div className="min-w-0">
                  <div className="font-semibold">{EVENTS[r.event] ?? r.event}</div>
                  <div className="truncate text-xs text-[var(--color-text-secondary)]">
                    {fmt.format(new Date(r.occurred_at))} · {r.buyer_name ?? r.buyer_email ?? 'sem nome'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="truncate">{r.products?.name ?? r.product_name ?? 'Produto sem nome'}</div>
                  {unknown ? (
                    <select aria-label={`Ligar ${r.product_name ?? 'produto'} a um produto do catálogo`} value="" disabled={linking !== null}
                      onChange={(e) => void link(r.hotmart_product_id!, e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-[var(--color-border-card)] bg-white/[0.03] px-2 text-xs text-[var(--color-text-primary)]">
                      <option value="">Não reconheci. Qual produto é este?</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  ) : (
                    <div className="text-xs text-[var(--color-text-secondary)]">{r.result ? RESULTS[r.result] ?? r.result : 'Falhou ao aplicar'}</div>
                  )}
                </div>
                <strong className="md:text-right">{r.amount != null ? brl(r.amount) : ''}</strong>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
