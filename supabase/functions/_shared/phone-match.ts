// ============================================================================
// Nono dígito. O WhatsApp entrega parte dos celulares do Brasil sem o 9, e o
// formulário e a planilha trazem com o 9. Sem tratar, a mesma pessoa vira dois
// contatos. Estas são as formas em que um número pode já estar gravado.
// ============================================================================
export function brazilPhoneVariants(phone: string): string[] {
  const digits = phone.replace(/\D/g, '');
  const m = /^55([1-9][1-9])(\d{8,9})$/.exec(digits);
  if (!m) return [phone];
  const [, ddd, local] = m;
  if (local.length === 9 && local[0] === '9') return [...new Set([phone, `+55${ddd}${local.slice(1)}`])];
  // Fixo começa com 2 a 5 e não ganha o 9.
  if (local.length === 8 && /[6-9]/.test(local[0])) return [...new Set([phone, `+55${ddd}9${local}`])];
  return [phone];
}
