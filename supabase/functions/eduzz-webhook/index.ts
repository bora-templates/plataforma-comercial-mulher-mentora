// ============================================================================
// eduzz-webhook  (público; a Eduzz chama a cada fatura e a cada desistência)
// ----------------------------------------------------------------------------
// Confere a assinatura x-signature com a chave de acesso salva em Ajustes, traduz o
// aviso (_shared/eduzz.ts), grava em hotmart_events e aplica no funil com a mesma
// regra da Hotmart (hotmart_apply). Aviso repetido não repete a venda. Se a
// aplicação falha, responde 500, e o aviso já está gravado.
//
// O teste do endereço (ping) é respondido sem conferir a chave, porque a Eduzz testa
// antes de a configuração existir. Ele não grava nada.
//
// Organização: ?org=slug na URL. Sem o parâmetro vale a organização padrão.
// Deploy com --no-verify-jwt.
// ============================================================================
import { jsonResponse } from '../_shared/cors.ts';
import { getCredential } from '../_shared/credentials.ts';
import { getAdminClient } from '../_shared/supabase-admin.ts';
import { type LinkableProduct, matchProduct } from '../_shared/hotmart.ts';
import { eduzzSignatureOk, parseEduzzEvent } from '../_shared/eduzz.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, { status: 405 });
  const admin = getAdminClient();
  try {
    const raw = await req.text();
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return jsonResponse({ ok: false, error: 'JSON inválido' }, { status: 400 }); }
    const parsed = parseEduzzEvent(body);
    if (parsed === 'ping') return jsonResponse({ ok: true });

    const slug = new URL(req.url).searchParams.get('org')?.trim();
    let orgId: string | null = null;
    if (slug) {
      const { data } = await admin.from('organizations').select('id').eq('slug', slug).eq('status', 'active').maybeSingle();
      orgId = (data as { id: string } | null)?.id ?? null;
    } else {
      const { data } = await admin.rpc('default_org_id');
      orgId = typeof data === 'string' ? data : null;
    }
    const secret = orgId ? (await getCredential(orgId, 'eduzz_secret'))?.trim() ?? '' : '';
    const signature = req.headers.get('x-signature');
    if (!orgId || !(await eduzzSignatureOk(signature, raw, secret))) {
      console.warn(JSON.stringify({ event: 'eduzz_rejected', org: Boolean(orgId), configured: Boolean(secret), signed: Boolean(signature) }));
      return jsonResponse({ ok: false, error: 'Não autorizado' }, { status: 401 });
    }
    if (!parsed) return jsonResponse({ ok: false, error: 'Aviso sem id ou event' }, { status: 400 });
    if (parsed === 'ignorado') return jsonResponse({ ok: true, result: 'ignorado' });

    const { data: productRows, error: productError } = await admin
      .from('products').select('id, name, checkout_url, checkout_url_alt, hotmart_ids').eq('org_id', orgId);
    if (productError) throw new Error(`produtos: ${productError.message}`);
    const products = (productRows ?? []) as LinkableProduct[];
    const { extras, ...event } = parsed;
    const productId = matchProduct(event, products);
    const extraItems = extras.flatMap((x) => {
      const id = matchProduct({ ...event, hotmart_product_id: x.eduzz_id, product_name: x.name }, products);
      return id && id !== productId ? [{ product_id: id, value: x.value }] : [];
    });

    // Assinatura: cada mês vem em uma fatura nova. Da segunda em diante é renovação.
    if (event.contract_id && !event.recurrence) {
      const { data: earlier, error: earlierError } = await admin.from('hotmart_events').select('transaction')
        .eq('org_id', orgId).eq('contract_id', event.contract_id).eq('event', 'PURCHASE_APPROVED').neq('transaction', event.transaction ?? '');
      if (earlierError) throw new Error(`contrato: ${earlierError.message}`);
      event.recurrence = new Set(((earlier ?? []) as { transaction: string }[]).map((r) => r.transaction)).size + 1;
    }

    const { error: insertError } = await admin.from('hotmart_events')
      .upsert({ org_id: orgId, ...event, product_id: productId, extra_items: extraItems }, { onConflict: 'org_id,event_id', ignoreDuplicates: true });
    if (insertError) throw new Error(`gravar: ${insertError.message}`);
    const { data: row, error: readError } = await admin.from('hotmart_events')
      .select('id').eq('org_id', orgId).eq('event_id', event.event_id).single();
    if (readError) throw new Error(`ler: ${readError.message}`);
    const { data: result, error: applyError } = await admin.rpc('hotmart_apply', { p_event: (row as { id: string }).id });
    if (applyError) throw new Error(`aplicar: ${applyError.message}`);

    console.log(JSON.stringify({ event: 'eduzz_applied', type: event.event, result, product: Boolean(productId), phone: Boolean(event.buyer_phone) }));
    return jsonResponse({ ok: true, result });
  } catch (err) {
    console.error(JSON.stringify({ event: 'eduzz_error', error: String(err).slice(0, 300) }));
    return jsonResponse({ ok: false, error: 'Falha ao registrar' }, { status: 500 });
  }
});
