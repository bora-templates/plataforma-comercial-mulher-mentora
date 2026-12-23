// ============================================================================
// pre-checkout  (público; o site chama quando a pessoa deixa nome e WhatsApp)
// ----------------------------------------------------------------------------
// Grava um aviso PRE_CHECKOUT em hotmart_events e aplica no funil. Quem decide
// se e quando a pessoa é chamada é o ai-follow-ups, com as regras de sempre.
//
// Proteções: só o site do catálogo, só produto do catálogo, um aviso por pessoa e
// produto por dia e um teto por hora, porque cada aviso pode virar mensagem paga.
// Organização: ?org=slug na URL. Sem o parâmetro vale a organização padrão.
// Deploy com --no-verify-jwt.
// ============================================================================
import { jsonResponse, preflight } from '../_shared/cors.ts';
import { getAdminClient } from '../_shared/supabase-admin.ts';
import { type CheckoutProduct, originAllowed, parsePreCheckout, productByCheckout } from '../_shared/pre-checkout.ts';

const MAX_PER_HOUR = 120;

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, { status: 405 });
  const admin = getAdminClient();
  try {
    const raw = await req.text();
    if (raw.length > 2000) return jsonResponse({ ok: false, error: 'Pedido grande demais' }, { status: 413 });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return jsonResponse({ ok: false, error: 'JSON inválido' }, { status: 400 }); }

    const slug = new URL(req.url).searchParams.get('org')?.trim();
    const { data: org } = slug
      ? await admin.from('organizations').select('id').eq('slug', slug).eq('status', 'active').maybeSingle()
      : await admin.rpc('default_org_id');
    const orgId = typeof org === 'string' ? org : (org as { id: string } | null)?.id ?? null;
    if (!orgId) return jsonResponse({ ok: false, error: 'Organização não encontrada' }, { status: 400 });

    const { data: rows, error: productError } = await admin.from('products')
      .select('id, name, checkout_url, checkout_url_alt, page_url, hotmart_ids').eq('org_id', orgId);
    if (productError) throw new Error(`produtos: ${productError.message}`);
    const products = (rows ?? []) as CheckoutProduct[];
    if (!originAllowed(req.headers.get('origin'), products)) return jsonResponse({ ok: false, error: 'Origem não autorizada' }, { status: 403 });

    const lead = parsePreCheckout(body);
    if (!lead) return jsonResponse({ ok: false, error: 'Dados inválidos' }, { status: 400 });
    const product = productByCheckout(lead.code, products);
    // Produto fora do catálogo: a IA não teria o que dizer. Não vira aviso.
    if (!product) return jsonResponse({ ok: true, });

    const { count, error: countError } = await admin.from('hotmart_events').select('id', { count: 'exact', head: true })
      .eq('org_id', orgId).eq('event', 'PRE_CHECKOUT').gte('created_at', new Date(Date.now() - 3600_000).toISOString());
    if (countError) throw new Error(`teto: ${countError.message}`);
    if ((count ?? 0) >= MAX_PER_HOUR) {
      console.warn(JSON.stringify({ event: 'pre_checkout_limit', count }));
      return jsonResponse({ ok: false, error: 'Muitos pedidos' }, { status: 429 });
    }

    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const eduzz = lead.code.startsWith('eduzz:');
    const eventId = `${eduzz ? 'eduzz:' : ''}pre-${lead.phone.slice(1)}-${lead.code.replace('eduzz:', '')}-${day}`;
    const { data: saved, error } = await admin.from('hotmart_events').upsert({
      org_id: orgId, event_id: eventId, event: 'PRE_CHECKOUT', occurred_at: new Date().toISOString(),
      buyer_name: lead.name, buyer_phone: lead.phone, product_id: product.id, product_name: product.name,
      hotmart_product_id: product.hotmart_ids?.find((id) => id.startsWith('eduzz:') === eduzz) ?? null, offer_code: lead.offer, site_code: lead.siteCode,
    }, { onConflict: 'org_id,event_id', ignoreDuplicates: true }).select('id');
    if (error) throw new Error(`gravar: ${error.message}`);
    const id = (saved as { id: string }[] | null)?.[0]?.id;
    if (!id) { // voltou no mesmo dia: vale o código do link que ela abriu agora
      if (lead.siteCode) {
        const { error: codeError } = await admin.from('hotmart_events').update({ site_code: lead.siteCode }).eq('org_id', orgId).eq('event_id', eventId);
        if (codeError) throw new Error(`código: ${codeError.message}`);
      }
      return jsonResponse({ ok: true });
    }
    const { data: result, error: applyError } = await admin.rpc('hotmart_apply', { p_event: id });
    if (applyError) throw new Error(`aplicar: ${applyError.message}`);
    console.log(JSON.stringify({ event: 'pre_checkout', result }));
    return jsonResponse({ ok: true });
  } catch (err) {
    console.error(JSON.stringify({ event: 'pre_checkout_error', error: String(err).slice(0, 300) }));
    return jsonResponse({ ok: false, error: 'Falha ao registrar' }, { status: 500 });
  }
});
