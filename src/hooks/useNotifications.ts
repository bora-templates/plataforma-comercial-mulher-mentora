import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { useAppUser } from '@/app/providers/AppUserProvider';

export type NotificationType = 'new_message' | 'handoff' | 'mention' | 'venda' | 'alerta';

export interface NotificationRow {
  id: string;
  user_id: string;
  type: NotificationType;
  conversation_id: string | null;
  message_id: string | null;
  title: string;
  body: string | null;
  is_read: boolean;
  created_at: string;
}

interface UseNotificationsResult {
  notifications: NotificationRow[];
  unreadCount: number;
  loading: boolean;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  reload: () => Promise<void>;
}

// Shared AudioContext lazily created on first use. Browsers block autoplay
// unless audio starts from a user gesture — the context is fine to create
// up front but we only call resume() after a click in the dropdown.
let audioCtx: AudioContext | null = null;
function ding() {
  try {
    if (!audioCtx) {
      const Ctor = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
      if (!Ctor) return;
      audioCtx = new Ctor();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, audioCtx.currentTime);
    osc.frequency.linearRampToValueAtTime(440, audioCtx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.001, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, audioCtx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.25);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.3);
  } catch {
    // Some browsers reject AudioContext creation until a user gesture; the
    // tradeoff of a silent first notification is fine.
  }
}

export function useNotifications(): UseNotificationsResult {
  const { userId } = useAppUser();
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  // Keep a ref to the current unread count so realtime handler can decide
  // whether to play sound without a render tick delay.
  const lastSoundAt = useRef<number>(0);

  // A lista traz as 50 mais recentes; o número do sininho conta todas as não lidas.
  const reload = useCallback(async () => {
    if (!userId) return;
    const avisos = () => getSupabase().schema('whatsapp_hub').from('notifications');
    const [lista, total] = await Promise.all([
      avisos().select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(50),
      avisos().select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('is_read', false),
    ]);
    if (lista.data) setNotifications(lista.data as NotificationRow[]);
    if (!total.error) setUnreadCount(total.count ?? 0);
    setLoading(false);
  }, [userId]);

  // Várias linhas mudam juntas (marcar tudo, conversa respondida): uma leitura só.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reloadSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void reload(), 300);
  }, [reload]);
  useEffect(() => {
    window.addEventListener('avisos-mudaram', reloadSoon);
    return () => {
      window.removeEventListener('avisos-mudaram', reloadSoon);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [reloadSoon]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Realtime: subscribe to INSERT/UPDATE on rows belonging to the caller.
  useEffect(() => {
    if (!userId) return;
    const supabase = getSupabase();
    const suffix = Math.random().toString(36).slice(2, 10);
    const channel = supabase
      .channel(`notifications:${userId}:${suffix}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'whatsapp_hub',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as NotificationRow;
          setNotifications((prev) => (prev.some((n) => n.id === row.id) ? prev : [row, ...prev].slice(0, 50)));
          reloadSoon();
          // Debounce the ding so burst inserts don't stack sounds.
          const now = Date.now();
          if (now - lastSoundAt.current > 800) {
            lastSoundAt.current = now;
            ding();
          }
        },
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'whatsapp_hub',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as NotificationRow;
          setNotifications((prev) => prev.map((n) => (n.id === row.id ? row : n)));
          reloadSoon();
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId, reloadSoon]);

  const markRead = useCallback(async (id: string) => {
    const supabase = getSupabase();
    const { error } = await supabase
      .schema('whatsapp_hub')
      .from('notifications')
      .update({ is_read: true })
      .eq('id', id);
    if (!error) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
      );
      reloadSoon();
    }
  }, [reloadSoon]);

  const markAllRead = useCallback(async () => {
    if (!userId) return;
    const supabase = getSupabase();
    const { error } = await supabase
      .schema('whatsapp_hub')
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', userId)
      .eq('is_read', false);
    if (!error) {
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnreadCount(0);
    }
  }, [userId]);

  // Aviso na aba do navegador: prefixa o título com (N) enquanto houver não
  // lidas e a aba estiver sem foco; restaura ao focar.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    const apply = () => {
      document.title =
        unreadCount > 0 && !document.hasFocus() ? `(${unreadCount}) ${base}` : base;
    };
    apply();
    window.addEventListener('focus', apply);
    window.addEventListener('blur', apply);
    return () => {
      window.removeEventListener('focus', apply);
      window.removeEventListener('blur', apply);
      document.title = base;
    };
  }, [unreadCount]);

  return { notifications, unreadCount, loading, markRead, markAllRead, reload };
}
