// Filtros da lista de Pessoas no formato do .or() do PostgREST. Puro, para teste.

// Cliente é quem tem compra confirmada (contacts.kind, mantido pelo banco).
export const tipoDePessoa = (tipo: string | null | undefined): string | null =>
  tipo === 'Cliente' ? 'kind.eq.cliente' : tipo === 'Lead' ? 'kind.is.null,kind.neq.cliente' : null;

// O telefone é gravado só com números e aparece na tela com espaço e traço, então a
// busca compara os números. Vírgula, parênteses e aspas quebrariam o filtro.
export function buscaDePessoa(busca: string): string | null {
  const texto = busca.replace(/[%,()"\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const numeros = busca.replace(/\D/g, '');
  const partes = texto ? [`name.ilike.%${texto}%`, `email.ilike.%${texto}%`] : [];
  if (numeros.length >= 4) partes.push(`phone.ilike.%${numeros}%`);
  return partes.length ? partes.join(',') : null;
}
