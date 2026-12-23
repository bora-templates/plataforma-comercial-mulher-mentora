import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { useConversations } from '@/hooks/useConversations';
import { operatorLabel, useOperators, type Operator } from '@/hooks/useOperators';
import { useTags } from '@/hooks/useTags';
import { allowlistPhoneKey } from '@/lib/ai-test-mode';
import { getSupabase } from '@/lib/supabase';
import { telefone } from './ui';
import type { Conversation, ConversationWithContact } from '@/types/inbox';
import { equipeDeve, filaDe, iaParada, quemAtende, foraDoPrazo, type Fila, type IA, type Quem } from './filas';
import { acknowledgmentNeedsNoReply, isBareAcknowledgment } from '../../supabase/functions/_shared/acknowledgment';

// Nas telas, o nome do agente se confundia com a pessoa da equipe de mesmo nome.
export const IA_NOME = 'IA';

export const FILAS: Record<Fila | 'todas', string> = {
  todas: 'Todas',
  vez: 'Precisa de resposta',
  atendente: `${IA_NOME} cuidando`,
  colegas: 'Equipe cuidando',
  fechada: 'Fechadas',
};

export interface FilaSalva { id: string; nome: string; tagId: string }

export interface Item {
  c: ConversationWithContact;
  nome: string;
  contato: string;
  quem: Quem;
  fila: Fila;
  motivo: string;
  desde: string | null;
  prazoAcabou: boolean;
  bloqueada: boolean;
}

interface Ctx {
  itens: Item[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  ia: IA | null;
  operators: Operator[];
  tags: ReturnType<typeof useTags>;
  nomeDe: (userId: string | null) => string;
  conta: (f: string) => number;
  naFila: (i: Item, f: string) => boolean;
  salvas: FilaSalva[];
  salvar: (f: Omit<FilaSalva, 'id'>) => string;
  apagar: (id: string) => void;
  mudar: (ids: string[], patch: Partial<Conversation>, aviso: string) => Promise<void>;
  passar: (ids: string[], para: string) => Promise<void>;
  fechar: (ids: string[], fechada: boolean) => Promise<void>;
  arquivar: (ids: string[], arquivada: boolean) => Promise<void>;
  markRead: (id: string) => Promise<void>;
  relogio: number;
}

const Contexto = createContext<Ctx | null>(null);
export const useConversasNovas = () => {
  const c = useContext(Contexto);
  if (!c) throw new Error('Fora do ConversasProvider');
  return c;
};

export function ConversasProvider({ children }: { children: ReactNode }) {
  const { userId, role, orgId } = useAppUser();
  const { conversations, loading, error, reload, refresh, markRead } = useConversations();
  const { operators } = useOperators();
  const tags = useTags();
  const [ia, setIa] = useState<IA | null>(null);
  const [relogio, setRelogio] = useState(() => Date.now());

  // O tempo de espera anda sozinho na tela, mesmo sem mensagem nova.
  useEffect(() => {
    const t = setInterval(() => setRelogio(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { setRelogio(Date.now()); }, [conversations]);

  const lerIa = useCallback(async () => {
    const { data } = await getSupabase()
      .from('ai_agent_config')
      .select('is_active, active_whatsapp, active_instagram, test_mode, test_allowlist')
      .limit(1)
      .maybeSingle();
    if (data) setIa(data as IA);
  }, []);
  useEffect(() => {
    void lerIa();
    window.addEventListener('focus', lerIa);
    window.addEventListener('ia-mudou', lerIa);
    return () => {
      window.removeEventListener('focus', lerIa);
      window.removeEventListener('ia-mudou', lerIa);
    };
  }, [lerIa]);

  const nomeDe = useCallback(
    (uid: string | null) => {
      if (!uid) return 'Ninguém ainda';
      if (uid === userId) return 'Você';
      return operatorLabel(operators.find((o) => o.user_id === uid)) || 'Alguém da equipe';
    },
    [operators, userId],
  );

  const liberados = useMemo(() => new Set((ia?.test_allowlist ?? []).map(allowlistPhoneKey).filter(Boolean)), [ia]);

  // Conversas em que a pessoa só confirmou ("ok", "obrigado") e a IA ficou em silêncio de propósito:
  // é a mesma regra do envio, e por isso elas não contam como falta de resposta.
  const [encerradas, setEncerradas] = useState<Set<string>>(() => new Set());
  const aConferir = JSON.stringify(
    conversations
      .filter((c) => c.waitingSince && isBareAcknowledgment(c.lastMessagePreview ?? ''))
      .map((c) => [c.id, c.lastMessagePreview]),
  );
  useEffect(() => {
    let vale = true;
    void Promise.all((JSON.parse(aConferir) as [string, string][]).map(async ([id, texto]) => {
      const { data } = await getSupabase().from('messages').select('content')
        .eq('conversation_id', id).eq('direction', 'outbound').eq('is_private_note', false)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      return acknowledgmentNeedsNoReply(texto, (data as { content: string | null } | null)?.content) ? id : null;
    })).then((ids) => { if (vale) setEncerradas(new Set(ids.filter((x): x is string => Boolean(x)))); });
    return () => { vale = false; };
  }, [aConferir]);

  const itens = useMemo<Item[]>(
    () =>
      conversations.map((c) => {
        const insta = c.channel === 'instagram';
        const noTeste = !insta && liberados.has(allowlistPhoneKey(c.contact?.phone));
        const quem = quemAtende(c, userId, ia, noTeste);
        const fila = filaDe(quem === 'ia' && encerradas.has(c.id) ? { ...c, waitingSince: null } : c, quem, relogio);
        const deve = quem !== 'ia' && equipeDeve(c);
        const prazoAcabou = foraDoPrazo(c, relogio);
        const contato = c.contact?.phone ? telefone(c.contact.phone) : c.contact && !insta ? 'Número oculto' : '';
        let motivo = '';
        if (fila === 'fechada') motivo = 'Fechada';
        else if (fila === 'colegas') motivo = `${c.assigned_to ? `Com ${quem === 'eu' ? 'você' : nomeDe(c.assigned_to)}` : 'Sem responsável'}${deve ? '' : ', esperando a pessoa'}`;
        else if (fila === 'vez') {
          motivo = iaParada(c, quem, relogio) ? `A ${IA_NOME} não respondeu`
            : quem === 'eu' ? 'Você está atendendo'
            : c.ai_paused ? `A ${IA_NOME} passou para a equipe`
            : ia?.test_mode && !noTeste ? `Em teste, a ${IA_NOME} não responde aqui`
            : `A ${IA_NOME} está desligada aqui`;
        } else if (prazoAcabou) motivo = 'Passou de 24 horas';
        return {
          c, quem, fila, motivo, prazoAcabou,
          nome: c.contact?.name?.trim() || contato || (insta ? 'Pessoa do Instagram' : 'Sem nome'),
          contato,
          desde: fila === 'vez' || (fila === 'colegas' && deve) ? c.waitingSince ?? c.last_message_at : null,
          bloqueada: role !== 'admin' && Boolean(c.assigned_to) && c.assigned_to !== userId,
        };
      }),
    [conversations, userId, role, ia, liberados, nomeDe, relogio, encerradas],
  );

  // Filas que a pessoa cria a partir de uma etiqueta. Ficam neste navegador.
  const chave = `novo_filas_${orgId ?? ''}`;
  const [salvas, setSalvas] = useState<FilaSalva[]>([]);
  useEffect(() => {
    try { setSalvas(JSON.parse(localStorage.getItem(chave) ?? '[]') as FilaSalva[]); } catch { setSalvas([]); }
  }, [chave]);
  const gravar = (l: FilaSalva[]) => { setSalvas(l); localStorage.setItem(chave, JSON.stringify(l)); };

  const naFila = useCallback(
    (i: Item, f: string) => {
      if (i.c.archived) return false;
      if (f === 'todas') return true;
      const s = salvas.find((x) => x.id === f);
      return s ? i.fila !== 'fechada' && i.c.tagIds.includes(s.tagId) : i.fila === f;
    },
    [salvas],
  );
  const conta = useCallback((f: string) => itens.filter((i) => naFila(i, f)).length, [itens, naFila]);

  // Toda ação guarda como estava antes e oferece desfazer.
  const mudar = useCallback<Ctx['mudar']>(
    async (ids, patch, aviso) => {
      const tabela = () => getSupabase().from('conversations');
      const antes = conversations
        .filter((c) => ids.includes(c.id))
        .map((c) => ({ id: c.id, v: Object.fromEntries(Object.keys(patch).map((k) => [k, c[k as keyof Conversation]])) }));
      const { data, error: e } = await tabela().update(patch).in('id', ids).select('id');
      if (e || !data?.length) {
        toast.error('Não deu para salvar', { description: e?.message ?? 'Você não tem permissão para mudar esta conversa.' });
        return;
      }
      await refresh();
      toast.success(aviso, {
        action: {
          label: 'Desfazer',
          onClick: () => {
            void Promise.all(antes.map((a) => tabela().update(a.v).eq('id', a.id))).then((r) => {
              if (r.some((x) => x.error)) toast.error('Não deu para desfazer');
              void refresh();
            });
          },
        },
      });
    },
    [conversations, refresh],
  );

  const um = (ids: string[]) => (ids.length === 1 ? itens.find((i) => i.c.id === ids[0])?.nome ?? 'esta conversa' : `${ids.length} conversas`);
  const situacao = (ids: string[], uma: string) => (ids.length === 1 ? `Conversa ${uma}` : `${ids.length} conversas ${uma}s`);

  const value: Ctx = {
    itens, loading, error, reload, ia, operators, tags, nomeDe, conta, naFila, salvas, mudar, markRead, relogio,
    salvar: (f) => {
      const id = `s${Date.now()}`;
      gravar([...salvas, { ...f, id }]);
      return id;
    },
    apagar: (id) => gravar(salvas.filter((s) => s.id !== id)),
    passar: (ids, para) =>
      para === 'ia'
        ? mudar(ids, { ai_paused: false, status: 'ai_active', handoff_at: null, assigned_to: null, assigned_at: null, closed_at: null }, `A ${IA_NOME} voltou a atender ${um(ids)}.`)
        : mudar(
            ids,
            { ai_paused: true, status: 'human_active', assigned_to: para, assigned_at: new Date().toISOString(), closed_at: null },
            para === userId ? `Você assumiu ${um(ids)}. A ${IA_NOME} fica em silêncio.` : `${nomeDe(para)} ficou com ${um(ids)}.`,
          ),
    fechar: (ids, fechada) =>
      fechada
        ? mudar(ids, { status: 'closed', closed_at: new Date().toISOString() }, `${situacao(ids, 'fechada')}. Volta se a pessoa escrever.`)
        : mudar(ids, { status: 'human_active', ai_paused: true, assigned_to: userId, assigned_at: new Date().toISOString(), closed_at: null }, `Você reabriu ${um(ids)}.`),
    arquivar: (ids, arquivada) => mudar(ids, { archived: arquivada }, arquivada ? `${situacao(ids, 'arquivada')}.` : 'De volta à lista.'),
  };
  return <Contexto.Provider value={value}>{children}</Contexto.Provider>;
}
