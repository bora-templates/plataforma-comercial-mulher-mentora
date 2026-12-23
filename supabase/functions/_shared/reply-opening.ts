// ============================================================================
// Abertura das respostas da IA (regras PURAS, sem banco nem rede).
// ----------------------------------------------------------------------------
// Modelo de linguagem tende a abrir toda resposta reagindo à fala da pessoa
// ("Show, começar do zero é super comum!", "Valeu por me contar, Hugo!").
// Ninguém conversa assim no WhatsApp. A instrução pede para começar pelo
// conteúdo, e aqui sai o que escapar. Na dúvida, o texto fica como veio.
// ============================================================================

const OPENING_WORD =
  '(?:show(?: de bola)?|legal|boa(?= escolha| pergunta|\\s*[,!])|massa|bacana|maravilha|perfeito|[óo]timo|[óo]tima|excelente|beleza|entendi|entendo|'
  + 'certo|top|que (?:legal|bom|massa|bacana|demais|[óo]timo)|muito (?:bom|legal|bem)|valeu|obrigad[oa]|imagina|'
  + 'com certeza|claro|anotado|sensacional|incr[íi]vel|adorei|fechado|bora|prazer)';
const REACTION_START = new RegExp(`^${OPENING_WORD}(?![\\p{L}])`, 'iu');
// Começo que também pode ser resposta de verdade ("Claro que dá pra começar do zero!").
const MAY_ANSWER = /^(?:claro|certo|com certeza|entendi|entendo|imagina)(?![\p{L}])/iu;
const LONE_WORD = new RegExp(`^${OPENING_WORD}\\s*(?:,\\s*[\\p{Lu}][\\p{L}]+\\s*)?[!.,]\\s*`, 'iu');
// Frase com informação de venda nunca sai inteira.
const HAS_SUBSTANCE = /R\$|https?:|\d|\?|\[[A-Z]/;
const REACTION_MAX = 140;

const capitalize = (s: string): string => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
const EMOJI_START = /^(?:[\p{Extended_Pictographic}\uFE0F\u200D]\s*)+/u;

// `names`: nomes que a pessoa já usou, para tirar o vocativo do começo.
export function cleanReplyOpening(reply: string, names: string[] = []): string {
  const original = reply.trim();
  let text = original;
  for (let round = 0; round < 2; round++) {
    const sentence = text.match(/^[^!?.\n]*[!?.]+/)?.[0] ?? '';
    const rest = text.slice(sentence.length).trim().replace(EMOJI_START, '').trim();
    if (!REACTION_START.test(text)) break;
    if (sentence && rest && sentence.length <= REACTION_MAX && /[!.]$/.test(sentence) && !MAY_ANSWER.test(sentence) && !HAS_SUBSTANCE.test(sentence)) {
      text = rest;
      continue;
    }
    const trimmed = text.replace(LONE_WORD, '').trim();
    if (!trimmed || trimmed === text) break;
    text = trimmed;
  }
  for (const name of names) {
    const n = name.trim();
    if (n.length < 2) continue;
    const vocative = new RegExp(`^${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[,.!]\\s*`, 'iu'); // "Pablo, ..." e também "Pablo. ..."
    const without = text.replace(vocative, '').trim();
    if (without) text = without;
  }
  return text ? capitalize(text) : original;
}

const NOT_A_NAME = new Set(['sim', 'nao', 'não', 'oi', 'ola', 'olá', 'ok', 'bom', 'boa', 'quero', 'tudo', 'obrigado', 'obrigada', 'valeu']);

// Nome do perfil e nome dito na conversa ("hugo", "me chamo Hugo").
export function namesInUse(profileFirstName: string | null | undefined, inbound: string[]): string[] {
  const names = new Set<string>();
  if (profileFirstName?.trim()) names.add(profileFirstName.trim());
  for (const raw of inbound) {
    const t = raw.trim();
    const said = t.match(/(?:me chamo|meu nome [ée]|pode me chamar de|aqui [ée] (?:o|a)|sou (?:o|a))\s+(\p{L}{2,})/iu)?.[1]
      ?? t.match(/^(\p{L}{2,})(?:[\s,.!]|$)/u)?.[1];
    if (said && t.split(/\s+/).length <= 12 && !NOT_A_NAME.has(said.toLowerCase())) names.add(said);
  }
  return [...names];
}
