import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { getSupabase } from '@/lib/supabase';
import { validateTestAllowlist } from '@/lib/ai-test-mode';
import { Campo, erroDe } from './ui';

// Aparece na tela da IA até ser preenchida uma vez. O sinal de que já foi feita é o
// rascunho "retorno_3_dias", que só nasce aqui.
export function ConfiguracaoInicial({ onFeita }: { onFeita: () => void }) {
  const [falta, setFalta] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [f, setF] = useState({ nome: '', empresa: '', exemplo: '', whatsapp: '' });
  const muda = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  useEffect(() => {
    let vale = true;
    void getSupabase().from('templates').select('id').eq('name', 'retorno_3_dias').limit(1)
      .then(({ data, error }) => { if (vale && !error) setFalta(!data?.length); });
    return () => { vale = false; };
  }, []);
  if (!falta) return null;

  const salvar = async (e: FormEvent) => {
    e.preventDefault();
    const numero = validateTestAllowlist(f.whatsapp);
    if (numero.error || numero.items.length !== 1) return void toast.error('Confira o seu WhatsApp', { description: numero.error ?? 'Escreva um número só, com DDD.' });
    setOcupado(true);
    try {
      const { error } = await getSupabase().rpc('configuracao_inicial', { p_nome: f.nome, p_empresa: f.empresa, p_exemplo: f.exemplo, p_whatsapp: numero.items[0] });
      if (error) throw new Error(error.message);
      setFalta(false);
      toast.success('Configuração inicial pronta', { description: 'O modo de teste está ligado: a IA só responde o número que você informou.' });
      onFeita();
    } catch (err) { toast.error('Não consegui salvar, e nada foi alterado', { description: erroDe(err) }); } finally { setOcupado(false); }
  };

  return (
    <form className="box stack" onSubmit={salvar} aria-label="Configuração inicial">
      <div>
        <h2>Comece por aqui</h2>
        <p className="hint">Quatro respostas deixam a IA com nome, criam a etapa "Recebeu o link" no funil e preparam os rascunhos das mensagens da Meta. Ao salvar, o modo de teste liga e ela só conversa com o número que você informar.</p>
      </div>
      <div className="two">
        <Campo rotulo="Nome da sua IA"><input className="in" required maxLength={60} disabled={ocupado} placeholder="Clara" value={f.nome} onChange={muda('nome')} /></Campo>
        <Campo rotulo="Nome da empresa"><input className="in" required maxLength={60} disabled={ocupado} placeholder="Sua empresa" value={f.empresa} onChange={muda('empresa')} /></Campo>
        <Campo rotulo="Um produto ou serviço que você vende"><input className="in" required maxLength={80} disabled={ocupado} placeholder="Consultoria mensal" value={f.exemplo} onChange={muda('exemplo')} /></Campo>
        <Campo rotulo="O seu WhatsApp pessoal, com DDD"><input className="in" type="tel" required maxLength={22} disabled={ocupado} placeholder="(11) 90000-0000" value={f.whatsapp} onChange={muda('whatsapp')} /></Campo>
      </div>
      <div className="row-t"><button type="submit" className="btn p" disabled={ocupado}>{ocupado ? 'Salvando' : 'Salvar e ligar o modo de teste'}</button></div>
    </form>
  );
}
