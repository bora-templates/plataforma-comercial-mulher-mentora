// Roda no fim do build. Deixa em dist/_instalacao o que o /setup publica no
// Supabase: as migrations e cada Edge Function montada em um arquivo só. O
// Worker lê daqui, e quem tenta abrir esse endereço pelo navegador recebe 404.
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { bundleEdgeFunction, edgeFunctions } from './lib/empacota-funcoes.mjs';

const DESTINO = 'dist/_instalacao';
const migrations = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
const funcoes = edgeFunctions();

rmSync(DESTINO, { recursive: true, force: true });
mkdirSync(`${DESTINO}/migrations`, { recursive: true });
mkdirSync(`${DESTINO}/funcoes`, { recursive: true });
for (const m of migrations) cpSync(`supabase/migrations/${m}`, `${DESTINO}/migrations/${m}`);
for (const f of funcoes) writeFileSync(`${DESTINO}/funcoes/${f}.ts`, bundleEdgeFunction(f));
writeFileSync(`${DESTINO}/indice.json`, JSON.stringify({ migrations, funcoes }));
console.log(`instalação montada: ${migrations.length} migrations e ${funcoes.length} funções`);
