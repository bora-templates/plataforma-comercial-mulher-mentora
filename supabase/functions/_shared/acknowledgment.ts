// ============================================================================
// Confirmação curta que dispensa resposta (regra PURA, sem banco nem rede).
// ----------------------------------------------------------------------------
// A IA respondia a todo "ok" e "combinado", e depois de fechar um assunto isso
// vira repetição ("o link continua aqui na conversa" três vezes seguidas). Quando
// a última fala nossa não perguntou nada e a pessoa só confirma, a conversa já
// terminou ali e a IA fica em silêncio. Um "ok" que responde a uma pergunta
// continua sendo respondido.
// ============================================================================

const ACK_WORDS = new Set([
  'ok', 'okay', 'okey', 'oks', 'blz', 'beleza', 'combinado', 'certo', 'ta', 'tá', 'bom', 'tranquilo', 'tranquila',
  'obrigado', 'obrigada', 'obg', 'brigado', 'brigada', 'valeu', 'vlw', 'show', 'perfeito', 'perfeita', 'entendi',
  'entendido', 'fechado', 'joia', 'jóia', 'top', 'massa', 'demais', 'muito', 'mt', 'então', 'entao', 'aguardo',
  'de', 'nada', 'e', 'pela', 'pelo', 'ajuda', 'atenção', 'atencao', 'tudo', 'bem', 'certinho', 'sim', 'ah',
  'kk', 'kkk', 'kkkk', 'rs', 'rsrs', 'haha', 'hehe', 'amém', 'amem', 'deus', 'abençoe', 'abencoe', 'boa', 'noite',
  'tarde', 'dia', 'até', 'ate', 'mais', 'logo', 'tchau', 'falou', 'flw', 'beijo', 'bjs',
]);
// Palavras que sozinhas não confirmam nada ("sim" responde, "amanhã" marca hora).
const NEEDS_ACK = /\b(?:ok\w*|blz|beleza|combinado|certo|t[aá]\s*bom|t[aá]|tranquil[oa]|obrigad[oa]|obg|brigad[oa]|valeu|vlw|show|perfeit[oa]|entendi\w*|fechado|j[oó]ia|top|massa|aguardo|certinho|tchau|falou|flw)\b/iu;
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Modifier}\s!.]+$/u;

function words(text: string): string[] {
  return text.toLowerCase().replace(/[!.,;…]+/g, ' ').replace(/(.)\1{2,}/g, '$1$1').split(/\s+/).filter(Boolean)
    .map((w) => w.replace(/^(ok)k+$/, '$1').replace(/^(k)k+$/, 'kkk'));
}

// O texto é só uma confirmação ou agradecimento, sem pedido nem informação nova.
export function isBareAcknowledgment(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 60 || t.includes('?')) return false;
  if (EMOJI_ONLY.test(t)) return true;
  const ws = words(t.replace(/[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Modifier}]/gu, ' '));
  if (!ws.length || ws.length > 7) return false;
  if (!ws.every((w) => ACK_WORDS.has(w))) return false;
  return NEEDS_ACK.test(ws.join(' '));
}

// Silêncio só quando a última fala nossa não deixou pergunta no ar.
export function acknowledgmentNeedsNoReply(inboundText: string, lastOutboundText: string | null | undefined): boolean {
  if (!lastOutboundText) return false;
  if (!isBareAcknowledgment(inboundText)) return false;
  const lastOut = lastOutboundText.replace(/https?:\/\/\S+/g, '');
  return !lastOut.includes('?');
}
