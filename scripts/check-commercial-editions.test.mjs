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
  for (const name of historic) db(read('../supabase/historico-remoto/' + name));
  for (let org = 1; org <= 9; org++) {
    db(`insert into public.organizacoes values (${sqlId(org)},'${org === 5 ? 'pendente' : 'ativa'}');
      insert into public.membros_organizacao values (${sqlId(org)},${sqlId(org + 20)},'dona',false);`);
  }
  db(`insert into public.membros_organizacao values (${sqlId(1)},${sqlId(70)},'equipe',false),
    (${sqlId(1)},${sqlId(71)},'equipe',true);
    ${ed(10, 1, { open: true })}`);
  db(migration);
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

test('duas sessões disputam o último crédito sem aprovar duas inscrições', async () => {
  db(ed(30, 6, { open: true }), 26);
  db(credit(6, 'edicao', 1) + credit(6, 'expositor', 1));
  db(ed(31, 6, { open: true, capacity: 1 }), 26);
  db(ins(2500, 31) + ins(2501, 31), 26);

  const first = spawn('docker', psqlArgs(container), { stdio: ['pipe','pipe','pipe'] });
  const exited = once(first, 'close');
  let stderr = '';
  first.stderr.on('data', (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: first.stdout })[Symbol.asyncIterator]();
  try {
    first.stdin.write(`begin; ${role(26)} ${decide(2500)} select 'locked';\n`);
    for (let next = await lines.next(); next.value !== 'locked'; next = await lines.next()) {
      if (next.done) throw new Error(stderr || 'A primeira sessão não obteve a trava da edição');
    }
    rejected(decide(2501), 26, '55P03');
  } finally {
    first.stdin.end('commit;\n');
    const [exitCode] = await exited;
    assert.equal(exitCode, 0, stderr);
  }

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
