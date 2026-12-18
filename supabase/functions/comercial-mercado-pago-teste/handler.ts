const MP = "https://api.mercadopago.com";
const REFERENCE = "cn-comercial-teste:";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MP_ID = /^\d{1,24}$/;
const PROVEDOR = new Set(["sandbox.mercadopago.com", "sandbox.mercadopago.com.br"]);

class ErroHttp extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function responder(status: number, body: unknown, origin?: string) {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    headers.set("Vary", "Origin");
  }
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

function env(nome: string) {
  const valor = Deno.env.get(nome);
  if (!valor) throw new ErroHttp(503, "Homologação comercial indisponível");
  return valor;
}

async function rpc(nome: string, dados: object, jwt?: string) {
  const chave = env(jwt ? "SUPABASE_ANON_KEY" : "SUPABASE_SERVICE_ROLE_KEY");
  const resp = await fetch(env("SUPABASE_URL") + "/rest/v1/rpc/" + nome, {
    method: "POST", headers: { apikey: chave, Authorization: jwt ?? "Bearer " + chave,
      "Content-Type": "application/json" },
    body: JSON.stringify(dados), signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    if (jwt && [401, 403].includes(resp.status)) throw new ErroHttp(403, "Acesso restrito à homologação");
    if (jwt && resp.status === 400) throw new ErroHttp(409, "Oferta indisponível ou pedido já em andamento");
    throw new ErroHttp(502, "Operação comercial indisponível");
  }
  return await resp.json();
}

async function mp(rota: string, dados?: object, chave?: string) {
  const headers = new Headers({ Authorization: "Bearer " + env("CN_MP_TOKEN_TESTE") });
  if (dados) headers.set("Content-Type", "application/json");
  if (chave) headers.set("X-Idempotency-Key", chave);
  const resp = await fetch(MP + rota, {
    method: dados ? "POST" : "GET", headers,
    body: dados ? JSON.stringify(dados) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (rota === "/checkout/preferences") {
    const requestId = resp.headers.get("x-request-id") ?? "";
    console.info("MP preferência", { http: resp.status, visitante: chave?.startsWith("visitante-") === true,
      correlacao: /^[a-z0-9-]{1,100}$/i.test(requestId) ? requestId : null });
  }
  if (!resp.ok) throw new ErroHttp(502, "Mercado Pago de teste indisponível");
  return await resp.json();
}

async function validarVendedor() {
  const vendedor = await mp("/users/me");
  const esperado = env("CN_MP_VENDEDOR_TESTE");
  if (!MP_ID.test(esperado) || String(vendedor.id) !== esperado ||
      vendedor.site_id !== "MLB" || !Array.isArray(vendedor.tags) || !vendedor.tags.includes("test_user") || !/^TESTUSER\d+$/i.test(String(vendedor.nickname))) {
    throw new ErroHttp(503, "Vendedor de teste não confirmado");
  }
  return esperado;
}

function segredoWebhook() {
  const segredo = Deno.env.get("CN_MP_WEBHOOK_TESTE")?.trim();
  if (!segredo || /^[*•●·.]+$/u.test(segredo)) {
    console.warn("MP comercial webhook", { motivo: "segredo_indisponivel" });
    throw new ErroHttp(503, "Homologação comercial indisponível");
  }
  return segredo;
}

async function erroAssinatura(req: Request, url: URL, id: string) {
  if (url.searchParams.getAll("data.id").length !== 1 || !MP_ID.test(id)) return "data_id_invalido";
  const requestId = req.headers.get("x-request-id") ?? "";
  if (!requestId) return "request_id_ausente";
  if (!/^[a-z0-9_-]{1,128}$/i.test(requestId)) return "request_id_invalido";
  const header = req.headers.get("x-signature") ?? "";
  if (!header) return "assinatura_ausente";
  if (header.length > 512) return "assinatura_formato";
  const partes = header.split(",").map((parte) => parte.trim());
  const timestamps = partes.filter((parte) => parte.startsWith("ts="));
  const assinaturas = partes.filter((parte) => parte.startsWith("v1="));
  const ts = timestamps[0]?.slice(3) ?? "";
  const assinatura = assinaturas[0]?.slice(3) ?? "";
  if (timestamps.length !== 1 || assinaturas.length !== 1 ||
      !/^\d{10}(?:\d{3})?$/.test(ts) || !/^[0-9a-f]{64}$/i.test(assinatura)) return "assinatura_formato";
  const instante = Number(ts) * (ts.length === 10 ? 1000 : 1);
  if (Math.abs(Date.now() - instante) > 10 * 60 * 1000) return "timestamp_fora_da_janela";
  const encoder = new TextEncoder();
  const chave = await crypto.subtle.importKey("raw", encoder.encode(segredoWebhook()),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(assinatura.match(/../g) ?? [], (hex) => parseInt(hex, 16));
  const valido = await crypto.subtle.verify("HMAC", chave, bytes,
    encoder.encode(`id:${id};request-id:${requestId};ts:${ts};`));
  return valido ? null : "hmac_divergente";
}

// Diagnóstico isolado. Nunca usa referência de pedido nem gera benefícios.
const ORG_VISITA = "efbef4e2-687c-4d21-9dd6-502fc377bd71";
const VENDEDOR_VISITA = "3870233502";
const APP_VISITA = "1642877554180041";
const VISITA = "cn-visitante-teste:";

async function visitante(req: Request, origin: string) {
  const jwt = req.headers.get("authorization");
  if (!jwt?.startsWith("Bearer ")) throw new ErroHttp(401, "Entre para continuar");
  const { organizacao, requisicao } = await req.json();
  if (organizacao !== ORG_VISITA || typeof requisicao !== "string" || !UUID.test(requisicao))
    throw new ErroHttp(403, "Diagnóstico restrito à homologação");
  const gestao = await rpc("cn_comercial_gestao", { p_org: organizacao }, jwt);
  if (gestao?.compras_teste !== true || (await rpc("is_admin", {}, jwt)) !== true)
    throw new ErroHttp(403, "Diagnóstico restrito à administração");
  segredoWebhook();
  if (await validarVendedor() !== VENDEDOR_VISITA) throw new ErroHttp(403, "Vendedor de teste inválido");
  const referencia = VISITA + requisicao;
  const volta = origin + "/";
  const p = await mp("/checkout/preferences", {
    external_reference: referencia,
    items: [{ id: "avulso", title: "Avulso", quantity: 1, unit_price: 29.90, currency_id: "BRL" }],
    payment_methods: { excluded_payment_types: ["bank_transfer","debit_card","prepaid_card","ticket","atm"].map(id=>({id})), installments: 1 },
    notification_url: env("SUPABASE_URL") + "/functions/v1/comercial-mercado-pago-teste/webhook?source_news=webhooks",
    back_urls: { success: volta, pending: volta, failure: volta },
    expires: true, expiration_date_from: new Date().toISOString(),
    expiration_date_to: new Date(Date.now()+1800000).toISOString(),
  }, "visitante-" + requisicao);
  const item = Array.isArray(p.items) && p.items.length===1 ? p.items[0] : null;
  if (String(p.collector_id)!==VENDEDOR_VISITA || String(p.client_id)!==APP_VISITA ||
      p.site_id!=="MLB" || p.external_reference!==referencia || item?.quantity!==1 ||
      item.currency_id!=="BRL" || item.unit_price!==29.90 || typeof p.id!=="string" ||
      !p.id.startsWith(VENDEDOR_VISITA+"-") || !UUID.test(p.id.slice(VENDEDOR_VISITA.length+1)) ||
      p.init_point!=="https://www.mercadopago.com.br/checkout/v1/redirect?pref_id="+p.id) {
    throw new ErroHttp(502, "Não foi possível validar a preferência do vendedor de teste.");
  }
  return responder(200,{url:p.init_point},origin);
}

// A URL sandbox salva identifica a preferência para conciliação de pedidos antigos e novos.
// Só devolvemos o init_point original da mesma preferência de teste verificada.
function destinoCartao(p: Record<string, unknown>, salvo: string, pedido: string, vendedor: string) {
  const id = p.id;
  if (vendedor !== VENDEDOR_VISITA || String(p.collector_id) !== vendedor ||
      String(p.client_id) !== APP_VISITA || p.site_id !== "MLB" ||
      p.external_reference !== REFERENCE + pedido || typeof id !== "string" ||
      !id.startsWith(vendedor + "-") || !UUID.test(id.slice(vendedor.length + 1)) ||
      p.sandbox_init_point !== salvo || salvo !== "https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=" + id ||
      p.init_point !== "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=" + id)
    throw new ErroHttp(502, "Preferência de cartão de teste divergente");
  return p.init_point;
}

async function checkout(req: Request, origin: string) {
  const jwt = req.headers.get("authorization");
  if (!jwt?.startsWith("Bearer ")) throw new ErroHttp(401, "Entre para continuar");
  const { organizacao, codigo, meio, requisicao, valorEsperado, edicoes, capacidade } = await req.json();
  if (typeof organizacao !== "string" || !UUID.test(organizacao)
      || typeof requisicao !== "string" || !UUID.test(requisicao)
      || typeof codigo !== "string" || !/^[a-z0-9]{1,30}$/.test(codigo)
      || !["pix", "cartao"].includes(meio) || !Number.isSafeInteger(valorEsperado) || valorEsperado <= 0) throw new ErroHttp(400, "Pedido inválido");
  env("CN_MP_TOKEN_TESTE");
  env("CN_MP_VENDEDOR_TESTE");
  segredoWebhook();
  let vendedorPix: string | undefined;
  if (meio === "pix") {
    const gestao = await rpc("cn_comercial_gestao", { p_org: organizacao }, jwt);
    if (gestao?.compras_teste !== true) throw new ErroHttp(403, "Acesso restrito à homologação");
    vendedorPix = await validarVendedor();
    const metodos = await mp("/v1/payment_methods");
    if (!Array.isArray(metodos) || !metodos.some(m => m?.id === "pix" && m.status === "active")) {
      throw new ErroHttp(409, "O Mercado Pago não confirmou Pix ativo para o vendedor de teste. Nenhum novo pedido foi criado.");
    }
  }
  const pedido = await rpc("cn_comercial_novo_pedido", {
    p_org: organizacao, p_codigo: codigo, p_meio: meio, p_requisicao: requisicao,
    p_valor_esperado: valorEsperado, p_edicoes: edicoes ?? null, p_capacidade: capacidade ?? null,
  }, jwt);
  if (pedido.valor_centavos !== valorEsperado) {
    throw new ErroHttp(409, "O preço mudou. Atualize o catálogo antes de pagar");
  }
  const vendedor = vendedorPix ?? await validarVendedor();
  const iniciar = await rpc("cn_comercial_checkout_teste", { p_pedido: pedido.id });
  const usarInit = organizacao === ORG_VISITA && meio === "cartao";
  if (iniciar.url && !usarInit) return responder(200, { url: iniciar.url, pedido: pedido.id }, origin);
  if (usarInit && vendedor !== VENDEDOR_VISITA) throw new ErroHttp(403, "Vendedor de teste inválido");
  if (iniciar.url) {
    const id = new URL(iniciar.url).searchParams.get("pref_id");
    if (!id?.startsWith(vendedor + "-") || !UUID.test(id.slice(vendedor.length + 1)))
      throw new ErroHttp(409, "Preferência inválida");
    const existente = await mp("/checkout/preferences/" + id);
    const item = existente.items?.[0];
    if (existente.items?.length !== 1 || item?.quantity !== 1 || item.currency_id !== "BRL" ||
        item.unit_price !== valorEsperado / 100) throw new ErroHttp(409, "Oferta divergente");
    return responder(200, { url: destinoCartao(existente, iniciar.url, pedido.id, vendedor), pedido: pedido.id }, origin);
  }
  if (iniciar.revisao) throw new ErroHttp(409, "Checkout anterior aguarda revisão");

  const retorno = origin + "/comercial.html";
  const notificar = env("SUPABASE_URL") + "/functions/v1/comercial-mercado-pago-teste/webhook?source_news=webhooks";
  const excluir = meio === "pix"
    ? ["credit_card", "debit_card", "prepaid_card", "ticket", "atm"]
    : ["bank_transfer", "debit_card", "prepaid_card", "ticket", "atm"];
  const preferencia = await mp("/checkout/preferences", {
    external_reference: REFERENCE + pedido.id,
    items: [{ id: codigo, title: iniciar.nome, quantity: 1,
      unit_price: iniciar.valor_centavos / 100, currency_id: "BRL" }],
    payment_methods: {
      ...(meio === "pix" ? { default_payment_method_id: "pix" } : {}),
      excluded_payment_types: excluir.map((id) => ({ id })), installments: 1 },
    back_urls: { success: retorno, pending: retorno, failure: retorno },
    notification_url: notificar,
    expires: true,
    expiration_date_from: new Date().toISOString(),
    expiration_date_to: new Date(iniciar.expira_em).toISOString(),
    date_of_expiration: new Date(iniciar.expira_em).toISOString(),
  }, pedido.id);
  const item = Array.isArray(preferencia.items) && preferencia.items.length === 1 ? preferencia.items[0] : null;
  if (String(preferencia.collector_id) !== vendedor || typeof preferencia.sandbox_init_point !== "string" ||
      preferencia.external_reference !== REFERENCE + pedido.id || item?.quantity !== 1 ||
      item.currency_id !== "BRL" || item.unit_price !== iniciar.valor_centavos / 100) {
    throw new ErroHttp(502, "Checkout de teste não verificado");
  }
  const url = new URL(preferencia.sandbox_init_point);
  if (url.protocol !== "https:" || !PROVEDOR.has(url.hostname) || url.port || url.username || url.password) {
    throw new ErroHttp(502, "Endereço de teste inválido");
  }
  const destino = usarInit ? destinoCartao(preferencia, url.href, pedido.id, vendedor) : url.href;
  const salvo = await rpc("cn_comercial_checkout_teste", { p_pedido: pedido.id, p_url: url.href });
  if (salvo.url !== url.href) throw new ErroHttp(409, "Preferência salva divergente");
  return responder(200, { url: destino, pedido: pedido.id }, origin);
}

async function webhook(req: Request, url: URL) {
  const id = url.searchParams.get("data.id") ?? "";
  const erro = await erroAssinatura(req, url, id);
  if (erro) {
    console.warn("MP comercial webhook", { motivo: erro });
    throw new ErroHttp(401, "Notificação inválida");
  }
  const evento = await req.json();
  if (evento.type !== "payment") return responder(200, { processado: false });
  if (String(evento.data?.id) !== id) throw new ErroHttp(400, "Referência divergente");
  const vendedor = await validarVendedor();
  const pagamento = await mp("/v1/payments/" + id);
  if (String(pagamento.external_reference ?? "").startsWith(VISITA)) {
    if (vendedor !== VENDEDOR_VISITA || String(pagamento.collector_id)!==vendedor || String(pagamento.id)!==id)
      throw new ErroHttp(409, "Diagnóstico divergente");
    console.info("MP visitante sem créditos", { cartao: pagamento.payment_type_id==="credit_card",
      aprovado: pagamento.status==="approved", live: pagamento.live_mode===true });
    return responder(200,{processado:false,diagnostico:true});
  }
  const motivo = await liquidarVerificado(id, vendedor, pagamento);
  if (motivo) console.warn("MP comercial webhook", { motivo });
  return responder(200, { processado: motivo === null });
}

// O Checkout Pro de um vendedor de teste pode marcar o pagamento como live.
// Somente a ordem consultada no provedor e vinculada ao checkout sandbox salvo
// pode confirmar o ambiente nesse caso. O corpo do webhook não serve como prova.
async function ordemTesteConfirmada(pagamento: Record<string, unknown>, vendedor: string, pedido: string) {
  const origem = pagamento.order as { id?: unknown; type?: unknown } | undefined;
  const comprador = String((pagamento.payer as {id?: unknown} | undefined)?.id);
  const ordemId = String(origem?.id);
  if (origem?.type !== "mercadopago" || !MP_ID.test(ordemId) ||
      !MP_ID.test(comprador) || comprador === vendedor) return false;

  const ordem = await mp("/merchant_orders/" + ordemId);
  const pref = ordem?.preference_id;
  if (ordem?.is_test !== true || String(ordem.id) !== ordemId ||
      ordem.external_reference !== REFERENCE + pedido ||
      String(ordem.collector?.id) !== vendedor || String(ordem.payer?.id) !== comprador ||
      typeof pref !== "string" || !pref.startsWith(vendedor + "-") ||
      !Array.isArray(ordem.payments)) return false;
  const itens = ordem.payments.filter((item: { id?: unknown }) => String(item?.id) === String(pagamento.id));
  if (itens.length !== 1 || itens[0].transaction_amount !== pagamento.transaction_amount ||
      itens[0].currency_id !== "BRL" || (pagamento.status === "approved" &&
      (itens[0].status !== "approved" || ordem.total_amount !== pagamento.transaction_amount))) return false;
  return await rpc("cn_comercial_confere_preferencia_teste", {
    p_pedido: pedido, p_preferencia: pref,
  }) === true;
}

async function liquidarVerificado(id: string, vendedor: string, pagamento: Record<string, unknown>) {
  const referencia = String(pagamento.external_reference ?? "");
  const pedido = referencia.startsWith(REFERENCE) ? referencia.slice(REFERENCE.length) : "";
  if (String(pagamento.id) !== id || !UUID.test(pedido)) {
    return "O Mercado Pago retornou uma referência de pagamento inválida.";
  }
  if (String(pagamento.collector_id) !== vendedor) {
    return "O recebedor informado pelo Mercado Pago não corresponde ao vendedor de teste configurado.";
  }
  if (pagamento.live_mode !== false && !(pagamento.live_mode === true &&
      await ordemTesteConfirmada(pagamento, vendedor, pedido))) {
    return pagamento.live_mode === true
      ? "Pagamento com live_mode=true sem confirmação da ordem de teste. Nenhum crédito liberado nesta consulta."
      : "A API do Mercado Pago não confirmou que a operação foi feita no sandbox.";
  }
  if (pagamento.currency_id !== "BRL") return "O Mercado Pago retornou uma moeda diferente de real.";
  const meio = pagamento.payment_method_id === "pix" ? "pix"
    : pagamento.payment_type_id === "credit_card" ? "cartao"
    : pagamento.payment_type_id === "account_money" && pagamento.payment_method_id === "account_money" ? "saldo" : null;
  if (!meio) return "O meio informado pelo Mercado Pago não foi reconhecido neste checkout.";
  const valor = pagamento.transaction_amount;
  if (typeof valor !== "number" || !Number.isFinite(valor)) return "O Mercado Pago retornou um valor inválido.";
  const centavos = Math.round(valor * 100);
  const atualizado = Date.parse(String(pagamento.date_last_updated));
  if (!Number.isSafeInteger(centavos) || centavos <= 0 || Math.abs(centavos / 100 - valor) > 1e-8 ||
      !Number.isFinite(atualizado) || typeof pagamento.status !== "string" || !/^[a-z_]{1,30}$/.test(pagamento.status)) {
    return "O Mercado Pago retornou valor, data ou status inválido.";
  }
  const resultado = await rpc("cn_comercial_liquidar_teste", {
    p_pedido: pedido, p_pagamento: id, p_estado: pagamento.status, p_valor: centavos,
    p_atualizado: new Date(atualizado).toISOString(), p_meio: meio,
  });
  if (resultado === "desconhecido") return "O pedido não está disponível para conciliação sandbox.";
  if (resultado === "divergente") return "O valor ou o meio de pagamento diverge do pedido.";
  if (resultado === "revisao") return "Pedido em revisão. Não repita o pagamento.";
  if (resultado === "duplicado_ou_desatualizado") return "Evento já recebido ou desatualizado. Confira o estado atual do pedido.";
  if (resultado === "aguardando") {
    if (pagamento.status === "rejected") return "Pagamento recusado pelo Mercado Pago.";
    if (pagamento.status === "cancelled") return "Pagamento cancelado no Mercado Pago.";
    return "Pagamento aguardando confirmação no Mercado Pago. Não pague novamente.";
  }
  if (pagamento.status !== "approved" || !["pago", "ja_pago"].includes(resultado)) {
    return "Liquidação não confirmada. Atualize os pedidos antes de continuar.";
  }
  return null;
}

// A ordem é só uma pista. Apenas a consulta individual do pagamento pode liquidar.
async function buscarNaOrdem(referencia: string, vendedor: string, preferencia?: string) {
  const consulta = new URLSearchParams({ limit: "10" });
  if (preferencia) {
    if (!/^[0-9]+-[a-z0-9-]+$/i.test(preferencia) || !preferencia.startsWith(vendedor + "-")) {
      throw new ErroHttp(409, "A preferência salva não corresponde ao vendedor de teste.");
    }
    consulta.set("preference_id", preferencia);
  } else {
    consulta.set("external_reference", referencia);
  }
  const lista = await mp("/merchant_orders/search?" + consulta);
  const total = lista?.total;
  const vazio = lista?.elements === null && (total === 0 || total === "0");
  const ordens = vazio ? [] : lista?.elements;
  if (!Array.isArray(ordens) || ordens.length > 10 ||
      (total !== undefined && (!/^\d+$/.test(String(total)) || Number(total) !== ordens.length))) {
    console.warn("MP comercial: resposta de ordens inconclusiva", {
      formato: lista?.elements === null ? "nulo" : Array.isArray(ordens) ? "lista" : "outro",
      quantidade: Array.isArray(ordens) ? ordens.length : null,
      total: Number.isSafeInteger(total) ? total : null,
    });
    return { encontrada: false, id: undefined, inconclusiva: true };
  }
  const ids = new Set<string>();
  let encontrada = false;
  for (const ordem of ordens) {
    if (ordem?.external_reference !== referencia || (preferencia && ordem.preference_id !== preferencia)) {
      throw new ErroHttp(409, "A ordem retornada não corresponde ao checkout selecionado.");
    }
    if (String(ordem.collector?.id) !== vendedor || !Array.isArray(ordem.payments)) {
      throw new ErroHttp(409, "Não foi possível validar a ordem com o vendedor de teste.");
    }
    encontrada = true;
    for (const item of ordem.payments) {
      const id = String(item?.id);
      if (!MP_ID.test(id)) throw new ErroHttp(502, "Identificador de pagamento inválido na ordem.");
      ids.add(id);
    }
  }
  if (ids.size > 1) throw new ErroHttp(409, "Há várias operações na ordem. Confira pelo número da operação.");
  return { encontrada, id: ids.values().next().value, inconclusiva: false };
}

async function conciliar(req: Request, origin: string) {
  const jwt = req.headers.get("authorization");
  if (!jwt?.startsWith("Bearer ")) throw new ErroHttp(401, "Entre para continuar");
  const { pedido, pagamento: idPagamento } = await req.json();
  if (typeof pedido !== "string" || !UUID.test(pedido)) throw new ErroHttp(400, "Pedido inválido");
  if (idPagamento !== undefined && (typeof idPagamento !== "string" || !MP_ID.test(idPagamento))) {
    throw new ErroHttp(400, "Número da operação inválido");
  }
  const interno = await rpc("cn_comercial_pedido_para_conciliar", { p_pedido: pedido }, jwt);
  if (!interno) throw new ErroHttp(404, "Pedido sem checkout iniciado");
  const vendedor = await validarVendedor();
  const referencia = REFERENCE + pedido;
  if (idPagamento) {
    const pagamento = await mp("/v1/payments/" + idPagamento);
    const corresponde = pagamento.external_reference === referencia;
    if (!corresponde) return responder(200, { encontrados: 0, processados: 0, falhas: 0 }, origin);
    const motivo = await liquidarVerificado(idPagamento, vendedor, pagamento);
    return responder(200, {
      encontrados: 1, processados: Number(motivo === null), falhas: 0, ...(motivo && { motivo }),
    }, origin);
  }
  const consulta = new URLSearchParams({
    sort: "date_created", criteria: "desc", range: "date_created", external_reference: referencia,
    begin_date: new Date(interno.criado_em).toISOString(), end_date: new Date().toISOString(), limit: "10",
  });
  const lista = await mp("/v1/payments/search?" + consulta);
  if (!Array.isArray(lista.results)) throw new ErroHttp(502, "Resposta de conciliação inválida");
  if (Number(lista.paging?.total ?? lista.results.length) > 10) {
    throw new ErroHttp(409, "Pedido com múltiplos pagamentos exige revisão no provedor");
  }
  const achados = lista.results.filter((item: { id: unknown; external_reference: unknown }) =>
    MP_ID.test(String(item.id)) && item.external_reference === referencia);
  if (!achados.length) {
    const ordem = await buscarNaOrdem(referencia, vendedor, interno.preferencia);
    if (!ordem.id) {
      const motivo = ordem.inconclusiva
        ? "Nenhum pagamento localizado. O Mercado Pago não confirmou se há uma ordem. Não repita a compra."
        : ordem.encontrada
        ? "O Mercado Pago registrou a ordem, mas ela ainda não tem pagamento associado."
        : "O Mercado Pago não retornou ordem nem pagamento para este pedido.";
      return responder(200, { encontrados: 0, processados: 0, falhas: 0, motivo }, origin);
    }
    achados.push({ id: ordem.id, external_reference: referencia });
  }
  const resultados = await Promise.allSettled(achados.map(async (item: { id: unknown }) => {
    const id = String(item.id);
    const pagamento = await mp("/v1/payments/" + id);
    if (pagamento.external_reference !== referencia) return "Referência divergente.";
    return await liquidarVerificado(id, vendedor, pagamento);
  }));
  const processados = resultados.filter((r) => r.status === "fulfilled" && r.value === null).length;
  const falhas = resultados.filter((r) => r.status === "rejected").length;
  const primeiro = resultados[0];
  const motivo = falhas ? "Não foi possível consultar todas as operações. Não repita o pagamento."
    : primeiro?.status === "fulfilled" ? primeiro.value : undefined;
  return responder(200, { encontrados: achados.length, processados, falhas,
    ...(!processados && motivo && { motivo }) }, origin);
}

export async function atender(req: Request) {
  const origin = Deno.env.get("CN_COMERCIAL_ORIGEM_TESTE");
  const cors = origin && req.headers.get("Origin") === origin ? origin : undefined;
  try {
    const url = new URL(req.url);
    const rotaWebhook = url.pathname.endsWith("/webhook");
    if (req.method === "OPTIONS" && cors && !rotaWebhook) return responder(204, null, cors);
    if (req.method !== "POST") return responder(405, { erro: "Método inválido" }, cors);
    if (Deno.env.get("CN_COMERCIAL_MP_TESTE") !== "true") {
      throw new ErroHttp(503, "Homologação comercial indisponível");
    }
    if (rotaWebhook) return await webhook(req, url);
    if (!cors || !cors.startsWith("https://")) throw new ErroHttp(403, "Origem inválida");
    if (url.pathname.endsWith("/conciliar")) return await conciliar(req, cors);
    if (url.pathname.endsWith("/visitante")) return await visitante(req, cors);
    return await checkout(req, cors);
  } catch (erro) {
    if (erro instanceof ErroHttp) return responder(erro.status, { erro: erro.message }, cors);
    if (erro instanceof SyntaxError) return responder(400, { erro: "Corpo inválido" }, cors);
    return responder(502, { erro: "Operação comercial indisponível" }, cors);
  }
}
