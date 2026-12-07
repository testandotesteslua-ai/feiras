#!/usr/bin/env node
/**
 * Auditoria estática conservadora do cliente ExpoMatch.
 * Execute: node scripts/check-client-security.mjs
 * Não acessa o Supabase, não requer dependências e não altera arquivos.
 * Aprovado neste script NÃO significa que RLS/autorização foram testados.
 */
import { readFileSync } from 'node:fs';
import { exit } from 'node:process';
import { Script } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
for (const script of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) new Script(script[1]);
const financialFields = {
  EDICAO_COLUNAS: ['chave_pix'],
  INSCRICAO_COLUNAS: ['valor_pago', 'valor_combinado', 'conta_recebimento', 'comprovante_path', 'comprovantes',
    'comprovante_em', 'comprovante_valor', 'comprovante_data', 'pagador_nome', 'cancel_valor', 'cancel_pix',
    'cancel_titular', 'credito_usado'],
  PRE_INSCRICAO_COLUNAS: ['valor_pago', 'comprovante_path'],
};
const checks = [
  {
    name: 'Projeções do checkout e do financeiro excluem as colunas privadas',
    ok: Object.entries(financialFields).every(([constant, privateColumns]) => {
      const columns = html.match(new RegExp(`const ${constant}='([^']+)'`))?.[1]?.split(',');
      return columns && privateColumns.every(field => !columns.includes(field));
    }),
  },
  {
    name: 'Consultas das tabelas com colunas privadas usam projeções explícitas',
    ok: !/\.from\(['"](?:edicoes|inscricoes|pre_inscricoes|montadores)['"]\)(?:(?!\.from\(|\.select\()[^\n])*\.select\((?:['"`]\s*\*|\s*\))/.test(html) &&
      !/edicoes\(\s*\*/.test(html) && !/montadores\([^)]*\bcpf\b/.test(html),
  },
  {
    name: 'Não embutir service_role JWT no cliente',
    ok: !/['"]eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+['"]/.test(html) ||
      !/service_role/.test(html),
    note: 'Heurística: inspecione manualmente qualquer JWT encontrado.'
  },
  {
    name: 'Não embutir chave secreta Supabase no cliente',
    ok: !/sb_secret_[A-Za-z0-9_-]+/.test(html)
  },
  {
    name: 'Usar chave publicável do Supabase',
    ok: /const\s+SUPABASE_KEY\s*=\s*['"]sb_publishable_/.test(html)
  },
  {
    name: 'Escape de HTML disponível',
    ok: /const\s+esc\s*=/.test(html)
  },
  {
    name: 'Versão principal preservada: checagem não faz alterações',
    ok: true
  }
];
let failures = 0;
for (const check of checks) {
  console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}`);
  if (check.note) console.log(`      ${check.note}`);
  if (!check.ok) failures++;
}
console.log('\nAviso: verificações estáticas não substituem testes de autorização, RLS ou revisão de código.');
exit(failures ? 1 : 0);
