import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { getSupabase } from '@/lib/supabase';
import { IA_NOME } from './conversas-dados';
import { Campo, Janela } from './ui';

// Nota da equipe para cada resposta da IA (ai_message_reviews). A revisão
// registra o que ajustar; quem muda as instruções continua sendo uma pessoa.
export async function revisar(message_id: string, rating: 'boa' | 'corrigir' | 'ajustada', suggestion: string | null = null) {
  const { error } = await getSupabase()
    .from('ai_message_reviews')
    .upsert({ message_id, rating, suggestion, updated_at: new Date().toISOString() }, { onConflict: 'message_id' });
  if (error) toast.error('Não deu para salvar a revisão', { description: error.message });
  return !error;
}

export type Nota = 'boa' | 'corrigir' | 'ajustada';

export async function marcarBoa(id: string) {
  const ok = await revisar(id, 'boa');
  if (ok) toast.success('Marcada como boa resposta.');
  return ok;
}

// Revisões já feitas nas respostas da IA desta conversa, para a bolha mostrar
// o que já foi avaliado.
export function useRevisoes(ids: string[]) {
  const [notas, setNotas] = useState<Record<string, Nota>>({});
  const chave = ids.join(',');
  useEffect(() => {
    if (!chave) return;
    let vivo = true;
    void getSupabase().from('ai_message_reviews').select('message_id, rating').in('message_id', chave.split(','))
      .then(({ data }) => {
        if (!vivo || !data) return;
        setNotas((n) => ({ ...n, ...Object.fromEntries(data.map((r) => [r.message_id as string, r.rating as Nota])) }));
      });
    return () => { vivo = false; };
  }, [chave]);
  const marca = (id: string, nota: Nota) => setNotas((n) => ({ ...n, [id]: nota }));
  return [notas, marca] as const;
}

// Para imagem e documento, o texto guardado é a descrição que a IA leu. Na revisão basta saber o que chegou.
export const semDescricao = (t: string) => t.replace(/\[(imagem|documento)\][\s\S]*/i, (_, tipo: string) => (tipo.toLowerCase() === 'imagem' ? '(enviou uma imagem)' : '(enviou um documento)'));

export function CorrigirResposta({ id, pergunta, resposta, sugestao, onFecha, onSalvo }: {
  id: string; pergunta: string | null; resposta: string; sugestao?: string | null; onFecha: () => void; onSalvo?: () => void;
}) {
  const [texto, setTexto] = useState(sugestao ?? '');
  const [salvando, setSalvando] = useState(false);
  return (
    <Janela
      titulo="Corrigir resposta" onFecha={onFecha}
      pe={<><button className="btn" onClick={onFecha}>Cancelar</button>
        <button className="btn p" disabled={salvando || !texto.trim()} onClick={async () => {
          setSalvando(true);
          const ok = await revisar(id, 'corrigir', texto.trim());
          setSalvando(false);
          if (!ok) return;
          onFecha();
          onSalvo?.();
          toast.success(`Salva na tela da ${IA_NOME}, na lista A corrigir.`);
        }}>Salvar correção</button></>}
    >
      {pergunta ? <div><p className="hint">A pessoa escreveu</p><div className="box tx">{semDescricao(pergunta)}</div></div> : null}
      <div><p className="hint">A {IA_NOME} respondeu</p><div className="box tx">{resposta}</div></div>
      <Campo rotulo={`Como a ${IA_NOME} deveria ter respondido`} dica="Fica na lista A corrigir, para quem cuida das instruções fazer o ajuste.">
        <textarea className="in" rows={4} value={texto} onChange={(e) => setTexto(e.target.value)} autoFocus />
      </Campo>
    </Janela>
  );
}
