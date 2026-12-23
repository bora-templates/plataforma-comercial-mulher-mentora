// ============================================================================
// Follow-up da IA: regras PURAS de tempo e as travas do texto.
// Sem banco, sem rede, testável em tests/functions/ai-follow-up.test.mjs.
// ============================================================================

// A Meta fecha a conversa livre 24h depois da última mensagem da pessoa. A folga
// cobre a espera do cron e o tempo de escrever.
export const FOLLOW_UP_WINDOW_MS = 23.5 * 3600_000;
export const FOLLOW_UP_MIN_GAP_MS = 2 * 3600_000;
export const FOLLOW_UP_MAX_CHARS = 280;

export interface FollowUpConfig {
  delay_minutes: number[];
  start_hour: number;
  end_hour: number;
}

export type ReturnMode = 'combinado' | 'duvida' | 'equipe' | 'chama';

export interface FollowUpPast {
  step: number;
  decision: string;
  created_at: string;
  return_mode?: ReturnMode | null;
  return_at?: string | null;
}

export type FollowUpTurn =
  | { step: number; mode?: 'combinado' | 'duvida'; wait?: undefined }
  | { step?: undefined; wait: 'fora do horário' | 'ainda não venceu' | 'janela da Meta fechou' | 'encerrado' | 'toques concluídos' | 'muito perto do toque anterior' | 'a pessoa marcou outro momento' };

export function localHour(now: Date, timezone: string): number {
  const h = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(now);
  return Number(h);
}

// A contagem de toques recomeça a cada resposta da pessoa. Este teto segura o
// total por conversa. O retorno que ela mesma marcou não entra.
export const FOLLOW_UP_MAX_PER_DAY = 3;
export const FOLLOW_UP_MAX_PER_WEEK = 6;
export function overFollowUpLimit(sentAt: Date[], now: Date, timezone: string): boolean {
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: timezone });
  const week = sentAt.filter((d) => now.getTime() - d.getTime() < 7 * 86_400_000);
  return week.length >= FOLLOW_UP_MAX_PER_WEEK || week.filter((d) => day(d) === day(now)).length >= FOLLOW_UP_MAX_PER_DAY;
}

// Qual toque sai agora, se algum. `past` são os toques desta mesma parada.
export function followUpTurn(input: {
  now: Date;
  timezone: string;
  config: FollowUpConfig;
  lastInboundAt: Date;
  lastReplyAt: Date; // última resposta da IA que não foi follow-up
  past: FollowUpPast[];
}): FollowUpTurn {
  const { now, config, past } = input;
  if (past.some((p) => p.decision === 'encerrar')) return { wait: 'encerrado' };
  const step = past.reduce((max, p) => Math.max(max, p.step), 0) + 1;
  // Quem pediu tempo sai da cadência normal: recebe no máximo um retorno, na hora
  // combinada ou no dia seguinte.
  const waiting = past.find((p) => p.decision === 'aguardar');
  if (waiting) {
    const mode = waiting.return_mode;
    if ((mode !== 'combinado' && mode !== 'duvida') || !waiting.return_at) return { wait: 'a pessoa marcou outro momento' };
    if (past.some((p) => p.step > waiting.step)) return { wait: 'toques concluídos' };
    if (now.getTime() - input.lastInboundAt.getTime() > FOLLOW_UP_WINDOW_MS) return { wait: 'janela da Meta fechou' };
    if (now.getTime() < new Date(waiting.return_at).getTime()) return { wait: 'a pessoa marcou outro momento' };
    const h = localHour(now, input.timezone);
    return h < config.start_hour || h >= config.end_hour ? { wait: 'fora do horário' } : { step, mode };
  }
  if (step > config.delay_minutes.length) return { wait: 'toques concluídos' };
  if (now.getTime() - input.lastInboundAt.getTime() > FOLLOW_UP_WINDOW_MS) return { wait: 'janela da Meta fechou' };
  if (now.getTime() < input.lastReplyAt.getTime() + config.delay_minutes[step - 1] * 60_000) return { wait: 'ainda não venceu' };
  const lastTouch = Math.max(0, ...past.map((p) => new Date(p.created_at).getTime()));
  if (lastTouch && now.getTime() - lastTouch < FOLLOW_UP_MIN_GAP_MS) return { wait: 'muito perto do toque anterior' };
  const hour = localHour(now, input.timezone);
  if (hour < config.start_hour || hour >= config.end_hour) return { wait: 'fora do horário' };
  return { step };
}

const plain = (text: string): string => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const words = (text: string): Set<string> => new Set(plain(text).toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

export function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

// Conferido no texto sem acento, porque \b não enxerga letra acentuada.
const FORBIDDEN: [RegExp, string][] = [
  [/R\$|\d+\s*reais|\b\d+x\b/i, 'não escreva preço nem parcela'],
  [/https?:|www\.|\.com\b/i, 'não escreva endereço nem link novo'],
  [/\[[^\]]*\]|\{[^}]*\}/, 'não use marcadores'],
  [/\b(equipe|time|atendente|humano|especialista|professor)\b/i, 'não fale em equipe, time, professor nem atendente'],
  [/\b(promocao|desconto|cupom|ultima chance|corre|acaba|ultimas vagas|so hoje)\b/i, 'não fale em promoção, desconto nem urgência'],
  [/\b(ainda (?:ta|esta) ai|passando (?:pra|para|aqui)|sumiu|voce viu minha mensagem|so (?:pra|para) saber)\b/i, 'não cobre resposta nem diga que está passando para lembrar'],
  [/\b(aqui e a|me chamo|sou a)\b/i, 'não se apresente de novo'],
  [/\b(?:posso|quer que eu|vou|te ajudo a|te ajudar a)\b[^.?!]{0,25}\b(?:montar|monte|monto|fazer|preparar|organizar)\b/i, 'não ofereça montar nem preparar nada; você só cuida da venda'],
  [/\b(?:te lembr|te avis|te cham|te mando|lembrete)/i, 'não prometa lembrar, avisar nem mandar nada depois'],
  [/\b(?:como|te ensin\w*|dicas? (?:de|pra|para))\b[^.?!]{0,20}\b(?:organizar|estudar|rotina|montar)\b/i, 'não ofereça ensinar nem organizar rotina; você só cuida da venda'],
  [/\b(?:aulas?|videos?|acesso|teste|periodo)\s+(?:\w+\s+)?(?:demonstrativ\w+|experimenta\w+|gratis|gratuit\w+|de graca|de teste)\b|\bamostra\b/i, 'não ofereça aula demonstrativa, aula grátis nem teste'],
  [/[—–]/, 'não use travessão'],
  [/\b(aprovacao garantida|garanto)\b/i, 'não prometa resultado'],
];

// O que está errado no texto, em frases que servem de correção para a IA.
export function followUpProblems(text: string, ourMessages: string[], afterWait = false): string[] {
  const t = text.trim();
  if (!t) return ['a mensagem veio vazia'];
  const problems = FORBIDDEN.filter(([re]) => re.test(plain(t))).map(([, why]) => why);
  if (t.length > FOLLOW_UP_MAX_CHARS) problems.push(`use no máximo ${FOLLOW_UP_MAX_CHARS} caracteres`);
  if ((t.match(/\?/g) ?? []).length > 1) problems.push('faça uma pergunta só');
  if (!afterWait && /\blink\b/i.test(t) && !ourMessages.some((m) => /https?:\/\//.test(m))) problems.push('você ainda não mandou link nenhum; não cite link');
  const lastQuestion = (ourMessages[ourMessages.length - 1] ?? '').match(/[^.!?\n]*\?/g)?.pop() ?? '';
  if (!afterWait && / ou /i.test(lastQuestion) && / ou /i.test(t) && similarity(lastQuestion, t) >= 0.2) problems.push('a última pergunta já dava essas duas opções; escolha uma só e pergunte se é essa');
  if (ourMessages.some((m) => similarity(m, t) >= 0.5)) problems.push('a mensagem repete uma que já foi enviada; mude o assunto da frase');
  return problems;
}

// A pessoa marcou um momento para pagar ou responder. Decidido aqui porque o
// modelo às vezes insiste quando fez outra pergunta depois.
const LATER = [
  /\b(?:recebo|pago|compro|vou pagar|vou comprar|consigo|posso)\b[^.!?\n]{0,40}\b(?:dia \d{1,2}|semana que vem|mes que vem|proximo mes|fim do mes|quinto dia|amanha|segunda|sexta|sabado)\b/i,
  /\b(?:dia \d{1,2}|semana que vem|mes que vem|amanha)\b[^.!?\n]{0,30}\b(?:eu )?(?:recebo|pago|compro|te falo|te chamo|respondo|volto)\b/i,
  /\b(?:a|de|hoje a|essa|esta) noite\b[^.!?\n]{0,30}\b(?:pag\w+|compr\w+|faco|fazer|vejo|te falo|te chamo)\b/i,
  /\b(?:pago|pagar|pagarei|compro|comprar|faco|vejo)\b[^.!?\n]{0,30}\b(?:(?:a|de|essa|esta) noite|mais tarde|depois do (?:trabalho|servico))\b/i,
  /\bmais tarde\b[^.!?\n]{0,20}\b(?:pag\w+|compr\w+)\b/i,
  /\b(?:vou pensar|vou ver e te|vou falar com|vou conversar com|depois (?:eu )?(?:te )?(?:falo|chamo|vejo|respondo)|mais tarde (?:eu )?(?:te )?(?:falo|chamo|vejo|respondo)|agora nao (?:posso|consigo|da))\b/i,
  // Espera algo de fora (o cartão, o salário, uma pessoa). Esperar o nosso link ou a nossa resposta é outra coisa.
  /\b(?:esperando|aguardando)\b(?![^.!?\n]{0,30}\b(?:voce|voces|vc|vcs|link|resposta|retorno|edital|concurso|prova)\b)/i,
  // "Vou esperar meu pai chegar", "jajá", "ainda hoje", "vejo com mais calma".
  /\b(?:vou|vamos|vou ficar) esperar\b(?![^.!?\n]{0,30}\b(?:voce|voces|vc|vcs|link|resposta|retorno)\b)/i,
  /\b(?:jaja|daqui a pouco|ainda hoje|mais tarde|com mais calma|vejo com calma|vou ver com calma)\b/i,
];
export function askedToWait(lastInbound: string): boolean {
  return LATER.some((re) => re.test(plain(lastInbound)));
}

export interface LaterAnswer { tipo: 'data' | 'pensar' | 'chama'; data: string | null; hora: string | null; resumo: string }

export function laterPrompt(now: Date, timezone: string): string {
  const today = new Intl.DateTimeFormat('pt-BR', { timeZone: timezone, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(now);
  // Calendário pronto: o modelo erra o dia da semana quando calcula sozinho.
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(now.getTime() + i * 86_400_000);
    return `${d.toLocaleDateString('pt-BR', { timeZone: timezone, weekday: 'long' })} = ${d.toLocaleDateString('en-CA', { timeZone: timezone })}`;
  }).join('; ');
  return `Uma pessoa adiou uma conversa de compra pelo WhatsApp. Leia o que ela escreveu por último e diga quando retomar. Agora é ${today}.
Calendário: ${days}.

"data": ela citou um momento, mesmo aproximado. Converta para uma data futura: "amanhã" é o dia seguinte, "semana que vem" é a primeira segunda-feira do calendário depois de hoje, "mês que vem" é o dia 5 do próximo mês, "dia 5" é o próximo dia 5 que ainda vai chegar, "quinto dia útil" é o dia 7 do próximo mês. "mais tarde" e "à noite" são hoje. Só preencha a hora se ela disse ("à noite" é 20:30, "mais tarde" é 4 horas a partir de agora).
"chama": ela disse que ela mesma chama ou responde depois, sem dizer que vai pensar, ver ou falar com alguém, e sem citar momento.
"pensar": o resto. Vai pensar, vai ver, vai falar com alguém, está ocupada, está esperando alguma coisa chegar (dados do cartão, dinheiro, resposta de alguém).

"resumo": uma frase curta para a equipe, com o produto e o motivo.
Responda só com JSON: {"tipo":"data|pensar|chama","data":"AAAA-MM-DD ou null","hora":"HH:MM ou null","resumo":"..."}`;
}

export function parseLater(raw: string): LaterAnswer {
  const fallback: LaterAnswer = { tipo: 'pensar', data: null, hora: null, resumo: '' };
  try {
    const o = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Partial<LaterAnswer>;
    if (o.tipo !== 'data' && o.tipo !== 'pensar' && o.tipo !== 'chama') return fallback;
    return {
      tipo: o.tipo, resumo: String(o.resumo ?? '').slice(0, 300),
      data: typeof o.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.data) ? o.data : null,
      hora: typeof o.hora === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.hora) ? o.hora : null,
    };
  } catch {
    return fallback;
  }
}

// Data e hora locais viram instante. Serve para fuso sem horário de verão.
function localInstant(date: string, hour: number, minute: number, timezone: string): Date {
  const guess = new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(guess).map((x) => [x.type, x.value]));
  const shown = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  return new Date(guess.getTime() + (guess.getTime() - shown));
}

const LAST_CALL_MS = 25 * 60_000; // folga para o cron de 10 minutos alcançar a janela
const MAX_DAYS_AHEAD = 90;

// Transforma a resposta em um retorno: quem retoma e quando.
export function scheduleReturn(input: {
  answer: LaterAnswer; now: Date; lastInboundAt: Date; lastReplyAt: Date; timezone: string; config: FollowUpConfig;
}): { mode: ReturnMode; at: Date | null } {
  const { answer, now, timezone, config } = input;
  const limit = new Date(input.lastInboundAt.getTime() + FOLLOW_UP_WINDOW_MS - LAST_CALL_MS);
  const openAt = (d: Date) => { const h = localHour(d, timezone); return h >= config.start_hour && h < config.end_hour; };
  if (answer.tipo === 'chama') return { mode: 'chama', at: null };

  if (answer.tipo === 'data' && answer.data) {
    const [h, m] = answer.hora ? answer.hora.split(':').map(Number) : [10, 0];
    const at = localInstant(answer.data, h, m, timezone);
    const days = (at.getTime() - now.getTime()) / 86_400_000;
    const sameDay = (a: Date, b: Date) => a.toLocaleDateString('en-CA', { timeZone: timezone }) === b.toLocaleDateString('en-CA', { timeZone: timezone });
    if (days <= MAX_DAYS_AHEAD && (at > now || sameDay(at, now))) {
      let when = at > now ? at : new Date(now.getTime() + 2 * 3600_000);
      // "Mais tarde" dito no fim do dia passa do horário de envio: fica para meia
      // hora antes de fechar, ainda hoje.
      const lastToday = localInstant(now.toLocaleDateString('en-CA', { timeZone: timezone }), config.end_hour - 1, 30, timezone);
      if (sameDay(at, now) && when > lastToday && lastToday.getTime() > now.getTime() + 3600_000) when = lastToday;
      if (when <= limit && openAt(when)) return { mode: 'combinado', at: when };
      // Marcou para amanhã sem hora, mas a janela fecha antes das 10h.
      if (!answer.hora && sameDay(limit, when) && limit > now && openAt(limit)) return { mode: 'combinado', at: limit };
      if (when > limit) return { mode: 'equipe', at: when };
    }
  }
  // Um retorno só, no fim da janela, dentro do horário.
  const wanted = new Date(Math.min(input.lastReplyAt.getTime() + (config.delay_minutes[config.delay_minutes.length - 1] ?? 1320) * 60_000, limit.getTime()));
  for (let t = wanted.getTime(); t > now.getTime() + FOLLOW_UP_MIN_GAP_MS; t -= 30 * 60_000) {
    if (openAt(new Date(t))) return { mode: 'duvida', at: new Date(t) };
  }
  return { mode: 'chama', at: null };
}

// Variáveis dos modelos da Meta: {{1}} primeiro nome, {{2}} o produto ou serviço
// de interesse. Sem saber qual é, entra "o nosso atendimento".
export function templateValues(contactName: string | null | undefined, productName: string | null | undefined): [string, string] {
  const first = (contactName ?? '').trim().match(/^\p{L}{2,}/u)?.[0];
  const name = first ? first[0].toUpperCase() + first.slice(1).toLowerCase() : 'tudo bem';
  const product = (productName ?? '').trim();
  return [name, product || 'o nosso atendimento'];
}

export interface FollowUpDecision {
  decisao: 'enviar' | 'aguardar' | 'encerrar';
  motivo: string;
  mensagem: string;
}

export function parseFollowUpDecision(raw: string): FollowUpDecision | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const o = JSON.parse(raw.slice(start, end + 1)) as Partial<FollowUpDecision>;
    if (o.decisao !== 'enviar' && o.decisao !== 'aguardar' && o.decisao !== 'encerrar') return null;
    return { decisao: o.decisao, motivo: String(o.motivo ?? '').slice(0, 300), mensagem: String(o.mensagem ?? '').trim() };
  } catch {
    return null;
  }
}

// No retorno de 1 hora a conversa ainda está quente. Depois de um combinado ou de
// muitas horas, chegar direto no assunto parece cobrança. A primeira mensagem do
// dia também cumprimenta. `last` é a última mensagem da conversa, de quem for.
export interface Clock { now: Date; timezone: string; last?: Date }
export function greets(hoursSilent: number, mode?: 'combinado' | 'duvida', clock?: Clock): boolean {
  if (mode || !clock) return Boolean(mode) || hoursSilent >= 12;
  const last = clock.last ?? new Date(clock.now.getTime() - hoursSilent * 3600_000);
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: clock.timezone });
  return day(last) !== day(clock.now) || clock.now.getTime() - last.getTime() >= 12 * 3600_000;
}

export function followUpPrompt(agentName: string, step: number, total: number, hoursSilent: number, mode?: 'combinado' | 'duvida', clock?: Clock): string {
  const last = step === total;
  const focus = mode === 'combinado'
    ? 'A pessoa marcou este momento para voltar a falar ou para pagar, e ele chegou. Cumprimente, lembre o que ela disse (que ia pagar ou voltar a falar neste momento, e sobre qual produto ou serviço) e pergunte se ela quer seguir. Se ela ia pagar e já recebeu o link, diga que ele está logo acima. Se ela ia pagar e nenhum endereço de pagamento aparece nas suas mensagens, ela não tem como ter pago: não pergunte se conseguiu, pergunte se quer receber o link agora.'
    : mode === 'duvida'
      ? 'A pessoa disse que ia pensar, ver ou falar com alguém, ou que estava esperando alguma coisa, e já passou um bom tempo. Cumprimente e lembre em poucas palavras o que ela ficou de ver. Se ela ia falar com alguém, pergunte se conseguiu conversar. Se ela estava esperando alguma coisa, como os dados do cartão, pergunte se já chegou. Se ia pensar, pergunte se ficou alguma dúvida sobre um ponto concreto que apareceu na conversa. Sem pressa e sem insistir na compra.'
      : step === 1
    ? 'É o primeiro retorno. Facilite a resposta: se a última pergunta ficou no ar, não repita as mesmas opções. Escolha a mais provável para esta pessoa e pergunte, bem curto, se é essa. Se a pessoa já recebeu preço ou link, pergunte o que faltou para ela decidir ou se o pagamento deu algum problema, conforme o ponto em que parou.'
    : last
      ? 'É o último retorno. Deixe a porta aberta com leveza, sem cobrar e sem dizer que é a última mensagem. Não pergunte de novo o que ela prefere, o que trava ou qual é a dificuldade. Pergunte de forma aberta e leve se ela ainda tem interesse no que procurava, ou se o pagamento ficou pendente por algum motivo, quando já recebeu o link. Não use "sim ou não" nem obrigue a escolher entre opções.'
      : 'Ela já recebeu um retorno e não respondeu. Mude de assunto em relação a ele: use uma informação útil que já apareceu na conversa e que resolve a dificuldade dela, e termine com uma pergunta leve, sem obrigar a escolher entre opções.';
  const stamp = (d: Date) => new Intl.DateTimeFormat('pt-BR', { timeZone: clock!.timezone, weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d);
  const times = clock
    ? ` Agora é ${stamp(clock.now)}, e a última mensagem dela foi em ${stamp(new Date(clock.now.getTime() - hoursSilent * 3600_000))}. Use isso para não errar "hoje", "ontem" e "amanhã".`
    : '';
  return `Você é ${agentName}, que cuida das vendas da empresa pelo WhatsApp. A conversa abaixo parou: a pessoa não responde há cerca de ${hoursSilent} hora(s).${times} Decida se vale mandar uma mensagem agora e, se valer, escreva.

# DECISÃO
${mode ? 'A espera que ela pediu já passou, então "aguardar" não vale aqui: escolha "enviar" ou "encerrar".\n' : ''}"encerrar": a pessoa recusou a oferta, pediu para parar, já comprou, escreveu por engano, só queria suporte de quem já é cliente, não pode comprar o que pediu e não falou de outra coisa, ou a conversa terminou com despedida e nada ficou em aberto.
"aguardar": a pessoa escreveu que vai pensar, falar com alguém, pagar ou voltar em outro momento, ou que está ocupada, e esse momento ainda não chegou. Vale mesmo que você tenha feito outra pergunta depois. Só vale se ela escreveu isso. O silêncio, o pouco tempo desde a última mensagem e a quantidade de mensagens suas não são motivo para aguardar: o momento de mandar já foi calculado.
"enviar": todo o resto. A conversa parou no meio, com uma pergunta, um preço ou um link sem resposta.

# ESTE RETORNO
${focus}

# COMO ESCREVER
- Uma mensagem curta, de 1 a 3 frases, com uma pergunta só, no português do dia a dia ("pra", "tá").
- Retome o ponto exato em que a conversa parou, com um detalhe que a pessoa contou. A mensagem só pode servir para esta conversa.
${greets(hoursSilent, mode, clock)
    ? `- Já passou um tempo, então não chegue do nada: abra com um cumprimento curto e o nome dela, se souber ("Oi, Ana!"), e na mesma frase ou na seguinte diga por que está chamando, com o que ela contou.
- Não se apresente de novo, não agradeça, não elogie e não pergunte se está tudo bem.`
    : '- Comece pelo assunto. Não cumprimente, não se apresente, não agradeça, não elogie e não abra com o nome dela.'}
- Use só o que já está na conversa. Não traga preço, link, promoção, prazo, data nem característica de produto que não apareceu ali. Se já mandou o link, diga que ele está logo acima.
- Não cite data nem evento que não está na conversa.
- Não cobre resposta, não fale do silêncio dela e não crie urgência.
- Não fale em equipe, atendente ou professor, e não prometa avisar nada depois.
- Você só cuida da venda: não ofereça fazer o serviço, montar plano, resumo ou material, nem ensinar nada.
- Se a pessoa não disse o nome, deixe o nome para lá e pergunte o que ela está procurando.
- Não repita nenhuma mensagem sua, nem com outras palavras.
- Não use travessão, lista, emoji nem palavra em caixa alta.

Responda só com JSON: {"decisao":"enviar|aguardar|encerrar","motivo":"uma frase curta","mensagem":"o texto, ou vazio se não for enviar"}`;
}

// Depoimento em imagem no segundo retorno. Só vai o do produto que está no card: print de outro
// produto mais atrapalha do que convence.
export const TESTIMONIAL_STEP = 2;
export interface Testimonial { label: string; media_url: string; content_type: string; usage_note: string | null }
const COMMON_WORDS = new Set(['completo', 'produto', 'produtos', 'curso', 'cursos', 'plano', 'pacote', 'combo', 'kit', 'online', 'para', 'com', 'dos', 'das']);

export function pickTestimonial(media: Testimonial[], productNames: string[], sentUrls: Set<string>): Testimonial | null {
  if (media.some((m) => sentUrls.has(m.media_url))) return null;
  const words = (t: string) => plain(t).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const wanted = new Set(productNames.flatMap(words).filter((w) => w.length >= 3 && !COMMON_WORDS.has(w)));
  // Acerto no nome do material vale mais: a instrução de um depoimento cita às vezes vários produtos.
  const hits = (t: string) => new Set(words(t).filter((w) => wanted.has(w))).size;
  const scored = media
    .filter((m) => m.content_type === 'image' && /depoimento|cliente|alun[oa]|resultado|antes e depois|aprovad/i.test(`${m.label} ${m.usage_note ?? ''}`))
    .map((m) => ({ m, score: hits(m.label) * 10 + hits(m.usage_note ?? '') }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.m.label.localeCompare(b.m.label));
  return scored[0]?.m ?? null;
}
