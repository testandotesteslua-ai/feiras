const SUPABASE_URL='https://guiieswqphjixidbtzvs.supabase.co';
const SUPABASE_KEY='sb_publishable_BMKDottWt_NP_8qaUV_X5Q_9qEhMREi';

const app = document.querySelector("#comercial");
const moeda = new Intl.NumberFormat("pt-BR", { style:"currency", currency:"BRL" });
const calendario = new Intl.DateTimeFormat("pt-BR", { dateStyle:"short", timeZone:"America/Sao_Paulo" });
const valor = (centavos) => moeda.format(centavos / 100);
const dataLocal = (data) => data ? calendario.format(new Date(data)) : "—";
const status = { aberto:"Aguardando pagamento", pago:"Pago", revisao:"Em revisão",
  ativa:"Ativa", inadimplente:"Em regularização", cancelada:"Cancelada", encerrada:"Encerrada", pendente:"Pendente" };
const escapar = (entrada) => String(entrada ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);

// Compartilha as duas opções de persistência de sessão do app principal.
const storage = {
  getItem(k) { return localStorage.getItem(k) ?? sessionStorage.getItem(k); },
  setItem(k,v) {
    const lembrar = localStorage.getItem("pf-lembrar") !== "0";
    (lembrar ? localStorage : sessionStorage).setItem(k,v);
    (lembrar ? sessionStorage : localStorage).removeItem(k);
  },
  removeItem(k) { localStorage.removeItem(k); sessionStorage.removeItem(k); },
};
const sb = globalThis.supabase?.createClient(SUPABASE_URL,SUPABASE_KEY,{
  auth:{storage,persistSession:true,detectSessionInUrl:false}
});
const estado = { acesso:null, org:null, modo:"org", gestao:null, cotacao:null, catalogo:[], versao:0 };
const pedidosEmAndamento = new Map();
let versaoTela = 0;

async function rpc(nome,args) {
  const { data,error } = await sb.rpc(nome,args);
  if (error) throw error;
  return data;
}

function alerta(texto) {
  return `<p class="cn-comercial-alerta">${escapar(texto)}</p>`;
}

function tabela(pedidos,admin=false) {
  if (!pedidos.length) return "<p>Nenhum pedido comercial registrado.</p>";
  return `<div class="cn-comercial-tabela" tabindex="0" role="region" aria-label="Histórico de pedidos">
    <table><thead><tr>${admin ? "<th>Organização</th>" : ""}<th>Oferta</th><th>Data</th><th>Forma</th><th>Valor</th><th>Situação</th>${admin ? "<th>Conciliação</th>" : ""}</tr></thead>
    <tbody>${pedidos.map((p)=>`<tr>${admin ? `<td>${escapar(p.organizacao)}</td>` : ""}
      <td>${escapar(p.oferta ?? p.nome)}</td><td>${dataLocal(p.criado_em)}</td>
      <td>${p.meio === "pix" ? "Pix" : "Cartão"}</td><td>${valor(p.valor_centavos)}</td>
      <td>${escapar(status[p.estado] ?? p.estado)}</td>${admin ? `<td><button type="button" data-conciliar="${escapar(p.id)}">Consultar Mercado Pago</button></td>` : ""}</tr>`).join("")}</tbody></table></div>`;
}

function organizacoes() {
  return `<label>Organização<select id="cn-org">${estado.acesso.organizacoes.map((o)=>
    `<option value="${escapar(o.id)}" ${o.id === estado.org ? "selected" : ""}>${escapar(o.nome)}</option>`).join("")}</select></label>`;
}

function cardOferta(o,g) {
  const exp = o.modalidade === "experimental";
  const mensal = o.modalidade === "mensal";
  const detalhes = [
    o.edicoes ? `${o.edicoes} ${o.edicoes === 1 ? "edição" : "edições"}` : "",
    o.capacidade ? `${o.capacidade} confirmações` : "",
  ].filter(Boolean).join(" · ");
  const compra = g.compras_teste && !exp;
  return `<article class="cn-comercial-card"><h3>${escapar(o.nome)}</h3>
    <p class="cn-comercial-preco">${exp ? "Grátis" : valor(o.lancamento_centavos)}${mensal ? " / ciclo" : ""}</p>
    <p>${detalhes}</p><p class="cn-comercial-sub">${exp ? "Uma primeira edição por organização." : mensal
      ? "Ciclo mensal com capacidade compartilhada." : `Validade de ${o.validade_meses} meses.`}</p>
    ${!exp ? `<p class="cn-comercial-sub">Preço regular previsto ${valor(o.regular_centavos)}</p>` : ""}
    ${compra ? `<button type="button" class="cn-comercial-acao" data-oferta="${escapar(o.codigo)}">${mensal && g.assinatura ? "Selecionar próximo ciclo" : "Selecionar oferta"}</button>` : ""}
    </article>`;
}

function resumo(g) {
  const a = g.assinatura;
  const ciclo = a?.fim ? dataLocal(a.fim) : null;
  const fim = Date.parse(a?.fim);
  const dias = Math.ceil((fim - Date.now()) / 86400000);
  const recado = a?.fim && !a.cancelamento_solicitado_em && dias >= -7 && dias <= 7
    ? alerta(dias > 0 ? `Seu ciclo termina em ${dias} ${dias === 1 ? "dia" : "dias"}.`
      : "O ciclo terminou. A renovação depende de um novo pagamento confirmado.") : "";
  const plano = estado.catalogo.find((o)=>o.codigo===a?.plano)?.nome;
  return `<section aria-labelledby="cn-saldo"><h2 id="cn-saldo">Saldo e assinatura</h2>
  <div class="cn-comercial-grade">
  ${g.saldos.map((s)=>`<article class="cn-comercial-card"><h3>${s.tipo === "edicao" ? "Edições" : "Confirmações"}</h3>
    <dl><dt>Saldo livre</dt><dd>${s.livre}</dd><dt>Reservado disponível</dt><dd>${s.reservado}</dd>
    <dt>Próximo vencimento</dt><dd>${dataLocal(s.proximo_vencimento)}</dd></dl></article>`).join("")}
  <article class="cn-comercial-card"><h3>${escapar(plano ?? "Assinatura")}</h3>
    <p>${a ? escapar(status[a.estado] ?? a.estado) : "Sem assinatura comercial"}</p>
    ${ciclo ? `<p>Benefícios pagos até ${ciclo}.</p>` : ""}
    ${a?.cancelamento_solicitado_em ? "<p>Cancelamento solicitado.</p>" : ""}
    ${g.fundador ? `<p>Cliente Fundador · vaga ${g.fundador.vaga}/15</p>` : ""}
    ${g.compras_teste && a && ["ativa","inadimplente"].includes(a.estado) && !a.cancelamento_solicitado_em
      ? '<button id="cn-cancelar" type="button">Cancelar renovação</button>' : ""}</article></div>
  ${recado}
  ${g.avisos_capacidade.map((a)=>{
    const percent = Math.floor(100 * a.utilizado / a.reservado);
    const limiar = percent >= 100 ? 100 : percent >= 90 ? 90 : 80;
    return alerta(`${a.titulo || "Edição"} · ${limiar}% da capacidade reservada atingida (${a.utilizado} de ${a.reservado}).`);
  }).join("")}</section>`;
}

function distribuicao(dados) {
  if (!dados.length) return "<p>Nenhuma edição com capacidade reservada.</p>";
  return `<div class="cn-comercial-grade">${dados.map((e)=>`<article class="cn-comercial-card">
    <h3>${escapar(e.titulo || "Edição")}</h3>
    <dl><dt>Capacidade reservada</dt><dd>${e.reservado}</dd>
    <dt>Disponível para confirmações</dt><dd>${e.disponivel}</dd></dl>
    </article>`).join("")}</div>`;
}

function telaOrganizadora(g, edicoes) {
  const ofertas = estado.catalogo;
  const pacotes = ofertas.filter((o)=>o.modalidade === "pacote");
  const planos = ofertas.filter((o)=>o.modalidade !== "pacote");
  return `<div class="cn-comercial-cabecalho"><h1>Planos e créditos</h1>${organizacoes()}</div>
    ${alerta(g.compras_teste ? "Compras em ambiente de teste. Use somente contas de teste do Mercado Pago." : "Prévia de homologação. As compras estão desativadas.")}
    ${resumo(g)}
    <section aria-labelledby="cn-distribuicao"><h2 id="cn-distribuicao">Capacidade por edição</h2>${distribuicao(edicoes)}</section>
    <section aria-labelledby="cn-planos"><h2 id="cn-planos">Planos</h2>
      <p class="cn-comercial-sub">Valores de lançamento em validação. A capacidade pode ser distribuída entre as edições.</p>
      <div class="cn-comercial-grade">${planos.map((o)=>cardOferta(o,g)).join("")}</div>
    </section>
    <section class="cn-comercial-card" aria-labelledby="cn-personalizar"><h2 id="cn-personalizar">Simular um plano mensal</h2>
      <form id="cn-simular" class="cn-comercial-campos">
        <label>Edições<input name="edicoes" type="number" value="3" min="1" max="20" required></label>
        <label>Confirmações<input name="capacidade" type="number" value="150" min="25" max="1000" step="25" required></label>
        <button type="submit">Calcular preço</button>
      </form>
      <p id="cn-cotacao" aria-live="polite"></p>
    </section>
    <section aria-labelledby="cn-pacotes"><h2 id="cn-pacotes">Pacotes adicionais</h2>
      <div class="cn-comercial-grade">${pacotes.map((o)=>cardOferta(o,g)).join("")}</div></section>
    <section id="cn-pedido" class="cn-comercial-card" hidden aria-labelledby="cn-pedido-titulo"></section>
    <section aria-labelledby="cn-historico"><h2 id="cn-historico">Histórico comercial</h2>${tabela(g.pedidos)}</section>`;
}

function telaAdmin(r) {
  return `<h1>Financeiro comercial</h1>
    ${alerta("Homologação. Os valores abaixo correspondem a pedidos de teste.")}
    <section class="cn-comercial-grade" aria-label="Indicadores comerciais">
      <article class="cn-comercial-card"><h2>Receita em teste</h2><p class="cn-comercial-preco">${valor(r.receita_teste_centavos)}</p></article>
      <article class="cn-comercial-card"><h2>Ciclos vigentes</h2><p>${r.assinaturas_com_ciclo_vigente}</p></article>
      <article class="cn-comercial-card"><h2>Cliente Fundador</h2><p>${r.vagas_fundador_usadas} de 15 vagas históricas</p></article>
      <article class="cn-comercial-card"><h2>Pedidos em revisão</h2><p>${r.pedidos_em_revisao}</p></article>
    </section>
    <section><h2>Pedidos recentes</h2>${tabela(r.pedidos,true)}</section>`;
}

async function desenhar() {
  const desenho = ++versaoTela;
  const org = estado.org;
  app.setAttribute("aria-busy","true");
  try {
    const navegacao = estado.acesso.admin && estado.acesso.organizacoes.length
      ? `<div class="cn-comercial-campos" aria-label="Painéis"><button type="button" data-modo="org" aria-pressed="${estado.modo==="org"}">Organização</button>
        <button type="button" data-modo="admin" aria-pressed="${estado.modo==="admin"}">Administração</button></div>` : "";
    if (estado.modo === "admin") {
      const dados = await rpc("cn_comercial_financeiro");
      if (desenho !== versaoTela) return;
      app.innerHTML = navegacao + telaAdmin(dados);
    } else if (org) {
      const [catalogo,gestao,edicoes] = await Promise.all([
        rpc("cn_comercial_catalogo"),rpc("cn_comercial_gestao",{p_org:org}),
        rpc("cn_comercial_distribuicao",{p_org:org}),
      ]);
      if (desenho !== versaoTela) return;
      estado.cotacao = null;
      estado.catalogo = catalogo.ofertas;
      estado.versao = catalogo.versao_precificacao;
      estado.gestao = gestao;
      app.innerHTML = navegacao + telaOrganizadora(gestao,edicoes);
    } else {
      app.innerHTML = "<h1>Planos e créditos</h1><p>Sua conta ainda não está incluída na homologação comercial.</p>";
    }
    const parametros = new URLSearchParams(location.search);
    if (parametros.has("collection_status") || parametros.has("status")) {
      history.replaceState(null,"",location.pathname);
      app.insertAdjacentHTML("afterbegin",alerta("Retorno do Mercado Pago recebido. Consulte o histórico para acompanhar a confirmação do pedido."));
    }
    app.insertAdjacentHTML("beforeend",'<p class="cn-comercial-erro" id="cn-erro" role="status" tabindex="-1"></p>');
  } finally {
    if (desenho === versaoTela) app.setAttribute("aria-busy","false");
  }
}

function mostrarErro(texto) {
  const erro = document.querySelector("#cn-erro");
  if (erro) { erro.textContent = texto; erro.focus(); }
  else {
    app.innerHTML = `<h1>Planos e créditos</h1>${alerta(texto)}<p><a href="./">Voltar ao app</a></p>`;
  }
}

app.addEventListener("change",async (ev)=>{
  if (ev.target.id !== "cn-org") return;
  estado.org = ev.target.value;
  try { await desenhar(); } catch { mostrarErro("Não foi possível carregar os dados comerciais."); }
});

app.addEventListener("click",async (ev)=>{
  const botao = ev.target.closest("button");
  if (!botao || app.getAttribute("aria-busy") === "true") return;
  if (botao.dataset.modo) {
    estado.modo = botao.dataset.modo;
    try { await desenhar(); } catch { mostrarErro("Não foi possível carregar o painel."); }
  } else if (botao.dataset.conciliar) {
    botao.disabled = true;
    try {
      const {data,error} = await sb.functions.invoke("comercial-mercado-pago-teste/conciliar",{
        body:{pedido:botao.dataset.conciliar},
      });
      if (error) throw error;
      await desenhar();
      mostrarErro(`Conciliação · ${data.encontrados} encontrados, ${data.processados} processados, ${data.falhas} falhas de consulta.`);
    } catch { mostrarErro("A conciliação de teste está indisponível para este pedido."); }
    finally { botao.disabled = false; }
  } else if (botao.dataset.oferta) {
    const o = botao.dataset.oferta === "personalizado" ? estado.cotacao
      : estado.catalogo.find((item)=>item.codigo===botao.dataset.oferta);
    if (!o) return;
    const destino = document.querySelector("#cn-pedido");
    destino.hidden = false;
    destino.innerHTML = `<h2 id="cn-pedido-titulo" tabindex="-1">Pedido de teste · ${escapar(o.nome)}</h2>
    <p>Total ${valor(o.lancamento_centavos)}. ${o.codigo === "personalizado" ? `${o.edicoes} edições e ${o.capacidade} confirmações. ` : ""}${o.modalidade === "mensal"
      ? "Pagamento manual de um ciclo mensal. Quando há ciclo vigente, o plano selecionado se aplica ao próximo ciclo."
      : `Compra única com validade de ${o.validade_meses} meses.`}</p>
    <form id="cn-comprar" class="cn-comercial-campos" data-codigo="${escapar(o.codigo)}">
      <label>Forma de pagamento<select name="meio"><option value="pix">Pix</option><option value="cartao">Cartão de crédito</option></select></label>
      <button type="submit" class="cn-comercial-acao">Abrir Mercado Pago de teste</button>
    </form>`;
    destino.querySelector("h2").focus();
  } else if (botao.id === "cn-cancelar" && confirm("Solicitar cancelamento ao fim do ciclo pago?")) {
    botao.disabled = true;
    try {
      await rpc("cn_comercial_cancelar",{p_org:estado.org});
      await desenhar();
    } catch {
      mostrarErro("Não foi possível solicitar o cancelamento.");
      botao.disabled = false;
    }
  }
});

app.addEventListener("submit",async (ev)=>{
  const form = ev.target;
  if (!["cn-simular","cn-comprar"].includes(form.id)) return;
  ev.preventDefault();
  if (app.getAttribute("aria-busy") === "true" || !form.reportValidity()) return;
  const botao = form.querySelector("button");
  const dados = new FormData(form);
  botao.disabled = true;
  try {
    if (form.id === "cn-simular") {
      const edicoes = Number(dados.get("edicoes"));
      const capacidade = Number(dados.get("capacidade"));
      const r = await rpc("cn_comercial_simular",{p_edicoes:edicoes,p_capacidade:capacidade});
      if (!form.isConnected) return;
      estado.cotacao = { codigo:"personalizado", nome:"Personalizável", modalidade:"mensal",
        edicoes, capacidade, lancamento_centavos:r.preco_centavos };
      const alternativa = r.alternativa ? ` · plano equivalente ou mais amplo: ${r.alternativa.nome}, ${valor(r.alternativa.lancamento_centavos)}` : "";
      const saida = form.nextElementSibling;
      saida.textContent = `${valor(r.preco_centavos)} por ciclo${alternativa}. Simulação v${estado.versao}.`;
      const anterior = document.querySelector("#cn-selecionar-cotacao");
      anterior?.remove();
      if (estado.gestao.compras_teste) saida.insertAdjacentHTML("afterend",
        '<button id="cn-selecionar-cotacao" type="button" data-oferta="personalizado">Selecionar plano simulado</button>');
      const revisao = document.querySelector("#cn-comprar");
      if (revisao?.dataset.codigo === "personalizado") {
        revisao.closest("section").hidden = true;
        revisao.closest("section").replaceChildren();
      }
    } else {
      const meio = dados.get("meio");
      const codigo = form.dataset.codigo;
      const personalizado = codigo === "personalizado";
      const oferta = personalizado ? estado.cotacao : estado.catalogo.find((o)=>o.codigo===codigo);
      const chave = [estado.org,codigo,meio,oferta.lancamento_centavos,
        personalizado ? oferta.edicoes : "",personalizado ? oferta.capacidade : ""].join("/");
      if (!pedidosEmAndamento.has(chave)) pedidosEmAndamento.set(chave,crypto.randomUUID());
      const {data,error} = await sb.functions.invoke("comercial-mercado-pago-teste",{
        body:{organizacao:estado.org,codigo,meio,requisicao:pedidosEmAndamento.get(chave),
          valorEsperado:oferta.lancamento_centavos,
          edicoes:personalizado ? oferta.edicoes : null,capacidade:personalizado ? oferta.capacidade : null},
      });
      if (error) throw error;
      const url = new URL(data.url);
      if (url.protocol !== "https:" || !["sandbox.mercadopago.com","sandbox.mercadopago.com.br"].includes(url.hostname)) {
        throw Error("Endereço de pagamento inválido");
      }
      location.assign(url.href);
    }
  } catch {
    mostrarErro(form.id === "cn-simular" ? "Não foi possível calcular o preço." : "A cobrança de teste está indisponível ou o pedido aguarda revisão.");
  } finally { botao.disabled = false; }
});

async function iniciar() {
  try {
    if (!sb) throw Error("Serviço não carregado");
    const { data,error } = await sb.auth.getSession();
    if (error || !data.session) {
      app.innerHTML = '<h1>Planos e créditos</h1><p>Entre no Cola Nessa antes de abrir o painel comercial.</p><a href="./">Entrar no app</a>';
      return;
    }
    estado.acesso = await rpc("cn_comercial_acesso");
    estado.org = estado.acesso.organizacoes[0]?.id ?? null;
    estado.modo = estado.acesso.admin && !estado.org ? "admin" : "org";
    await desenhar();
  } catch { mostrarErro("Não foi possível carregar a homologação comercial."); }
  finally { app.setAttribute("aria-busy","false"); }
}
iniciar();
