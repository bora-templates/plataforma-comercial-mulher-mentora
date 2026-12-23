import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { buildContactsCsv, downloadCsv } from '@/app/routes/contacts/ContactsPage';
import { ContactFormDialog } from '@/components/contacts/ContactFormDialog';
import { ImportContactsDialog } from '@/components/contacts/ImportContactsDialog';
import { TagManagerDialog } from '@/components/contacts/TagManagerDialog';
import { useAppUser } from '@/app/providers/AppUserProvider';
import { useContacts, type ContactSort } from '@/hooks/useContacts';
import { CONTACT_SOURCE_LABEL } from '@/types/crm';
import { useConversasNovas } from './conversas-dados';
import { useVendasPorContato } from './vendas-por-contato';
import { Antigo } from './PaginaAntiga';
import { Abas, brl, erroDe, Etiqueta, Falha, Menu, quando, Tag, telefone, Topo } from './ui';

type Aba = 'todos' | 'leads' | 'clientes';
const POR_PAGINA = 50;

export default function Pessoas({ aba: inicial = 'todos' }: { aba?: Aba }) {
  const [aba, setAba] = useState<Aba>(inicial);
  const [busca, setBusca] = useState('');
  const [termo, setTermo] = useState('');
  const [tag, setTag] = useState('');
  const [canal, setCanal] = useState('');
  const [ordem, setOrdem] = useState<ContactSort>('recent');
  const [pagina, setPagina] = useState(1);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [janela, setJanela] = useState<null | 'nova' | 'importa' | 'etiquetas'>(null);
  const navigate = useNavigate();
  const { role } = useAppUser();
  const { tags, itens } = useConversasNovas();
  useEffect(() => { const t = setTimeout(() => setTermo(busca.trim()), 250); return () => clearTimeout(t); }, [busca]);
  useEffect(() => { setPagina(1); }, [termo, tag, canal, ordem, aba]);
  useEffect(() => { setSel(new Set()); }, [termo, tag, canal, aba]);

  const { contacts, total, loading, error, reload, remove, assignTags, exportContacts } = useContacts({
    search: termo, tagId: tag || null, source: canal || null, sort: ordem, page: pagina, pageSize: POR_PAGINA,
    leadType: aba === 'leads' ? 'Lead' : aba === 'clientes' ? 'Cliente' : null,
  });

  const vendas = useVendasPorContato(contacts.map((c) => c.id));
  const ultimo = new Map<string, string>();
  for (const i of itens) {
    const t = i.c.last_message_at;
    if (t && t > (ultimo.get(i.c.contact_id) ?? '')) ultimo.set(i.c.contact_id, t);
  }

  const exportar = async () => {
    try {
      const linhas = (await exportContacts()).filter((r) => !sel.size || sel.has(r.id));
      if (!linhas.length) return void toast.info('Ninguém para exportar com esse filtro.');
      downloadCsv(buildContactsCsv(linhas), `pessoas-${new Date().toLocaleDateString('en-CA')}.csv`);
      toast.success(`Planilha com ${linhas.length} ${linhas.length > 1 ? 'pessoas' : 'pessoa'} baixada.`);
    } catch (e) {
      toast.error('Não deu para exportar', { description: erroDe(e) });
    }
  };
  const etiquetar = async (id: string, nome: string) => {
    try {
      await assignTags([...sel], [id]);
      toast.success(`Etiqueta ${nome} colocada em ${sel.size} ${sel.size > 1 ? 'pessoas' : 'pessoa'}.`);
      setSel(new Set());
      await reload();
    } catch (e) {
      toast.error('Não deu para colocar a etiqueta', { description: erroDe(e) });
    }
  };
  const apagar = async () => {
    if (!window.confirm(`Apagar ${sel.size} ${sel.size > 1 ? 'pessoas' : 'pessoa'}? As conversas e vendas delas também saem, e não dá para desfazer.`)) return;
    try {
      await remove([...sel]);
      setSel(new Set());
      toast.success('Apagado.');
    } catch (e) {
      toast.error('Não deu para apagar', { description: erroDe(e) });
    }
  };

  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const todas = contacts.length > 0 && contacts.every((c) => sel.has(c.id));
  const abas: [Aba, string][] = [['todos', 'Todas'], ['leads', 'Leads'], ['clientes', 'Clientes']];

  return (
    <div className="pg">
      <Topo titulo="Pessoas" texto="Leads e clientes em uma lista só">
        <button className="btn" onClick={() => setJanela('etiquetas')}>Etiquetas</button>
        <button className="btn" onClick={() => setJanela('importa')}>Importar planilha</button>
        <button className="btn" onClick={() => void exportar()}>Exportar</button>
        <button className="btn p" onClick={() => setJanela('nova')}><Plus />Nova pessoa</button>
      </Topo>
      <Abas abas={abas} atual={aba} onTroca={setAba} />
      <>
          <div className="tools">
            <input className="in s" type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome, telefone ou e-mail" aria-label="Buscar pessoas" />
            <select className="in" aria-label="Etiqueta" value={tag} onChange={(e) => setTag(e.target.value)}>
              <option value="">Todas as etiquetas</option>{tags.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <select className="in" aria-label="Veio por" value={canal} onChange={(e) => setCanal(e.target.value)}>
              <option value="">Qualquer canal</option>{['whatsapp', 'hotmart', 'eduzz', 'site', 'import', 'manual', 'instagram'].map((s) => <option key={s} value={s}>{CONTACT_SOURCE_LABEL[s]}</option>)}
            </select>
            <select className="in" aria-label="Ordem" value={ordem} onChange={(e) => setOrdem(e.target.value as ContactSort)}>
              <option value="recent">Mais recentes</option><option value="oldest">Mais antigas</option><option value="first_seen">Primeiro contato</option><option value="name">Nome</option>
            </select>
          </div>
          {sel.size ? (
            <div className="tools">
              <b>{sel.size} {sel.size > 1 ? 'selecionadas' : 'selecionada'}</b>
              <Menu rotulo="Colocar etiqueta" className="btn" esquerda botao="Etiqueta">
                {tags.tags.map((t) => <button key={t.id} onClick={() => void etiquetar(t.id, t.name)}><i className="dot" style={{ background: t.color }} />{t.name}</button>)}
                {!tags.tags.length ? <button onClick={() => setJanela('etiquetas')}>Criar a primeira etiqueta</button> : null}
              </Menu>
              <button className="btn" onClick={() => void exportar()}>Exportar</button>
              {role === 'admin' ? <button className="btn r" onClick={() => void apagar()}>Apagar</button> : null}
              <button className="btn q" onClick={() => setSel(new Set())}>Cancelar</button>
            </div>
          ) : null}
          {error ? <Falha texto={error} onTenta={() => void reload()} /> : null}
          <div className="tb">
            <table>
              <thead><tr>
                <th className="ck"><input type="checkbox" aria-label="Selecionar todas desta página" checked={todas} onChange={() => setSel(todas ? new Set() : new Set(contacts.map((c) => c.id)))} /></th>
                <th>Nome</th><th>Situação</th><th className="hid">Contato</th><th className="hid">Produto</th><th className="num">Já pagou</th><th className="hid">Última conversa</th>
              </tr></thead>
              <tbody>
                {contacts.map((c) => (
                  <tr key={c.id} className="go" onClick={(e) => { if (!(e.target as HTMLElement).closest('button,input')) navigate(`/contacts/${c.id}`); }}>
                    <td className="ck"><input type="checkbox" aria-label={`Selecionar ${c.name ?? telefone(c.phone)}`} checked={sel.has(c.id)} onChange={() => setSel((s) => { const n = new Set(s); if (!n.delete(c.id)) n.add(c.id); return n; })} /></td>
                    <td><button className="abre" onClick={() => navigate(`/contacts/${c.id}`)}><b>{c.name || telefone(c.phone) || 'Sem nome'}</b></button>
                      {c.tags.length ? <div className="row-t">{c.tags.slice(0, 3).map((t) => <Etiqueta key={t.id} nome={t.name} cor={t.color} />)}</div> : null}</td>
                    <td>{c.kind === 'cliente' ? <Tag c="ok">Cliente</Tag> : <Tag c="cinza">Lead</Tag>}</td>
                    <td className="hid">{telefone(c.phone) || (c.instagram_id ? 'Instagram' : c.whatsapp_user_id ? 'Número oculto' : '')}{c.email ? <div className="hint">{c.email}</div> : null}</td>
                    <td className="hid">{vendas.get(c.id)?.produto}</td>
                    <td className="num">{vendas.get(c.id)?.pago ? brl(vendas.get(c.id)!.pago) : ''}</td>
                    <td className="hid">{ultimo.has(c.id) ? quando(ultimo.get(c.id)!) : <span className="hint">sem conversa</span>}</td>
                  </tr>
                ))}
                {!contacts.length ? <tr><td colSpan={7}><div className="emp">{loading ? 'Carregando' : termo || tag || canal ? 'Ninguém com esse filtro.' : aba === 'clientes' ? 'Nenhuma compra confirmada ainda.' : 'Ninguém por aqui ainda.'}</div></td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="pt"><p className="hint">{total.toLocaleString('pt-BR')} {total === 1 ? 'pessoa' : 'pessoas'}</p>
            {paginas > 1 ? <div className="ac">
              <button className="btn" disabled={pagina === 1} onClick={() => setPagina(pagina - 1)}>Anterior</button>
              <span>{pagina} de {paginas}</span>
              <button className="btn" disabled={pagina >= paginas} onClick={() => setPagina(pagina + 1)}>Próxima</button>
            </div> : null}
          </div>
      </>
      <Antigo>
        <ContactFormDialog open={janela === 'nova'} contact={null} onClose={() => setJanela(null)} onSaved={() => { setJanela(null); void reload(); }} />
        <ImportContactsDialog open={janela === 'importa'} onClose={() => setJanela(null)} onDone={reload} />
        <TagManagerDialog open={janela === 'etiquetas'} onClose={() => { setJanela(null); void tags.reload(); void reload(); }} />
      </Antigo>
    </div>
  );
}
