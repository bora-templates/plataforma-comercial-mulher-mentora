// ============================================================================
// Horário da equipe: dias da semana e datas fechadas (feriado, recesso).
// ----------------------------------------------------------------------------
// Módulo puro. app_settings.business_hours guarda { mon: {enabled,start,end}, ...,
// closed: [{ from: 'AAAA-MM-DD', to: 'AAAA-MM-DD', name }] }. A IA recebe as
// variáveis prontas, inclusive o dia em que a equipe volta: ela não faz a conta.
// Testes: tests/functions/schedule.test.mjs
// ============================================================================

export interface ClosedPeriod { from: string; to: string; name: string }

const SCHEDULE_LABELS: Record<string, string> = {
  mon: 'segunda', tue: 'terça', wed: 'quarta', thu: 'quinta', fri: 'sexta', sat: 'sábado', sun: 'domingo',
};
const SCHEDULE_WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const SCHEDULE_WORKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Dia (AAAA-MM-DD) e hora (HH:MM) no fuso da conta. Fuso inválido cai em São Paulo. */
export function localDayTime(tz: string | null | undefined, now: Date): { day: string; hhmm: string } {
  const read = (timeZone: string) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  let p: Record<string, string>;
  try { p = read(tz?.trim() || 'America/Sao_Paulo'); } catch { p = read('America/Sao_Paulo'); }
  return { day: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}` };
}

export function closedPeriods(businessHours: unknown): ClosedPeriod[] {
  const list = (businessHours as { closed?: unknown } | null)?.closed;
  if (!Array.isArray(list)) return [];
  return list
    .map((x) => ({ from: String(x?.from ?? ''), to: String(x?.to || x?.from || ''), name: String(x?.name ?? '').trim() }))
    .filter((x) => ISO_DAY_RE.test(x.from) && ISO_DAY_RE.test(x.to) && x.from <= x.to)
    .sort((a, b) => a.from.localeCompare(b.from));
}

export const closedOn = (businessHours: unknown, day: string): ClosedPeriod | null =>
  closedPeriods(businessHours).find((c) => c.from <= day && day <= c.to) ?? null;

const weekKey = (day: string): string => SCHEDULE_WEEK[new Date(`${day}T12:00:00Z`).getUTCDay()];
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const shortDay = (day: string): string => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

function openSlot(businessHours: unknown, key: string): { start: string; end: string } | null {
  const s = (businessHours as Record<string, { enabled?: boolean; start?: string; end?: string }> | null)?.[key];
  return s?.enabled && s.start && s.end ? { start: s.start, end: s.end } : null;
}

// A próxima abertura, contando de hoje. Null quando não há dia ligado em 60 dias.
function nextOpening(businessHours: unknown, day: string, hhmm: string): { day: string; start: string } | null {
  for (let n = 0; n <= 60; n++) {
    const d = addDays(day, n);
    const slot = closedOn(businessHours, d) ? null : openSlot(businessHours, weekKey(d));
    if (slot && (n > 0 || hhmm < slot.start)) return { day: d, start: slot.start };
  }
  return null;
}

export function buildScheduleVars(
  tz: string,
  businessHours: unknown,
  outMsg: string | null,
  now: Date = new Date(),
): Record<string, string> {
  const { day, hhmm } = localDayTime(tz, now);
  const today = openSlot(businessHours, weekKey(day));
  const closedToday = closedOn(businessHours, day);
  const within = !closedToday && today !== null && today.start <= hhmm && hhmm <= today.end;

  const wdOn = SCHEDULE_WORKDAYS.filter((k) => openSlot(businessHours, k));
  const weOn = ['sat', 'sun'].filter((k) => openSlot(businessHours, k));
  const wk = wdOn.length ? openSlot(businessHours, wdOn[0]) : null;
  const we = weOn.length ? openSlot(businessHours, weOn[0]) : null;
  const first = wdOn.length ? SCHEDULE_LABELS[wdOn[0]] : '';
  const last = wdOn.length ? SCHEDULE_LABELS[wdOn[wdOn.length - 1]] : '';
  const weekend = weOn.map((k) => SCHEDULE_LABELS[k]).join(' e ');

  const filled = (outMsg ?? '')
    .replace(/\{dia_inicial\}/g, first)
    .replace(/\{dia_final\}/g, last)
    .replace(/\{horario_inicial_week\}/g, wk?.start ?? '')
    .replace(/\{horario_final_week\}/g, wk?.end ?? '')
    .replace(/\{final_de_semana\}/g, weekend)
    .replace(/\{horario_inicial_weekend\}/g, we?.start ?? '')
    .replace(/\{horario_final_weekend\}/g, we?.end ?? '');

  // Datas fechadas dos próximos 15 dias, cada uma com a volta dela, e a próxima
  // abertura quando a equipe não está agora. Juntas, a IA trocava uma pela outra.
  const soon = closedPeriods(businessHours).filter((c) => c.to >= day && c.from <= addDays(day, 15)).map((c) => {
    const when = c.from === c.to ? `em ${shortDay(c.from)}` : `de ${shortDay(c.from)} a ${shortDay(c.to)}`;
    const after = nextOpening(businessHours, addDays(c.to, 1), '00:00');
    return `fechado ${when}${c.name ? ` (${c.name})` : ''}${after ? `, e depois desse fechamento volta ${SCHEDULE_LABELS[weekKey(after.day)]}, ${shortDay(after.day)}, às ${after.start}` : ''}`;
  });
  const back = within ? null : nextOpening(businessHours, day, hhmm);
  const readable = [
    wk ? `${first === last ? first : `${first} a ${last}`} ${wk.start} às ${wk.end}` : '',
    we ? `${weekend} ${we.start} às ${we.end}` : '',
    ...soon,
    back && !closedToday ? `agora está fora do horário, e a próxima abertura é ${back.day === day ? 'hoje' : `${SCHEDULE_LABELS[weekKey(back.day)]}, ${shortDay(back.day)},`} às ${back.start}` : '',
  ].filter(Boolean).join('; ');

  const hoje = `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
  return {
    agora: `${SCHEDULE_LABELS[weekKey(day)]}, ${hoje}, ${hhmm}`,
    hoje,
    dentro_do_horario: within ? 'sim' : 'não',
    horario_atendimento: readable,
    mensagem_fora_horario: filled.trim(),
  };
}
