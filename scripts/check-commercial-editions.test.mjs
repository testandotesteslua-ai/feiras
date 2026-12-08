import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { after, before, test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const migrationName = readdirSync(new URL('../supabase/migrations/', import.meta.url))
  .find((name) => name.endsWith('_integrar_creditos_edicoes_inscricoes.sql'));
const migration = read('../supabase/migrations/' + migrationName);
const seatsMigrationName = readdirSync(new URL('../supabase/migrations/', import.meta.url))
  .find((name) => name.endsWith('_serializar_inscricoes_e_vagas.sql'));
const publicationMigrationName = readdirSync(new URL('../supabase/migrations/', import.meta.url))
  .find((name) => name.endsWith('_publicar_edicao_com_previa_de_creditos.sql'));
const cancellationMigrationName = readdirSync(new URL('../supabase/migrations/', import.meta.url))
  .find((name) => name.endsWith('_cancelar_inscricao_individual.sql'));
const releaseMigrationName = readdirSync(new URL('../supabase/migrations/', import.meta.url))
  .find((name) => name.endsWith('_liberar_reserva_cancelamento_edicao.sql'));
const historic = readdirSync(new URL('../supabase/historico-remoto/', import.meta.url))
  .filter((name) => name.includes('_cn_comercial_')).sort();
const today = "(clock_timestamp() at time zone 'America/Sao_Paulo')::date";
const id = (number) => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
const sqlId = (number) => "'" + id(number) + "'";
const role = (uid) => uid
  ? `set role authenticated; select set_config('request.jwt.claim.sub', ${sqlId(uid)}, false);`
  : 'set role anon;';
const psqlArgs = (container) => ['exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-U', 'postgres'];
let container;

function db(sql, uid) {
  const input = '\\set VERBOSITY verbose\n' + (uid === undefined ? '' : role(uid) + '\n') + sql + '\n';
  const result = execFileSync('docker', psqlArgs(container), { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  return uid ? result.split('\n').slice(1).join('\n') : result;
}

function rejected(sql, uid, code) {
  assert.throws(() => db(sql, uid), (error) => error.stderr?.includes('ERROR:  ' + code + ':'));
}

function ed(edition, org, { open = false, scheduled = false, capacity = 'null' } = {}) {
  return `insert into public.edicoes(id,organizacao_id,data,inscricoes_abertas,abre_inscricoes_em,total_espacos)
    values (${sqlId(edition)},${sqlId(org)},${today}+10,${open},${scheduled ? "now()+interval '1 day'" : 'null'},${capacity});`;
}

function ins(registration, edition, { status = 'recebida', seller = 80 } = {}) {
  return `insert into public.inscricoes(id,edicao_id,dono,status)
    values (${sqlId(registration)},${sqlId(edition)},${sqlId(seller)},'${status}');`;
}

const open = (edition) => `update public.edicoes set inscricoes_abertas=true where id=${sqlId(edition)};`;
const decide = (registration, decision = 'confirmada') =>
  `select public.cn_comercial_decidir_inscricao(${sqlId(registration)},'${decision}');`;
const cancellation = (edition) =>
  `update public.edicoes set cancelada_em=now(), inscricoes_abertas=false where id=${sqlId(edition)};`;
const countMoves = (edition, extra = 'true') =>
  db(`select count(*) from cn_comercial.movimentos m join cn_comercial.reservas r on r.id=m.reserva_id
    where r.edicao_id=${sqlId(edition)} and (${extra});`);
const balance = (org, type) =>
  db(`select livre from cn_comercial.saldos(${sqlId(org)}) where tipo='${type}';`);
const credit = (org, type, amount, origin = 'fixture') =>
  `insert into cn_comercial.lotes_creditos(organizacao_id,origem,tipo,quantidade,expira_em,chave_origem)
    values (${sqlId(org)},'avulso','${type}',${amount},now()+interval '30 days','${origin}');`;

before(async () => {
  container = execFileSync('docker', ['run', '--rm', '-d', '--network', 'none',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17-alpine'], { encoding: 'utf8' }).trim();
  for (let tries = 0; tries < 60; tries++) {
    try {
      db('select 1');
      break;
    } catch (error) {
      if (tries === 59) throw error;
      await setTimeout(250);
    }
  }
  db(read('./fixtures/comercial-edicoes.sql'));
  db(read('./fixtures/vagas-rotinas.sql'));
  for (const name of historic) db(read('../supabase/historico-remoto/' + name));
  for (let org = 1; org <= 15; org++) {
    db(`insert into public.organizacoes values (${sqlId(org)},'${org === 5 ? 'pendente' : 'ativa'}');
      insert into public.membros_organizacao values (${sqlId(org)},${sqlId(org + 20)},'dona',false);`);
  }
  db(`insert into public.membros_organizacao values (${sqlId(1)},${sqlId(70)},'equipe',false),
    (${sqlId(1)},${sqlId(71)},'equipe',true);
    ${ed(10, 1, { open: true })}`);
  db(migration);
  db(read('../supabase/migrations/' + seatsMigrationName));
  db(read('../supabase/migrations/' + publicationMigrationName));
  db(read('./fixtures/cancelamento-inscricao.sql'));
  db(read('../supabase/migrations/' + cancellationMigrationName));
  db(read('../supabase/migrations/' + releaseMigrationName));
  db(`create function public.trg_fixture_aplicar_creditos() returns trigger language plpgsql security definer as
    'begin if new.status = ''confirmada'' then perform public.aplicar_creditos_marca(new.marca_id); end if; return null; end';
    create trigger trg_fixture_aplicar_creditos after update of status on public.inscricoes
    for each row execute function public.trg_fixture_aplicar_creditos();`);
});

after(() => {
  if (container) execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
});

test('edição legada continua visível e sem cobranças retroativas', () => {
  assert.equal(db(`select count(*) from public.edicoes where id=${sqlId(10)} and publicada_em is not null;`, 0), '1');
  db(ins(1000, 10, { status: 'confirmada' }), 21);
  assert.equal(countMoves(10), '0');
});

test('rascunho permanece privado e só a publicação autorizada consome', () => {
  db(ed(11, 1), 21);
  assert.equal(db(`select count(*) from public.edicoes where id=${sqlId(11)};`, 0), '0');
  assert.equal(db(`select count(*) from public.edicoes where id=${sqlId(11)};`, 22), '0');
  assert.equal(db(`select count(*) from public.edicoes where id=${sqlId(11)};`, 70), '1');
  assert.equal(countMoves(11), '0');
  rejected(ins(1009, 11), 21, '22023');
  rejected(`update public.edicoes set publicada_em=now() where id=${sqlId(11)};`, 21, '42501');
  rejected(ed(12, 5, { open: true }), 25, '42501');
  db(open(11), 70);
  assert.equal(countMoves(11), '0');
  db(open(11), 71);
  db(open(11), 21);
  assert.equal(countMoves(11, "m.chave like 'publicacao:%'"), '1');
  assert.equal(db(`select sum(quantidade) from cn_comercial.reservas where edicao_id=${sqlId(11)} and tipo='expositor';`), '100');
  rejected(`update public.edicoes set total_espacos=101 where id=${sqlId(11)};`, 21, '22023');
  rejected(ed(13, 1, { open: true }), 21, 'P0001');
  assert.equal(db(`select count(*) from public.edicoes where id=${sqlId(13)};`), '0');
});

test('publicação agendada e validação atômica da capacidade experimental', () => {
  rejected(ed(14, 2, { scheduled: true, capacity: 101 }), 22, '22023');
  assert.equal(db(`select count(*) from cn_comercial.lotes_creditos where organizacao_id=${sqlId(2)};`), '0');
  db(ed(14, 2, { scheduled: true, capacity: 100 }), 22);
  assert.equal(countMoves(14, "m.chave like 'publicacao:%'"), '1');
  assert.equal(db(`select (publicada_em is not null and not inscricoes_abertas)::int from public.edicoes where id=${sqlId(14)};`, 0), '1');
});

test('limite de 100 vale para gravações nas tabelas e a curadoria reverte em caso de erro', () => {
  const batch = Array.from({ length: 100 }, (_, index) => ins(2000 + index, 11, { status: 'confirmada' })).join('\n');
  db(batch, 21);
  db(ins(2100, 11), 21);
  rejected(decide(2100), 0, '42501');
  rejected(decide(2100), 22, '42501');
  rejected(decide(2100), 70, '42501');
  rejected(decide(2100), 80, '42501');
  rejected(decide(2100), 99, 'P0001');
  rejected(`update public.inscricoes set status='confirmada' where id=${sqlId(2100)};`, 21, 'P0001');
  assert.equal(db(`select status from public.inscricoes where id=${sqlId(2100)};`), 'recebida');
  assert.equal(db(`select count(*) from public.decisoes where inscricao_id=${sqlId(2100)};`), '0');
  assert.equal(countMoves(11, "m.chave like 'confirmacao:%'"), '100');
});

test('desistir pelo expositor devolve uma vez e reconfirmar consome novamente', () => {
  db(`select public.sair_da_edicao(${sqlId(2000)});`, 80);
  db(`select public.sair_da_edicao(${sqlId(2000)});`, 80);
  assert.equal(countMoves(11, "m.operacao='devolucao'"), '1');
  db(decide(2100), 71);
  db(decide(2100, 'convidar'), 21);
  db(decide(2100, 'convidar'), 21);
  db(decide(2100), 21);
  db(decide(2100), 21);
  assert.equal(countMoves(11, "m.operacao='devolucao'"), '2');
  assert.equal(countMoves(11, "m.chave like 'confirmacao:%'"), '102');
  assert.equal(db(`select decisao from public.decisoes where inscricao_id=${sqlId(2100)};`), 'confirmada');
});

test('crédito volta no cancelamento elegível, sem duplicidade ou reativação sem saldo', () => {
  db(cancellation(14) + cancellation(14), 22);
  assert.equal(countMoves(14, "m.operacao='liberacao'"), '2');
  rejected(`update public.edicoes set cancelada_em=null where id=${sqlId(14)};`, 22, '22023');
  db(ed(15, 2, { open: true }), 22);
  assert.equal(countMoves(15, "m.chave like 'publicacao:%'"), '1');
  db(`insert into public.pre_inscricoes values (${sqlId(2200)},${sqlId(15)});`);
  db(cancellation(15), 22);
  assert.equal(countMoves(15, "m.operacao='liberacao'"), '0');
  db(`update public.edicoes set cancelada_em=null where id=${sqlId(15)};`, 22);
  db(cancellation(11), 21);
  assert.equal(countMoves(11, "m.operacao='liberacao'"), '0');
});

test('alocação parcial da edição paga reverte; lote reservado vencido fica inutilizável', () => {
  db(ed(16, 3, { open: true }), 23);
  db(credit(3, 'edicao', 1) + credit(3, 'expositor', 1));
  rejected(ed(17, 3, { open: true, capacity: 2 }), 23, 'P0001');
  assert.equal(balance(3, 'edicao'), '1');
  assert.equal(balance(3, 'expositor'), '1');
  db(ed(17, 3, { open: true, capacity: 1 }), 23);
  db(`update cn_comercial.lotes_creditos set emitido_em=now()-interval '2 days',expira_em=now()-interval '1 day'
    where organizacao_id=${sqlId(3)} and origem='avulso';`);
  db(ins(2300, 17), 23);
  rejected(decide(2300), 23, 'P0001');
  db(credit(3, 'expositor', 1, 'valido'));
  db(decide(2300), 23);
  assert.equal(db(`select l.chave_origem from cn_comercial.movimentos m join cn_comercial.reservas r on r.id=m.reserva_id
    join cn_comercial.lotes_creditos l on l.id=r.lote_id where m.chave='confirmacao:' || ${sqlId(2300)};`), 'valido');
});

test('encerrar edição libera somente a capacidade não usada e é idempotente', () => {
  db(ed(18, 4, { open: true }), 24);
  db(credit(4, 'edicao', 1) + credit(4, 'expositor', 3));
  db(ed(19, 4, { open: true, capacity: 3 }), 24);
  db(ins(2400, 19, { status: 'confirmada' }) + ins(2401, 19), 24);
  db(`update public.edicoes set data=${today} where id=${sqlId(19)};`, 24);
  db(decide(2400,'convidar') + decide(2400), 24);
  assert.equal(countMoves(19, "m.operacao='devolucao'"), '0');
  assert.equal(countMoves(19, "m.chave like 'confirmacao:%'"), '1');
  // Simulate passage of time with a fixture-only change to dates.
  db(`alter table public.edicoes disable trigger cn_comercial_preparar_publicacao;
    update public.edicoes set data=${today}-1 where id=${sqlId(19)};
    alter table public.edicoes enable trigger cn_comercial_preparar_publicacao;`);
  rejected(decide(2401), 24, '22023');
  rejected(`update public.edicoes set data=${today}+1 where id=${sqlId(19)};`, 24, '22023');
  const job = db("select command from cron.job where jobname='cn-comercial-encerrar-edicoes';");
  assert.equal(db(job), '1');
  assert.equal(db(job), '0');
  assert.equal(balance(4, 'expositor'), '2');
  assert.equal(balance(4, 'edicao'), '0');
});

async function withPendingDecision(registration, actor, check) {
  const first = spawn('docker', psqlArgs(container), { stdio: ['pipe','pipe','pipe'] });
  const exited = once(first, 'close');
  let stderr = '';
  first.stderr.on('data', (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: first.stdout })[Symbol.asyncIterator]();
  try {
    first.stdin.write(`begin; ${role(actor)} ${decide(registration)} select 'locked';\n`);
    for (let next = await lines.next(); next.value !== 'locked'; next = await lines.next()) {
      if (next.done) throw new Error(stderr || 'A primeira sessão não obteve a trava da edição');
    }
    check();
  } finally {
    first.stdin.end('commit;\n');
    const [exitCode] = await exited;
    assert.equal(exitCode, 0, stderr);
  }

}

test('duas sessões disputam o último crédito sem aprovar duas inscrições', async () => {
  db(ed(30, 6, { open: true }), 26);
  db(credit(6, 'edicao', 1) + credit(6, 'expositor', 1));
  db(ed(31, 6, { open: true, capacity: 1 }), 26);
  db(ins(2500, 31) + ins(2501, 31), 26);

  await withPendingDecision(2500, 26, () => rejected(decide(2501), 26, '55P03'));

  rejected(decide(2501), 26, 'P0001');
  assert.equal(countMoves(31, "m.chave like 'confirmacao:%'"), '1');
  assert.equal(db(`select count(*) from public.inscricoes where edicao_id=${sqlId(31)} and status='confirmada';`), '1');
});

test('a Data API conserva a autorização e o débito em gravações diretas', async () => {
  const secret = 'somente-para-o-postgrest-local-sem-dados-reais';
  const api = execFileSync('docker', ['run', '--rm', '-d', '--network', 'container:' + container,
    '-e', 'PGRST_DB_URI=postgresql://postgres@127.0.0.1:5432/postgres',
    '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', 'PGRST_DB_SCHEMAS=public',
    '-e', 'PGRST_JWT_SECRET=' + secret, 'postgrest/postgrest:v12.2.12'], { encoding: 'utf8' }).trim();

  function rest(method, path, payload, actor) {
    const headers = [method + ' ' + path + ' HTTP/1.0', 'Host: localhost'];
    const body = payload === undefined ? '' : JSON.stringify(payload);
    if (actor) {
      const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
      const unsigned = encode({ alg: 'HS256' }) + '.' + encode({
        role: 'authenticated', sub: id(actor), exp: Math.floor(Date.now() / 1000) + 120
      });
      const signature = createHmac('sha256', secret).update(unsigned).digest('base64url');
      headers.push('Authorization: Bearer ' + unsigned + '.' + signature);
    }
    if (body) headers.push('Content-Type: application/json', 'Content-Length: ' + Buffer.byteLength(body));
    const result = execFileSync('docker', ['exec','-i',container,'nc','-w','3','127.0.0.1','3000'], {
      input: headers.join('\r\n') + '\r\n\r\n' + body,
      encoding: 'utf8', stdio: ['pipe','pipe','pipe'], timeout: 5000
    });
    const separator = result.indexOf('\r\n\r\n');
    return [Number(result.split(' ')[1]), result.slice(separator + 4)];
  }

  try {
    let ready = false;
    for (let tries = 0; tries < 40 && !ready; tries++) {
      try { ready = rest('GET', '/edicoes?select=id&limit=1')[0] === 200; } catch {}
      if (!ready) await setTimeout(250);
    }
    assert.equal(ready, true, 'PostgREST local indisponível');

    db(ed(33, 1), 21);
    const [visible, rows] = rest('GET', '/edicoes?select=id&id=eq.' + id(33));
    assert.equal(visible, 200);
    assert.deepEqual(JSON.parse(rows), []);
    assert.equal(rest('POST','/rpc/cn_comercial_decidir_inscricao',
      { p_inscricao: id(2501), p_decisao: 'confirmada' }, 21)[0], 403);
    const [status, error] = rest('POST','/inscricoes',
      { id: id(2510), edicao_id: id(31), dono: id(80), status: 'confirmada' }, 26);
    assert.equal(status, 400);
    assert.equal(JSON.parse(error).code, 'P0001');
    assert.equal(countMoves(31, "m.chave like 'confirmacao:%'"), '1');
    assert.equal(db(`select count(*) from public.inscricoes where id=${sqlId(2510)};`), '0');
    const [patched] = rest('PATCH','/inscricoes?id=eq.' + id(2501), { status: 'confirmada' }, 26);
    assert.equal(patched, 400);
  } finally {
    execFileSync('docker', ['rm','-f',api], { stdio: 'ignore' });
  }
});

test('cancelamento de assinatura desliga renovação local e preserva a primeira solicitação', () => {
  for (const [org, auto, state, payment] of [[7, true, 'ativa', 'cartao'], [8, false, 'inadimplente', 'pix'], [9, false, 'pendente', 'pix']]) {
    db(`insert into cn_comercial.homologacao values (${sqlId(org)},true,true);
      insert into cn_comercial.assinaturas(organizacao_id,estado,forma_pagamento,renovacao_automatica)
      values (${sqlId(org)},'${state}','${payment}',${auto});`);
    const cancel = `select public.cn_comercial_cancelar(${sqlId(org)});`;
    assert.equal(db(cancel, org + 20), state === 'pendente' ? 'f' : 't');
    const stamp = db(`select cancelamento_solicitado_em from cn_comercial.assinaturas where organizacao_id=${sqlId(org)};`);
    assert.equal(!!stamp, state !== 'pendente');
    assert.equal(db(cancel, org + 20), 'f');
    assert.equal(db(`select cancelamento_solicitado_em from cn_comercial.assinaturas where organizacao_id=${sqlId(org)};`), stamp);
  }
  assert.equal(db("select count(*) from cn_comercial.assinaturas where renovacao_automatica;"), '0');
});

test('produtos inativos, preços e habilitações seguem o fluxo exclusivo de teste', () => {
  const order = (org, price) => `select public.cn_comercial_novo_pedido(${sqlId(org)},'avulso','cartao',${sqlId(2600)},${price});`;
  assert.equal(db("select count(*) from cn_comercial.catalogo where ativo;"), '0');
  rejected(order(1, 2990), 21, '42501');
  rejected(order(7, 1), 27, '22023');
  rejected(order(7, 2990), 28, '42501');
  assert.equal(JSON.parse(db(order(7, 2990), 27)).valor_centavos, 2990);
  assert.equal(db('select count(*) from cn_comercial.pagamentos;'), '0');
});

function setupMap(edition, org, map, spots) {
  const slots = spots.map(([spot, size, onlySmall = false]) =>
    `insert into public.mapa_vagas values (${sqlId(spot)},${sqlId(map)},'${size}',${onlySmall});`).join('\n');
  db(`insert into public.mapas(id) values (${sqlId(map)});${slots}`);
  db(ed(edition, org, { open: true }) +
    `update public.edicoes set mapa_id=${sqlId(map)} where id=${sqlId(edition)};`, org+20);
}

const assign = (edition, spot, registration, previous) =>
  `select public.cn_vaga_organizar(${sqlId(edition)},${sqlId(spot)},
    ${registration ? sqlId(registration) : 'null'},${previous ? sqlId(previous) : 'null'});`;
const choose = (registration, spot) => `select public.escolher_vaga(${sqlId(registration)},${sqlId(spot)});`;
const regStatus = (registration) => db(`select status from public.inscricoes where id=${sqlId(registration)};`);
const regSpot = (registration) => db(`select vaga_id from public.inscricoes where id=${sqlId(registration)};`);

test('último espaço físico também é serializado quando há 100 créditos comerciais', async () => {
  db(ed(40, 10, { open: true, capacity: 1 }), 30);
  db(ins(3101, 40) + ins(3102, 40), 30);
  await withPendingDecision(3101, 30, () => rejected(decide(3102), 30, '55P03'));
  rejected(decide(3102), 30, 'P0001');
  assert.equal(regStatus(3101), 'confirmada');
  assert.equal(regStatus(3102), 'recebida');
  assert.equal(countMoves(40, "m.chave like 'confirmacao:%'"), '1');
});

test('limites de tamanho, categoria, dias combinados e espaço único', () => {
  setupMap(41, 11, 71, [[7101,'2m'],[7102,'3m'],[7103,'3m'],[7104,'2m']]);
  db(`update public.edicoes set max_3m=1,total_espacos=3,data_fim=data+1,
    permite_dia_unico=true,dia_unico_liberado=data+1,vagas_dia_unico=1 where id=${sqlId(41)};`,31);
  db(`insert into public.edicao_cotas values (${sqlId(41)},'arte',1);`,31);
  db(ins(3201, 41)+ins(3202, 41)+ins(3203, 41)+ins(3204, 41)+ins(3205, 41),31);
  db(`update public.inscricoes set tamanho='3m' where id in (${sqlId(3201)},${sqlId(3202)});
    update public.inscricoes set categoria='arte' where id in (${sqlId(3201)},${sqlId(3203)});
    update public.inscricoes set tamanho='unico',dia_unico=${today}+11 where id=${sqlId(3204)};`,31);
  rejected(`update public.inscricoes set dia_unico=${today}+11 where id=${sqlId(3205)};`,31,'P0001');
  rejected(`update public.inscricoes set dias_combinados=array[${today}+11] where id=${sqlId(3205)};`,31,'P0001');
  rejected(`update public.inscricoes set dias_combinados=array[${today}+12] where id=${sqlId(3205)};`,31,'22023');
  db(decide(3201),31);
  rejected(decide(3202),31,'P0001');
  rejected(decide(3203),31,'P0001');
  db(decide(3204)+assign(41,7101,3204),31);
  assert.equal(regSpot(3204),id(7101));
  db(decide(3205),31);
  db(ins(3206,41),31);
  rejected(decide(3206),31,'P0001');
});

test('vaga compartilhada conta uma posição física e duas participações comerciais', () => {
  setupMap(42, 12, 72, [[7201,'2m'],[7202,'2m']]);
  db(ins(3301,42,{status:'confirmada'})+ins(3302,42,{status:'confirmada'})+ins(3303,42),32);
  db(assign(42,7201,3301),32);
  db(`update public.inscricoes set divide_com=${sqlId(3301)} where id=${sqlId(3302)};`,32);
  db(decide(3303),32);
  assert.equal(countMoves(42,"m.chave like 'confirmacao:%'"),'3');
  rejected(assign(42,7202,3302),32,'22023');
  rejected(`update public.inscricoes set divide_com=${sqlId(3301)} where id=${sqlId(3303)};`,32,'22023');
  rejected(`update public.inscricoes set divide_com=null where id=${sqlId(3302)};`,32,'P0001');
  db(decide(3301,'convidar'),32);
  assert.equal(regSpot(3301),'');
  assert.equal(db(`select count(*) from public.vagas_ocupadas where edicao_id=${sqlId(42)};`),'0');
  db(decide(3301),32);
  assert.equal(countMoves(42,"m.operacao='devolucao'"),'1');
});

test('autoatendimento mantém pagamento, prazo, mapa e tamanho; atribuição e troca são atômicas', () => {
  setupMap(43,13,73,[[7301,'2m'],[7302,'3m'],[7303,'3m',true]]);
  db(ins(3401,43)+ins(3402,43),33);
  db(`update public.inscricoes set tamanho='3m' where id=${sqlId(3402)};`+decide(3401)+decide(3402),33);
  rejected(`update public.inscricoes set vaga_id=${sqlId(7301)} where id=${sqlId(3401)};`,33,'42501');
  rejected(assign(43,7301,3401),80,'42501');
  rejected(choose(3401,7301),80,'P0001');
  db(`update public.inscricoes set pago=true where id=${sqlId(3401)};`);
  rejected(choose(3401,7201),80,'P0001');
  rejected(choose(3401,7302),80,'P0001');
  db(`update public.edicoes set prazo_escolha_vaga=now()-interval '1 day' where id=${sqlId(43)};`,33);
  rejected(choose(3401,7301),80,'P0001');
  db(`update public.edicoes set prazo_escolha_vaga=now()+interval '1 day' where id=${sqlId(43)};`,33);
  db(choose(3401,7301),80);
  db(assign(43,7302,3402),33);
  rejected(assign(43,7301,3402,3401),33,'22023');
  assert.equal(regSpot(3401),id(7301));
  assert.equal(regSpot(3402),id(7302));
  rejected(`insert into public.edicao_vagas_bloqueadas values (${sqlId(43)},${sqlId(7301)});`,33,'22023');
  rejected(assign(43,7303,3402),33,'22023');
  rejected(assign(43,7301,null),33,'40001');
});

test('reversão verificada e cancelamento liberam a vaga e preservam a inscrição', () => {
  db(`insert into public.mp_checkout_inscricoes
    (referencia,inscricao_id,organizacao_id,preferencia_id,vendedor_id,total_centavos,situacao,pagamento_id,aprovado_em)
    values (${sqlId(4401)},${sqlId(3401)},${sqlId(13)},'preferencia','1234',900,'confirmado','5678',now());`);
  const reverse = (payment) => `set role service_role; select public.mp_registrar_pagamento_inscricao(
    ${sqlId(4401)},'${payment}','1234',900,'BRL',true,'refunded');`;
  db(reverse('9999'));
  assert.equal(regSpot(3401),id(7301));
  assert.equal(db(reverse('5678')),'revisao');
  assert.equal(db(reverse('5678')),'revisao');
  assert.equal(regSpot(3401),'');
  assert.equal(regStatus(3401),'confirmada');
  assert.equal(countMoves(43,"m.operacao='devolucao'"),'0');
  rejected(assign(43,7301,3401),33,'22023');
  rejected(choose(3401,7301),80,'P0001');
  db(cancellation(43),33);
  assert.equal(regSpot(3402),'');
  assert.equal(db(`select count(*) from public.vagas_ocupadas where edicao_id=${sqlId(43)};`),'0');
});

test('vinculação preserva a chegada e não confirma duas vezes a mesma marca', () => {
  db(ed(44,14,{open:true}),34);
  db(`insert into public.segmentos values ('arte',false);
    insert into public.marcas values (${sqlId(710)},'Marca de teste',${sqlId(80)},'arte');
    insert into public.pre_inscricoes (id,edicao_id,nome,tamanho,criado_em)
    values (${sqlId(4501)},${sqlId(44)},'Marca de teste','2m',now()-interval '2 days'),
           (${sqlId(4502)},${sqlId(44)},'Marca de teste','2m',now()-interval '1 day');
    insert into public.inscricoes (id,edicao_id,marca_id,dono) values
    (${sqlId(3501)},${sqlId(44)},${sqlId(710)},${sqlId(80)});`);
  const bind = (pre) => `select public.vincular_pre(${sqlId(pre)},${sqlId(710)});`;
  assert.equal(db(bind(4501),34),id(3501));
  assert.equal(db(bind(4501),34),id(3501));
  rejected(bind(4502),34,'23505');
  assert.equal(regStatus(3501),'confirmada');
  assert.equal(countMoves(44,"m.chave like 'confirmacao:%'"),'1');
  assert.equal(db(`select (i.criado_em=p.criado_em)::int from public.inscricoes i join public.pre_inscricoes p
    on i.id=p.inscricao_id where i.id=${sqlId(3501)};`),'1');
  rejected(`update public.inscricoes set criado_em=now()-interval '1 month' where id=${sqlId(3501)};`,34,'42501');
});

test('inscrição pública e troca de dia respeitam o mesmo limite de vagas avulsas', () => {
  db(ed(45,15,{open:true}),35);
  db(`update public.edicoes set data_fim=data+1,permite_dia_unico=true,
    dia_unico_liberado=data+1,vagas_dia_unico=1 where id=${sqlId(45)};`,35);
  db(`insert into public.marcas (id,nome,dono,segmento,logo_url) values
    (${sqlId(711)},'Marca de teste 1',${sqlId(81)},'arte','https://example.test/logo'),
    (${sqlId(712)},'Marca de teste 2',${sqlId(82)},'arte','https://example.test/logo');`);
  const enroll = (day) => `select public.inscrever(p_edicao=>${sqlId(45)},p_tamanho=>'2m',
    p_ciente=>true,p_dia=>${day});`;
  const previous = db(enroll(today+'+11'),81);
  assert.match(previous,/^[0-9a-f-]{36}$/);
  rejected(enroll(today+'+11'),82,'P0001');
  const next = db(enroll('null'),82);
  rejected(`select public.trocar_dia('${next}',${today}+11);`,82,'P0001');
  db(`select public.trocar_dia('${previous}',null);`,81);
  db(`select public.trocar_dia('${next}',${today}+11);`,82);
  const count = db(`select public.disponibilidade_tamanhos(${sqlId(45)})->>'usadas_dia';`,0);
  assert.equal(count,'1');
});

test('disponibilidade pública exclui vagas revertidas, edições canceladas e rascunhos privados', () => {
  assert.equal(db(`select public.disponibilidade_tamanhos(${sqlId(33)}) is null;`,0),'t');
  assert.equal(db(`select public.disponibilidade_tamanhos(${sqlId(43)})->>'conf2';`,0),'0');
  assert.equal(db(`select public.disponibilidade_tamanhos(${sqlId(43)})->>'conf3';`,0),'0');
});

test('publicação explícita exige capacidade e confirmação, mantendo as inscrições fechadas', () => {
  db(`insert into public.organizacoes values (${sqlId(16)},'ativa');
    insert into public.membros_organizacao values (${sqlId(16)},${sqlId(36)},'dona',false);`);
  db(ed(160, 16), 36);
  const preview = (number, uid=36) => JSON.parse(db(`select public.cn_comercial_publicar_edicao(${sqlId(number)});`, uid));
  const publish = (number, confirmation) => `select public.cn_comercial_publicar_edicao(${sqlId(number)},'${JSON.stringify(confirmation)}'::jsonb);`;
  rejected(`select public.cn_comercial_publicar_edicao(${sqlId(160)});`, 37, '42501');
  rejected(`select public.cn_comercial_publicar_edicao(${sqlId(160)});`, 36, '22023');
  db(`update public.edicoes set total_espacos=50 where id=${sqlId(160)};`,36);
  const oferta = preview(160);
  assert.deepEqual(oferta.previa, {origem:'experimental',edicoes:1,capacidade:50,expositores:100});
  assert.equal(countMoves(160), '0');
  assert.equal(db(`select count(*) from public.edicoes where id=${sqlId(160)};`,0),'0');
  rejected(publish(160,{...oferta.previa,capacidade:51}),36,'22023');
  assert.equal(countMoves(160),'0');
  assert.ok(JSON.parse(db(publish(160,oferta.previa),36)).publicada_em);
  assert.equal(db(`select inscricoes_abertas,abre_inscricoes_em is null from public.edicoes where id=${sqlId(160)};`,0),'f|t');
  db(publish(160,oferta.previa),36);
  assert.equal(countMoves(160,"m.chave like 'publicacao:%'"),'1');

  db(ed(161,16,{capacity:50}),36);
  db(credit(16,'edicao',1)+credit(16,'expositor',49,'reserva'));
  rejected(`select public.cn_comercial_publicar_edicao(${sqlId(161)});`,36,'P0001');
  db(credit(16,'expositor',1,'complemento'));
  const comprada=preview(161);
  assert.deepEqual(comprada.previa,{origem:'saldo',edicoes:1,capacidade:50,expositores:50});
  assert.equal(balance(16,'expositor'),'50');
  const publicada=JSON.parse(db(publish(161,comprada.previa),36));
  assert.deepEqual(publicada.saldos.map(s=>s.livre),[0,0]);
  assert.equal(balance(16,'expositor'),'0');
});

test('cancelamento individual preserva histórico, vaga, reservas e devolução financeira', () => {
  const org=17, owner=37, edition=170, freeEdition=171, otherEdition=172;
  const cancel=(registration, mode, amount) =>
    `select public.cn_cancelar_inscricao_individual(${sqlId(registration)},'Motivo de homologação','${mode}',${amount});`;
  const preview=(registration, uid) =>
    JSON.parse(db(`select public.cn_cancelar_inscricao_individual(${sqlId(registration)});`,uid));
  db(`insert into public.organizacoes values (${sqlId(org)},'ativa');
    insert into public.membros_organizacao(organizacao_id,user_id,papel,pode_editar_dados,pode_financas) values
    (${sqlId(org)},${sqlId(owner)},'dona',true,true),(${sqlId(org)},${sqlId(72)},'equipe',true,false);
    ${credit(org,'edicao',2)} ${credit(org,'expositor',30)}`);
  db(ed(edition,org,{open:true,capacity:10}),owner);
  db(ed(freeEdition,org,{open:true,capacity:5}),owner);
  db(ed(otherEdition,org,{open:true,capacity:5}),owner);
  db(`update public.edicoes set gratuita=true where id=${sqlId(freeEdition)};
    insert into public.mapas(id) values (${sqlId(17000)});
    insert into public.mapa_vagas
      select replace(${sqlId(17001)},'017001',lpad(generate_series(17001,17010)::text,6,'0'))::uuid,${sqlId(17000)},'2m',false;
    update public.edicoes set mapa_id=${sqlId(17000)} where id=${sqlId(edition)};
    update public.edicoes set preco_2m=100 where id in (${sqlId(edition)},${sqlId(otherEdition)});
    ${ins(1701,edition)} ${ins(1702,edition)} ${ins(1703,edition)}
    ${ins(1704,edition)} ${ins(1711,freeEdition)} ${ins(1705,edition)}`);
  for(const i of [1701,1702,1703,1704,1705,1711])db(decide(i),owner);
  db(`update public.inscricoes set isento=true where id=${sqlId(1701)};
      update public.inscricoes set pago_sinal=true,valor_pago=50 where id=${sqlId(1702)};
      update public.inscricoes set pago=true,valor_pago=100 where id in (${sqlId(1703)},${sqlId(1704)},${sqlId(1705)});
      insert into public.mp_checkout_inscricoes(referencia,inscricao_id,organizacao_id,pagamento_id,situacao)
        values (${sqlId(17040)},${sqlId(1704)},${sqlId(org)},'teste-1704','confirmado');
      insert into public.mp_checkout_inscricoes(referencia,inscricao_id,organizacao_id,pagamento_id,situacao)
        values (${sqlId(17050)},${sqlId(1705)},${sqlId(org)},'teste-1705','pendente');`);
  db(assign(edition,17001,1701),owner);
  db(`update public.inscricoes set divide_com=${sqlId(1701)} where id=${sqlId(1705)};`,owner);
  assert.equal(regSpot(1701),id(17001));
  rejected(cancel(1701,'nada',0),80,'42501');
  rejected(cancel(1701,'nada',0),0,'42501');
  rejected(cancel(1702,'reembolso',50),72,'42501');
  rejected(cancel(1702,'reembolso',100),owner,'22023');
  rejected(cancel(1705,'provedor',100),owner,'22023');
  rejected(`update public.inscricoes set status='cancelada',cancelamento_individual_em=now() where id=${sqlId(1701)};`,owner,'42501');
  assert.deepEqual(preview(1701,72),{valor:0,modos:['nada']});
  assert.deepEqual(preview(1702,owner),{valor:50,modos:['reembolso','credito']});
  assert.equal(JSON.parse(db(cancel(1701,'nada',0),72)).credito_comercial_devolvido,true);
  assert.equal(regSpot(1701),'');
  assert.equal(db(`select count(*) from public.vagas_ocupadas where edicao_id=${sqlId(edition)};`),'0');
  assert.equal(db(`select count(*) from public.inscricoes where id=${sqlId(1705)} and status='confirmada' and divide_com is null;`),'1');
  assert.deepEqual(JSON.parse(db(cancel(1701,'nada',0),72)),{cancelada:true});
  rejected(decide(1701),owner,'42501');
  rejected(`delete from public.inscricoes where id=${sqlId(1701)};`,owner,'42501');
  db(cancel(1711,'nada',0),owner);
  db(cancel(1702,'reembolso',50),owner);
  rejected(`select public.escolher_cancelamento(${sqlId(1702)},'credito');`,80,'P0001');
  db(`select public.escolher_cancelamento(${sqlId(1702)},'reembolso','pix@example.test','Titular de teste');`,80);
  db(`select public.marcar_reembolsado(${sqlId(1702)},true);`,owner);
  rejected(`select public.escolher_cancelamento(${sqlId(1702)},'reembolso','troca@example.test','Titular de teste');`,80,'P0001');
  db(`insert into public.marcas(id,nome,dono) values (${sqlId(17003)},'Marca fictícia',${sqlId(80)});
    update public.inscricoes set marca_id=${sqlId(17003)} where id=${sqlId(1703)};
    insert into public.inscricoes(id,edicao_id,dono,marca_id) values (${sqlId(1721)},${sqlId(otherEdition)},${sqlId(80)},${sqlId(17003)});`);
  db(cancel(1703,'credito',100),owner);
  db(decide(1721),owner);
  db(`select public.aplicar_creditos_marca(${sqlId(17003)});`);
  assert.equal(db(`select credito_usado from public.inscricoes where id=${sqlId(1721)};`),'100.00');
  assert.equal(db(`select status||':'||cancel_escolha||':'||cancel_valor from public.inscricoes where id=${sqlId(1703)};`),'cancelada:credito:100.00');
  assert.deepEqual(preview(1704,owner),{valor:100,modos:['provedor']});
  db(cancel(1704,'provedor',100),owner);
  db(`update public.mp_checkout_inscricoes set reversao_status='refunded',reversao_em=now() where referencia=${sqlId(17040)};`);
  assert.equal(db(`select status||':'||provedor_referencia from public.reembolso_controle where inscricao_id=${sqlId(1704)};`),'confirmado_provedor:teste-1704');
  assert.equal(db(`select count(*) from cn_notificacoes.fila where evento->>'inscricao_id'=${sqlId(1701)}::text;`),'1');
  assert.equal(db(`select user_id from public.push_destinatarios('inscricao_cancelada',${sqlId(1701)},${sqlId(edition)});`),id(80));
  assert.equal(countMoves(edition,`m.chave = 'devolucao:' || ${sqlId(1701)}::text`),'1');
});

test('cancelamento antes do evento libera a reserva devolvida sem estornar a publicação usada', () => {
  const org = 18, owner = 38, paid = 180, pristine = 181, active = 182;
  db(`insert into public.organizacoes values (${sqlId(org)},'ativa');
    insert into public.membros_organizacao(organizacao_id,user_id,papel,pode_editar_dados,pode_financas)
      values (${sqlId(org)},${sqlId(owner)},'dona',true,true);
    ${credit(org,'edicao',3)} ${credit(org,'expositor',50)}`);
  db(ed(183, org, {open:true, capacity:1}), owner); // Usa a publicação experimental.
  db(ed(paid, org, {open:true, capacity:10}), owner);
  db(ins(1801, paid));
  db(decide(1801), owner);
  db(`select public.cn_cancelar_inscricao_individual(${sqlId(1801)},'Cancelamento fictício','nada',0);`, owner);
  assert.equal(balance(org, 'expositor'), '40');
  assert.equal(countMoves(paid, "m.operacao='devolucao'"), '1');

  db(cancellation(paid), owner);
  assert.equal(balance(org, 'expositor'), '50');
  assert.equal(balance(org, 'edicao'), '2');
  assert.equal(countMoves(paid, "m.operacao='liberacao' and r.tipo='expositor' and m.quantidade=10"), '1');
  assert.equal(countMoves(paid, "m.operacao='liberacao' and r.tipo='edicao'"), '0');
  assert.equal(regStatus(1801), 'cancelada');
  assert.equal(db(`select cn_comercial.liberar_edicao_cancelada(${sqlId(org)},${sqlId(paid)});`), 'f');
  assert.equal(balance(org, 'expositor'), '50');
  rejected(`update public.edicoes set cancelada_em=null where id=${sqlId(paid)};`, owner, '22023');

  db(ed(pristine, org, {open:true, capacity:10}), owner);
  db(cancellation(pristine), owner);
  assert.equal(balance(org, 'expositor'), '50');
  assert.equal(balance(org, 'edicao'), '2');
  assert.equal(countMoves(pristine, "m.operacao='liberacao' and r.tipo='edicao'"), '1');

  db(ed(active, org, {open:true, capacity:10}), owner);
  db(ins(1821, active));
  db(decide(1821), owner);
  db(cancellation(active), owner);
  assert.equal(balance(org, 'expositor'), '40');
  assert.equal(countMoves(active, "m.operacao='liberacao'"), '0');
});
