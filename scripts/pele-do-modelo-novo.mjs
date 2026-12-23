// Gera src/novo/pele.css: leva as telas reaproveitadas para o visual do modelo
// novo, sem editar cada componente. O código usa cores fixas em classes do
// Tailwind (text-[#FBBF24], border-[rgba(255,176,0,0.2)]); aqui cada uma vira a
// cor equivalente do modelo novo.
//
// Rode de novo quando um componente ganhar uma cor fixa nova:
//   node scripts/pele-do-modelo-novo.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arquivos = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const p = join(d, e.name);
  if (e.isDirectory()) return /novo|setup|auth$/.test(e.name) && d.startsWith('src') && p !== 'src/app/routes/setup/whatsappProviders.ts' ? [] : arquivos(p);
  return /\.tsx?$/.test(e.name) ? [p] : [];
});
const classes = new Set();
for (const a of arquivos('src')) {
  for (const t of readFileSync(a, 'utf8').split(/[\s"'`{}]+/)) {
    if (/^(?:[a-z-]+:)*!?(?:bg|text|border|divide|ring|from|to|via|accent|shadow)-\[[^\]]*(?:#|rgba?\()[^\]]*\](?:\/\d+)?!?$/.test(t)) classes.add(t);
  }
}

// Família da cor pelo RGB, para cobrir todos os tons da mesma cor.
function familia(valor) {
  const hex = /#([0-9a-f]{6})/i.exec(valor);
  const rgb = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(valor);
  const [r, g, b] = hex ? [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) : rgb.slice(1, 4).map(Number);
  const a = rgb?.[4] ? Number(rgb[4]) : 1;
  const igual = (...l) => l.some(([x, y, z]) => Math.abs(x - r) + Math.abs(y - g) + Math.abs(z - b) < 12);
  if (igual([255, 176, 0], [255, 208, 106], [232, 200, 154], [133, 183, 235])) return ['marca', a];
  if (igual([245, 158, 11], [251, 191, 36])) return ['ambar', a];
  if (igual([239, 68, 68], [252, 165, 165], [248, 113, 113])) return ['vermelho', a];
  if (igual([16, 185, 129], [52, 211, 153], [34, 197, 94], [37, 211, 102], [45, 212, 191])) return ['verde', a];
  if (igual([139, 92, 246], [167, 139, 250])) return ['roxo', a];
  if (igual([225, 48, 108])) return ['rosa', a];
  if (igual([148, 163, 184], [203, 213, 225], [100, 116, 139])) return ['cinza', a];
  if (igual([248, 250, 252])) return ['tinta', a];
  if (igual([10, 10, 15], [15, 18, 35], [13, 16, 31], [24, 41, 64], [30, 58, 138])) return ['fundo', a];
  if (igual([23, 19, 19])) return ['sobre', a];
  if (r === g && g === b) return [r ? 'branco' : 'preto', a];
  throw new Error(`Cor sem equivalente: ${valor}`);
}
const TEXTO = { marca: '--bt', ambar: '--am', vermelho: '--re', verde: '--gr', roxo: '--vi', rosa: '--rosa', cinza: '--mut', tinta: '--ink', fundo: '--ink', sobre: '--sobre', branco: '--ink', preto: '--ink' };
const CLARO = { marca: '--tint', ambar: '--amb', vermelho: '--reb', verde: '--grb', roxo: '--vib', rosa: '--rosab', cinza: '--soft', tinta: '--soft', fundo: '--card', sobre: '--ink', branco: '--soft', preto: '--soft' };
const CHEIO = { marca: '--fill', ambar: '--c-ambar', vermelho: '--c-vermelho', verde: '--c-verde', roxo: '--c-roxo', rosa: '--rosa', cinza: '--mut', tinta: '--ink', fundo: '--card', sobre: '--ink', branco: '--card', preto: '--ink' };

const regras = [];
for (const t of [...classes].sort()) {
  const m = /^((?:[a-z-]+:)*)!?(bg|text|border|divide|ring|from|to|via|accent|shadow)-\[(.+)\]/.exec(t);
  const [, vars, prop, valor] = m;
  let [f, a] = prop === 'shadow' ? ['', 1] : familia(valor);
  let dec;
  if (prop === 'shadow') dec = 'box-shadow:none';
  else if (prop === 'text') dec = `color:var(${TEXTO[f]})`;
  else if (prop === 'bg') dec = `background-color:var(${f === 'marca' && a < 0.1 && a < 1 ? '--soft' : (a < 1 ? CLARO : CHEIO)[f]})`;
  else if (prop === 'border' || prop === 'divide') dec = `border-color:var(${f === 'marca' && a < 1 ? '--line' : a < 1 ? `${CHEIO[f]}` : TEXTO[f]})`;
  else if (prop === 'ring') dec = `--tw-ring-color:var(${a < 1 ? '--line' : TEXTO[f]})`;
  else if (prop === 'accent') dec = 'accent-color:var(--fill)';
  else dec = `--tw-gradient-${prop}:var(--soft)`;
  if (prop === 'border' && a < 1 && f !== 'marca' && CHEIO[f]) dec = `border-color:color-mix(in srgb,var(${CHEIO[f]}) 45%,var(--card))`;
  const estados = vars.split(':').filter(Boolean);
  if (estados.some((e) => !['hover', 'focus', 'disabled', 'focus-visible', 'group-hover', 'sm', 'md', 'lg', 'xl'].includes(e))) continue;
  const pseudo = estados.filter((e) => ['hover', 'focus', 'disabled', 'focus-visible'].includes(e)).map((e) => `:${e}`).join('');
  const filho = prop === 'divide' ? '>:not(:last-child)' : '';
  regras.push(`html[data-modelo="novo"] [class~="${t.replace(/"/g, '\\"')}"]${pseudo}${filho}{${dec}!important}`);
}

const base = `/* Gerado por scripts/pele-do-modelo-novo.mjs. Não edite à mão. */
html[data-modelo="novo"] {
  --color-white: var(--ink); --color-text-primary: var(--ink); --color-text-secondary: var(--mut); --color-text-label: var(--mut);
  --color-success: var(--gr); --color-error: var(--re); --accent-primary: var(--bt); --accent-secondary: var(--bt);
  --color-bg-primary: var(--bg); --color-bg-card: var(--card); --radius-card: 10px; --color-border-card: var(--line); --color-border-soft: var(--line); --color-border-divider: var(--line);
  --rosa: light-dark(#b0215a, #ff9dc0); --rosab: light-dark(#fde8f0, #421527); --sobre: #fff;
  --c-ambar: #e59a13; --c-vermelho: #d64545; --c-verde: #22a55f; --c-roxo: #8e5be8; --c-azul: #3f7ff0;
}
html[data-modelo="novo"] .antigo { font-size: 14px; line-height: 1.45; color: var(--ink); min-width: 0 }
html[data-modelo="novo"] .glass-card, html[data-modelo="novo"] .glass-card:hover, html[data-modelo="novo"] .glass-surface { background: var(--card); border-color: var(--line); border-radius: 10px; box-shadow: none; backdrop-filter: none; -webkit-backdrop-filter: none }
html[data-modelo="novo"] [role="dialog"] .glass-card { box-shadow: 0 24px 70px rgb(0 0 0 / .3) }
html[data-modelo="novo"] .antigo .backdrop-blur-sm { backdrop-filter: none }
html[data-modelo="novo"] .text-label { text-transform: none; letter-spacing: 0; font-size: 13px; font-weight: 600; color: var(--mut); opacity: 1 }
html[data-modelo="novo"] .antigo .uppercase { text-transform: none; letter-spacing: 0 }
html[data-modelo="novo"] .antigo :is([class*="text-[8px]"], [class*="text-[9px]"], [class*="text-[10px]"], [class*="text-[11px]"], [class*="text-[0."], .text-xs) { font-size: 13px; line-height: 1.4 }
html[data-modelo="novo"] .antigo :is(.opacity-30, .opacity-40, .opacity-50, .opacity-60, .opacity-70, .opacity-80):not(svg, button, input, select) { opacity: 1 }
html[data-modelo="novo"] .antigo .font-mono { font-family: inherit }
html[data-modelo="novo"] .antigo [class~="text-2xl"] { font-size: 20px }
html[data-modelo="novo"] .antigo [class~="text-xl"] { font-size: 17px }
html[data-modelo="novo"] .antigo :is(input, select, textarea):not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"]) { background-color: var(--card); color: var(--ink) }
html[data-modelo="novo"] .antigo :is(input, textarea)::placeholder { color: var(--mut); opacity: 1 }
html[data-modelo="novo"] .antigo option { background: var(--card) !important; color: var(--ink) }
html[data-modelo="novo"] .antigo [style*="#0F1223"], html[data-modelo="novo"] .antigo [style*="rgb(15, 18, 35)"] { background: var(--card) !important }
html[data-modelo="novo"] :is([class~="bg-[var(--accent-primary)]"], [class~="bg-[#FFB000]"]) { background-color: var(--fill) !important; color: #fff !important }
html[data-modelo="novo"] :is([class~="bg-[var(--accent-primary)]"], [class~="bg-[#FFB000]"], [class~="bg-[#EF4444]"], [class~="bg-[var(--color-error)]"]) :is(svg, span) { color: inherit }
html[data-modelo="novo"] :is([class~="bg-[#EF4444]"], [class~="bg-[var(--color-error)]"]) { background-color: #b93232 !important; color: #fff !important }
html[data-modelo="novo"] .antigo .bg-white { background-color: #fff }
html[data-modelo="novo"] .antigo .shadow-2xl { box-shadow: 0 12px 34px rgb(0 0 0 / .18) }
html[data-modelo="novo"] .antigo table thead { background: var(--soft) }
/* Página reaproveitada dentro de uma aba: o título dela já está no topo. */
html[data-modelo="novo"] .antigo.sem-titulo h1, html[data-modelo="novo"] .antigo.sem-titulo h1 ~ p, html[data-modelo="novo"] .antigo.sem-titulo :has(> svg:only-child).glass-card.h-12 { display: none }
html[data-modelo="novo"] .antigo.sem-titulo .text-label:has(+ h1) { display: none }
html[data-modelo="novo"] .antigo .text-label:has(+ :is(h1, h2)) { display: none }
html[data-modelo="novo"] .antigo .grid > button { white-space: normal }
html[data-modelo="novo"] .antigo :is(.max-w-5xl, .max-w-6xl, .max-w-7xl, .max-w-3xl, .max-w-2xl):not([role="dialog"] *) { max-width: none }
html[data-modelo="novo"] .antigo.sem-rotulo > * > :is(.text-label:first-child, :first-child > .text-label) { display: none }
/* Verdes do WhatsApp vêm em style; no texto eles não têm contraste. */
html[data-modelo="novo"] .antigo :is([style*="color: rgb(45, 212, 191)"], [style*="color: rgb(37, 211, 102)"]) { color: var(--gr) !important }
html[data-modelo="novo"] .antigo .grid > * { min-width: 0 }
/* Gráficos: as cores e o tamanho da letra vêm em atributos do SVG. */
html[data-modelo="novo"] .antigo .recharts-surface [stroke="#FFB000"] { stroke: var(--c-azul) }
html[data-modelo="novo"] .antigo .recharts-surface [fill="#FFB000"] { fill: var(--c-azul) }
html[data-modelo="novo"] .antigo .recharts-surface [stroke^="rgba(255,176,0"] { stroke: var(--line) }
html[data-modelo="novo"] .antigo .recharts-surface text { fill: var(--mut); font-size: 13px }
html[data-modelo="novo"] .antigo .recharts-legend-wrapper { font-size: 13px !important }
html[data-modelo="novo"] .antigo .recharts-legend-item-text { color: var(--ink) !important }
html[data-modelo="novo"] .antigo .recharts-default-tooltip { background: var(--card) !important; border-color: var(--line) !important; color: var(--ink) !important }
html[data-modelo="novo"] .antigo .recharts-default-tooltip * { color: var(--ink) !important }
@media (max-width: 700px) {
  html[data-modelo="novo"] .antigo .flex.justify-between:has(> p + button) { flex-wrap: wrap }
  html[data-modelo="novo"] .antigo input[type="time"] { min-width: 0; padding-inline: 8px }
}
/* Avisos (sonner) */
html[data-modelo="novo"] [data-sonner-toast] { background: #18181b !important; border-color: #3f3f46 !important; color: #fff !important; border-radius: 10px }
html[data-modelo="novo"] [data-sonner-toast] [data-description] { color: #d4d4d8 !important }
html[data-modelo="novo"] [data-sonner-toast] [data-button] { background: #fff !important; color: #18181b !important }
`;
writeFileSync('src/novo/pele.css', base + regras.join('\n') + '\n');
console.log(`${regras.length} classes com cor fixa convertidas.`);
