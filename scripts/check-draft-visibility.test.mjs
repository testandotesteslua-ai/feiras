import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const { PGlite } = await import(process.env.FEIRAS_PGLITE_MODULE || '@electric-sql/pglite');
const migrations = new URL('../supabase/migrations/', import.meta.url);
const filename = (await readdir(migrations)).find(name => name.endsWith('_proteger_rascunhos_e_otimizar_rls.sql'));

test('rascunhos ficam restritos à equipe nas tabelas e nas funções de consulta', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('test.user',true),'')::uuid $$;
      create table organizacoes (id uuid primary key, nome text, slug text, status text);
      create table mapas (id uuid primary key, organizacao_id uuid, areas jsonb);
      create table edicoes (id uuid primary key, organizacao_id uuid, mapa_id uuid, publicada_em timestamptz, data date, data_fim date);
      create table mapa_vagas (id uuid primary key, mapa_id uuid, numero int);
      create table marcas (id uuid primary key, nome text, segmento text, segmento_outro text, cidade text,
        instagram text, descricao text, logo_url text, fotos jsonb);
      create table inscricoes (id uuid primary key, edicao_id uuid, marca_id uuid, dono uuid, status text,
        pago bool, pago_sinal bool, tamanho text, unique(id,edicao_id));
      create table edicao_vagas_bloqueadas (edicao_id uuid, vaga_id uuid);
      create table edicao_cotas (edicao_id uuid);
      create table edicao_colabs (edicao_id uuid, organizacao_id uuid, status text);
      create table segmentos (id uuid);
      create table pre_inscricoes (inscricao_id uuid, edicao_id uuid,
        foreign key(inscricao_id,edicao_id) references inscricoes(id,edicao_id));
      create function is_membro(org uuid) returns boolean language sql stable as
        $$ select auth.uid() = '00000000-0000-0000-0000-000000000099'::uuid and org = '00000000-0000-0000-0000-000000000001'::uuid $$;
      create function is_admin() returns boolean language sql stable as $$ select false $$;
      create function org_ativa(org uuid) returns boolean language sql stable security definer as
        $$ select exists (select 1 from public.organizacoes where id=org and status='ativa') $$;
      create function org_da_edicao(ed uuid) returns uuid language sql stable security definer as
        $$ select organizacao_id from public.edicoes where id=ed $$;
      grant select on all tables in schema public to anon,authenticated;
      grant insert,update,delete on all tables in schema public to authenticated;
      grant usage on schema auth to anon,authenticated;
      alter table organizacoes enable row level security;
      create policy org_leitura on organizacoes for select using (status='ativa');
      alter table edicao_colabs enable row level security;
      create policy "colabs: leitura pública dos aceitos" on edicao_colabs for select to anon using (status='aceito');
      create policy "colabs: ver" on edicao_colabs for select to authenticated using (true);
    `);
    const policies = [
      ['edicao_cotas', 'cotas: equipe gerencia', 'cotas: leitura', 'is_membro(org_da_edicao(edicao_id))', 'true'],
      ['edicao_vagas_bloqueadas', 'bloqueadas: equipe gerencia', 'bloqueadas: leitura', 'is_membro(org_da_edicao(edicao_id))', 'true'],
      ['edicoes', 'edicoes: equipe gerencia', 'edicoes: leitura', 'is_membro(organizacao_id)', 'publicada_em is not null or is_membro(organizacao_id)'],
      ['inscricoes', 'inscricoes: equipe gerencia', 'inscricoes: ver', 'is_membro(org_da_edicao(edicao_id))', 'dono=auth.uid() or is_membro(org_da_edicao(edicao_id))'],
      ['mapas', 'mapas: equipe gerencia', 'mapas: leitura', 'is_membro(organizacao_id)', 'true'],
      ['mapa_vagas', 'mapa_vagas: equipe gerencia', 'mapa_vagas: leitura', 'exists(select 1 from mapas m where m.id=mapa_id and is_membro(m.organizacao_id))', 'exists(select 1 from mapas m where m.id=mapa_id)'],
      ['segmentos', 'segmentos: admin gerencia', 'segmentos: leitura', 'is_admin()', 'true'],
    ];
    for (const [table, write, read, writeExpression, readExpression] of policies) {
      await db.exec(`
        alter table ${table} enable row level security;
        create policy "${write}" on ${table} for all to authenticated using (${writeExpression}) with check (${writeExpression});
        create policy "${read}" on ${table} for select using (${readExpression});
      `);
    }
    await db.exec(`
      create policy "mapas: leitura pública ativa" on mapas for select to anon using (true);
      alter policy "mapas: leitura" on mapas to authenticated;
      insert into organizacoes values ('00000000-0000-0000-0000-000000000001','Feira','feira','ativa');
      insert into mapas values
        ('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000001','[{"segmento":"arte"}]'),
        ('00000000-0000-0000-0000-000000000020','00000000-0000-0000-0000-000000000001','[{"segmento":"arte"}]');
      insert into edicoes select id, organizacao_id, id, case when id::text like '%10' then now() end, current_date, null from mapas;
      insert into mapa_vagas select id,id,1 from mapas;
      insert into marcas (id,nome,segmento) values ('00000000-0000-0000-0000-000000000100','Marca','arte');
      insert into inscricoes select id,id,'00000000-0000-0000-0000-000000000100',
        '00000000-0000-0000-0000-000000000098','confirmada',true,false,'2m' from edicoes;
      insert into edicao_cotas select id from edicoes;
      insert into edicao_vagas_bloqueadas select id,'00000000-0000-0000-0000-000000000000' from edicoes;
      insert into edicao_colabs select id,organizacao_id,'aceito' from edicoes;
    `);
    await db.exec(await readFile(new URL(filename, migrations), 'utf8'));
    const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
    const app = async (role, user, expected) => {
      await db.exec(`reset role; set role ${role}; set "test.user" = '${user}';`);
      const hidden = await db.query('select public.vaga_numero_ed($1,$1) as vaga', [id(20)]);
      assert.equal(hidden.rows[0].vaga, expected ? 1 : null);
      assert.equal((await db.query('select * from public.ocupacao_areas($1)', [id(20)])).rows.length, expected);
      assert.equal((await db.query('select public.vaga_numero_ed($1,$1) as vaga', [id(10)])).rows[0].vaga, 1);
      const ocupacao = await db.query('select marca_nome from public.ocupacao_areas($1)', [id(10)]);
      assert.equal(ocupacao.rows[0].marca_nome, expected ? 'Marca' : null);
      const perfil = await db.query('select public.perfil_marca($1) as perfil', [id(100)]);
      assert.deepEqual(perfil.rows[0].perfil.proximas.map(e => e.edicao_id), [id(10)]);
      for (const table of ['mapas','mapa_vagas','edicao_cotas','edicao_vagas_bloqueadas','edicao_colabs']) {
        assert.equal((await db.query('select count(*)::integer as n from ' + table)).rows[0].n, 1 + expected);
      }
    };
    await app('anon', '', 0);
    await app('authenticated', id(97), 0);
    await app('authenticated', id(99), 1);
    assert.equal((await db.query('insert into edicao_cotas values ($1) returning edicao_id', [id(20)])).rows.length, 1);
    await db.exec(`reset role; set role authenticated; set "test.user" = '${id(97)}';`);
    await assert.rejects(db.query('insert into edicao_cotas values ($1)', [id(20)]), { code: '42501' });
  } finally {
    await db.close();
  }
});
