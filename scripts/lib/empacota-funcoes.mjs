// ============================================================================
// Monta cada Edge Function em um arquivo só, do jeito que o /setup publica.
// A Management API não resolve os imports de ../_shared/, então o conteúdo deles
// é colado dentro do index.ts da função.
// ============================================================================
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const SHARED_DIR = 'supabase/functions/_shared';
const IMPORT_RE = /import\s+([^;'"]*?)\s+from\s+['"]\.\.\/_shared\/([^'"]+)['"]\s*;?\s*\n?/g;
// Dentro de _shared/: cobre `import ... from './x'`, `import type ...`,
// `export * from './x'` e `export { X } from './x'` — inclusive em subpastas
// (ex.: uma subpasta de _shared/). A clause exclui aspas/; para não engolir código.
const SHARED_RELATIVE_RE = /(?:import|export)\s+([^;'"]*?)\s+from\s+['"](\.{1,2}\/[^'"]+)['"]\s*;?\s*\n?/g;
const EXPORT_RE = /^export\s+(default\s+)?/gm;
// Arquivos já inlinados no bundle corrente. Cada arquivo entra UMA vez — o 2º
// import do mesmo módulo vira string vazia (as declarações já estão no escopo).
// Sem isso, três arquivos importando './types.ts' duplicariam as declarações e
// o Deno rejeitaria o bundle com "identifier already declared".
const sharedInlined = new Set();
// Normaliza "whatsapp/../cors.ts" → "cors.ts", "./x" → "x" (paths relativos ao
// diretório _shared/).
function normalizeSharedPath(p) {
    const parts = [];
    for (const seg of p.split('/')) {
        if (seg === '.' || seg === '')
            continue;
        if (seg === '..')
            parts.pop();
        else
            parts.push(seg);
    }
    return parts.join('/');
}
function loadSharedFile(name) {
    const norm = normalizeSharedPath(name);
    if (sharedInlined.has(norm))
        return '';
    sharedInlined.add(norm);
    const path = join(SHARED_DIR, norm);
    if (!existsSync(path)) {
        throw new Error(`_shared/${norm} not found`);
    }
    let source = readFileSync(path, 'utf8');
    // Imports/re-exports relativos resolvem contra o diretório DESTE arquivo
    // (ex.: dentro de _shared/sub/index.ts, './types.ts' → sub/types.ts).
    const dir = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '';
    source = source.replace(SHARED_RELATIVE_RE, (_match, _clause, modulePath) => {
        const target = dir ? `${dir}/${modulePath}` : modulePath;
        return loadSharedFile(target);
    });
    // Remove `export` para as declarações não vazarem como exports do bundle.
    return source.replace(EXPORT_RE, '');
}
// Hoista e deduplica imports externos (https:/npm:/jsr:/node:) para o topo do
// bundle. Ao inlinar vários _shared no mesmo escopo, dois arquivos que importam
// o MESMO símbolo externo (ex.: `createClient` em supabase-admin.ts E em
// credentials.ts) geram duas declarações → Deno rejeita o worker com
// "Identifier 'createClient' has already been declared" (BOOT_ERROR). Aqui
// coletamos todos os imports externos, unimos os specifiers por módulo e
// emitimos uma única linha por módulo no topo.
const EXTERNAL_MODULE_RE = /^(https?:|npm:|jsr:|node:)/;
const IMPORT_LINE_RE = /^[ \t]*import\s+(.+?)\s+from\s+['"]([^'"]+)['"]\s*;?[ \t]*$/;
const SIDE_EFFECT_IMPORT_RE = /^[ \t]*import\s+['"]([^'"]+)['"]\s*;?[ \t]*$/;
function hoistExternalImports(bundle) {
    // _shared/ pode vir com CRLF; sem normalizar, o `\r` residual quebra as
    // regexes ancoradas em fim-de-linha e imports externos escapam do hoisting.
    bundle = bundle.replace(/\r\n/g, '\n');
    // module → { defaults, namespaces, named } (Sets preservam a forma textual do
    // specifier, ex.: "createClient", "type SupabaseClient", "* as ns").
    const byModule = new Map();
    const sideEffects = new Set();
    const store = (mod) => {
        let s = byModule.get(mod);
        if (!s) {
            s = { defaults: new Set(), namespaces: new Set(), named: new Set() };
            byModule.set(mod, s);
        }
        return s;
    };
    const kept = [];
    for (const line of bundle.split('\n')) {
        const se = line.match(SIDE_EFFECT_IMPORT_RE);
        if (se && EXTERNAL_MODULE_RE.test(se[1])) {
            sideEffects.add(se[1]);
            continue;
        }
        const m = line.match(IMPORT_LINE_RE);
        if (m && EXTERNAL_MODULE_RE.test(m[2])) {
            const s = store(m[2]);
            let clause = m[1].trim();
            const brace = clause.match(/\{([^}]*)\}/);
            if (brace) {
                for (const raw of brace[1].split(',')) {
                    const spec = raw.trim();
                    if (spec)
                        s.named.add(spec);
                }
                clause = clause.replace(brace[0], '').trim();
            }
            for (const raw of clause.split(',')) {
                const part = raw.trim();
                if (!part)
                    continue;
                if (part.startsWith('*'))
                    s.namespaces.add(part);
                else
                    s.defaults.add(part);
            }
            continue;
        }
        kept.push(line);
    }
    const header = [];
    for (const mod of sideEffects)
        header.push(`import '${mod}';`);
    for (const [mod, s] of byModule) {
        const parts = [];
        if (s.defaults.size)
            parts.push([...s.defaults][0]);
        if (s.namespaces.size)
            parts.push([...s.namespaces][0]);
        if (s.named.size)
            parts.push(`{ ${[...s.named].join(', ')} }`);
        header.push(`import ${parts.join(', ')} from '${mod}';`);
    }
    return `${header.join('\n')}\n${kept.join('\n')}`;
}
// Exportadas para teste (scripts locais validam o bundle de todas as functions).
export function bundleEdgeFunction(slug) {
    const index = join('supabase/functions', slug, 'index.ts');
    let source = readFileSync(index, 'utf8');
    sharedInlined.clear();
    source = source.replace(IMPORT_RE, (_match, _imports, modulePath) => {
        return loadSharedFile(modulePath);
    });
    return hoistExternalImports(source);
}
export function edgeFunctions() {
    return readdirSync('supabase/functions')
        .filter((name) => {
        const path = join('supabase/functions', name);
        return statSync(path).isDirectory() && !name.startsWith('_');
    })
        .sort();
}
