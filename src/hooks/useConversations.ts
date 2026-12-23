import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { useAppUser } from '@/app/providers/AppUserProvider';
import type { Conversation, ConversationStatus, ConversationWithContact, SenderType } from '@/types/inbox';

interface UseConversationsResult {
  conversations: ConversationWithContact[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  // Recarrega sem mostrar o carregando.
  refresh: () => Promise<void>;
  setStatus: (id: string, status: ConversationStatus) => Promise<void>;
  setAiPaused: (id: string, paused: boolean) => Promise<void>;
  setAssigned: (id: string, userId: string | null) => Promise<void>;
  setActiveDeal: (id: string, dealId: string | null) => Promise<void>;
  setPinnedNote: (id: string, note: string | null) => Promise<void>;
  setArchived: (id: string, archived: boolean) => Promise<void>;
  markRead: (id: string) => Promise<void>;
}

interface ContactRow {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  profile_pic_url: string | null;
  custom_fields: Record<string, unknown>;
}

// PostgREST recebe filtros `.in()` na query string: com centenas de UUIDs a
// URL estoura o limite do gateway do Supabase e a request morre com um 400
// "Bad Request" genérico. Fatiamos as listas de ids e mesclamos os resultados.
const IN_CHUNK_SIZE = 100;
const PAGE_SIZE = 1000;

async function fetchInChunks<T>(
  ids: string[],
  fetchPage: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK_SIZE) chunks.push(ids.slice(i, i + IN_CHUNK_SIZE));
  const pages = await Promise.all(chunks.map((chunk) => fetchPage(chunk)));
  const out: T[] = [];
  for (const page of pages) {
    if (page.error) return { data: out, error: page.error };
    out.push(...(page.data ?? []));
  }
  return { data: out, error: null };
}

interface Preview {
  conversation_id: string;
  preview: string | null;
  content_type: string | null;
  direction: 'inbound' | 'outbound' | null;
  sender_type: SenderType | null;
  last_inbound_at: string | null;
  waiting_since: string | null;
}

const previewText = (p: Preview | undefined): string | null =>
  !p || !p.content_type ? null : p.preview ?? (p.content_type === 'text' ? '' : `[${p.content_type}]`);

// Última mensagem e última fala da pessoa, calculadas no banco. Antes a tela
// baixava TODAS as mensagens para montar a prévia e, passando de 1.000, as
// conversas mais paradas ficavam sem prévia e apareciam fora das 24 horas.
// Sem a função no banco (migration pendente), cai na leitura das mensagens.
async function loadPreviews(ids: string[]): Promise<Map<string, Preview>> {
  const supabase = getSupabase();
  const out = new Map<string, Preview>();
  const CHUNK = 500;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase.rpc('conversation_previews', { p_ids: ids.slice(i, i + CHUNK) });
    if (error) return loadPreviewsFromMessages(ids);
    for (const p of (data ?? []) as Preview[]) out.set(p.conversation_id, p);
  }
  return out;
}

async function loadPreviewsFromMessages(ids: string[]): Promise<Map<string, Preview>> {
  const out = new Map<string, Preview>();
  const { data } = await fetchInChunks(ids, (chunk) =>
    getSupabase()
      .from('messages')
      .select('conversation_id, content, content_type, created_at, direction, sender_type')
      .in('conversation_id', chunk)
      .eq('is_private_note', false)
      .order('created_at', { ascending: false }),
  );
  for (const m of data as Array<{
    conversation_id: string; content: string | null; content_type: string; direction: 'inbound' | 'outbound'; sender_type: SenderType; created_at: string;
  }>) {
    const p = out.get(m.conversation_id);
    if (!p) {
      const inbound = m.direction === 'inbound' ? m.created_at : null;
      out.set(m.conversation_id, {
        conversation_id: m.conversation_id, preview: m.content, content_type: m.content_type,
        direction: m.direction, sender_type: m.sender_type, last_inbound_at: inbound, waiting_since: inbound,
      });
    } else if (m.direction === 'inbound' && !p.last_inbound_at) {
      p.last_inbound_at = m.created_at;
    }
  }
  return out;
}

export function useConversations(): UseConversationsResult {
  const { userId } = useAppUser();
  const [conversations, setConversations] = useState<ConversationWithContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // `silent` refaz a lista SEM ligar o estado de loading — usado pelos refreshes
  // do realtime para não repintar a lista com "Carregando..." a cada mensagem
  // (era a causa do "pisca"). Só o load inicial / retry manual mostra loading.
  const load = useCallback(async (silent = false) => {
    if (!userId) return;
    if (!silent) setLoading(true);
    setError(null);
    const supabase = getSupabase();

    // Buscamos TODAS as conversas (arquivadas ou não, qualquer status) e a
    // filtragem por canal / atendente / status / atribuído / tags / janela 24h
    // acontece no cliente (Módulo 7) — combinações multi-eixo ficam simples e
    // reativas. Débito: para volumes grandes, empurrar filtros para o servidor.
    // Em páginas, porque o banco entrega no máximo 1.000 linhas por pedido.
    const rows: Conversation[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: convs, error: err } = await supabase
        .from('conversations')
        .select('*')
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('id')
        .range(from, from + PAGE_SIZE - 1);
      if (err) {
        setError(err.message);
        setLoading(false);
        return;
      }
      rows.push(...((convs ?? []) as Conversation[]));
      if ((convs ?? []).length < PAGE_SIZE) break;
    }
    const contactIds = Array.from(new Set(rows.map((c) => c.contact_id)));
    const conversationIds = rows.map((c) => c.id);

    // Batch: contacts + tags do contato + latest messages + clientes (deals).
    // Cada lista de ids vai fatiada (fetchInChunks) para a URL não estourar.
    const [contactsQ, tagsQ, previews, clientesQ] = await Promise.all([
      fetchInChunks<ContactRow>(contactIds, (chunk) =>
        supabase
          .from('contacts')
          .select('id, phone, name, email, profile_pic_url, custom_fields')
          .in('id', chunk),
      ),
      fetchInChunks<{ contact_id: string; tag_id: string }>(contactIds, (chunk) =>
        supabase
          .from('contact_tags')
          .select('contact_id, tag_id')
          .in('contact_id', chunk),
      ),
      loadPreviews(conversationIds),
      fetchInChunks<{ contact_id: string }>(contactIds, (chunk) =>
        supabase
          .from('deals')
          .select('contact_id')
          .eq('lead_type', 'Cliente')
          .in('contact_id', chunk),
      ),
    ]);

    if (contactsQ.error) {
      setError(contactsQ.error.message);
      setLoading(false);
      return;
    }
    const contactsById = new Map<string, ContactRow>();
    for (const c of (contactsQ.data ?? []) as ContactRow[]) contactsById.set(c.id, c);

    // Tags por contato (para o filtro de Tags do inbox).
    const tagsByContact = new Map<string, string[]>();
    for (const t of (tagsQ.data ?? []) as Array<{ contact_id: string; tag_id: string }>) {
      const arr = tagsByContact.get(t.contact_id) ?? [];
      arr.push(t.tag_id);
      tagsByContact.set(t.contact_id, arr);
    }

    const clienteSet = new Set(
      ((clientesQ.data ?? []) as Array<{ contact_id: string }>).map((d) => d.contact_id),
    );

    const merged: ConversationWithContact[] = rows.map((c) => ({
      ...c,
      contact: contactsById.get(c.contact_id) ?? null,
      lastMessagePreview: previewText(previews.get(c.id)),
      lastDirection: previews.get(c.id)?.direction ?? null,
      lastSender: previews.get(c.id)?.sender_type ?? null,
      lastContentType: previews.get(c.id)?.content_type ?? null,
      waitingSince: previews.get(c.id)?.waiting_since ?? null,
      tagIds: tagsByContact.get(c.contact_id) ?? [],
      lastInboundAt: previews.get(c.id)?.last_inbound_at ?? null,
      isCliente: clienteSet.has(c.contact_id),
    }));

    setConversations(merged);
    setLoading(false);
  }, [userId]);

  // API pública: recarrega mostrando loading (load inicial / retry manual).
  const reload = useCallback(() => load(false), [load]);
  const refresh = useCallback(() => load(true), [load]);

  // Refresh do realtime: silencioso e com debounce, para coalescer rajadas de
  // eventos (várias mensagens chegando juntas) num único refetch sem flicker.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleSilentReload = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      void load(true);
    }, 300);
  }, [load]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    return () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  // Realtime subscription — any INSERT/UPDATE/DELETE on conversations OR a
  // new row in messages (which bumps last_message_at) triggers a refresh.
  // Randomized channel names to survive StrictMode double-mount.
  useEffect(() => {
    if (!userId) return;
    const supabase = getSupabase();
    const suffix = Math.random().toString(36).slice(2, 10);
    const channel = supabase
      .channel(`inbox:${suffix}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'whatsapp_hub',
          table: 'conversations',
        },
        () => { scheduleSilentReload(); },
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'whatsapp_hub',
          table: 'messages',
        },
        () => { scheduleSilentReload(); },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId, scheduleSilentReload]);

  const setStatus: UseConversationsResult['setStatus'] = async (id, next) => {
    const supabase = getSupabase();
    const patch: Record<string, unknown> = { status: next };
    if (next === 'closed') patch.closed_at = new Date().toISOString();
    const { error } = await supabase.schema('whatsapp_hub').from('conversations').update(patch).eq('id', id);
    if (error) throw new Error(translateDbError(error.message));
  };

  const setAiPaused: UseConversationsResult['setAiPaused'] = async (id, paused) => {
    const supabase = getSupabase();
    const { error } = await supabase
      .from('conversations')
      .update({ ai_paused: paused, status: paused ? 'human_active' : 'ai_active' })
      .eq('id', id);
    if (error) throw new Error(translateDbError(error.message));
  };

  const setAssigned: UseConversationsResult['setAssigned'] = async (id, assignee) => {
    const supabase = getSupabase();
    const { error } = await supabase
      .schema('whatsapp_hub')
      .from('conversations')
      .update({ assigned_to: assignee, assigned_at: assignee ? new Date().toISOString() : null })
      .eq('id', id);
    if (error) throw new Error(translateDbError(error.message));
  };

  // Negócio ativo da conversa — independente de assigned_to (responsável).
  const setActiveDeal: UseConversationsResult['setActiveDeal'] = async (id, dealId) => {
    const supabase = getSupabase();
    const { error } = await supabase
      .schema('whatsapp_hub')
      .from('conversations')
      .update({ active_deal_id: dealId })
      .eq('id', id);
    if (error) throw new Error(translateDbError(error.message));
  };

  const setPinnedNote: UseConversationsResult['setPinnedNote'] = async (id, note) => {
    const supabase = getSupabase();
    const { error } = await supabase
      .schema('whatsapp_hub')
      .from('conversations')
      .update({ pinned_note: note && note.trim() ? note.trim() : null })
      .eq('id', id);
    if (error) throw new Error(translateDbError(error.message));
  };

  const setArchived: UseConversationsResult['setArchived'] = async (id, archived) => {
    const supabase = getSupabase();
    const { error } = await supabase
      .schema('whatsapp_hub')
      .from('conversations')
      .update({ archived })
      .eq('id', id);
    if (error) throw new Error(translateDbError(error.message));
  };

  const markRead: UseConversationsResult['markRead'] = async (id) => {
    const supabase = getSupabase();
    const { error } = await supabase.schema('whatsapp_hub').from('conversations').update({ unread_count: 0 }).eq('id', id);
    if (error) throw new Error(translateDbError(error.message));
  };

  return { conversations, loading, error, reload, refresh, setStatus, setAiPaused, setAssigned, setActiveDeal, setPinnedNote, setArchived, markRead };
}

// Maps the most common Postgres/PostgREST errors to actionable pt-BR messages.
function translateDbError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('duplicate key')) return 'Registro duplicado. Verifique os dados informados.';
  if (lower.includes('row-level security') || lower.includes('permission denied')) return 'Você não tem permissão para esta ação.';
  if (lower.includes('violates foreign key')) return 'Não é possível concluir: há registros vinculados.';
  if (lower.includes('violates check constraint') || lower.includes('invalid input')) return 'Dados inválidos. Revise os campos e tente novamente.';
  return message || 'Não foi possível concluir a operação.';
}
