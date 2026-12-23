// ============================================================================
// hotmart-webhook  (público; a Hotmart chama a cada compra e a cada desistência)
// ----------------------------------------------------------------------------
// Confere o hottok do cabeçalho, grava o aviso em hotmart_events e aplica no
// funil (hotmart_apply). Aviso repetido não repete a venda. Se a aplicação
// falha, responde 500 para a Hotmart tentar de novo, e o aviso já está gravado.
//
// Organização: ?org=slug na URL. Sem o parâmetro vale a organização padrão.
// Deploy com --no-verify-jwt.
// ============================================================================
import { jsonResponse } from '../_shared/cors.ts';
import { getCredential } from '../_shared/credentials.ts';
import { getAdminClient } from '../_shared/supabase-admin.ts';
import { type LinkableProduct, matchProduct, parseHotmartEvent, sameSecret } from '../_shared/hotmart.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, { status: 405 });
  const admin = getAdminClient();
  try {
    const slug = new URL(req.url).searchParams.get('org')?.trim();
    let orgId: string | null = null;
    if (slug) {
      const { data } = await admin.from('organizations').select('id').eq('slug', slug).eq('status', 'active').maybeSingle();
      orgId = (data as { id: string } | null)?.id ?? null;
    } else {
      const { data } = await admin.rpc('default_org_id');
      orgId = typeof data === 'string' ? data : null;
    }
    const expected = orgId ? await getCredential(orgId, 'hotmart_hottok') : null;
    const received = req.headers.get('x-hotmart-hottok')?.trim() ?? '';
    if (!orgId || !expected || !sameSecret(received, expected)) {
      console.warn(JSON.stringify({ event: 'hotmart_rejected', org: Boolean(orgId), configured: Boolean(expected), sent: Boolean(received) }));
      return jsonResponse({ ok: false, error: 'Não autorizado' }, { status: 401 });
    }

    let body: unknown;
    try { body = await req.json(); } catch { return jsonResponse({ ok: false, error: 'JSON inválido' }, { status: 400 }); }
    const parsed = parseHotmartEvent(body);
    if (!parsed) return jsonResponse({ ok: false, error: 'Aviso sem id ou event' }, { status: 400 });

    const { data: productRows, error: productError } = await admin
      .from('products').select('id, name, checkout_url, checkout_url_alt, hotmart_ids').eq('org_id', orgId);
    if (productError) throw new Error(`produtos: ${productError.message}`);
    const productId = matchProduct(parsed, (productRows ?? []) as LinkableProduct[]);

    const { error: insertError } = await admin.from('hotmart_events')
      .upsert({ org_id: orgId, ...parsed, product_id: productId }, { onConflict: 'org_id,event_id', ignoreDuplicates: true });
    if (insertError) throw new Error(`gravar: ${insertError.message}`);
    const { data: row, error: readError } = await admin.from('hotmart_events')
      .select('id').eq('org_id', orgId).eq('event_id', parsed.event_id).single();
    if (readError) throw new Error(`ler: ${readError.message}`);
    const { data: result, error: applyError } = await admin.rpc('hotmart_apply', { p_event: (row as { id: string }).id });
    if (applyError) throw new Error(`aplicar: ${applyError.message}`);

    console.log(JSON.stringify({ event: 'hotmart_applied', type: parsed.event, result, product: Boolean(productId), phone: Boolean(parsed.buyer_phone) }));
    return jsonResponse({ ok: true, result });
  } catch (err) {
    console.error(JSON.stringify({ event: 'hotmart_error', error: String(err).slice(0, 300) }));
    return jsonResponse({ ok: false, error: 'Falha ao registrar' }, { status: 500 });
  }
});
