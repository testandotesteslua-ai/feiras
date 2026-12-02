const appId = "3150463495692550";
const redirectUri = "https://guiieswqphjixidbtzvs.supabase.co/functions/v1/mercado-pago-marketplace-teste";
const cookieName = "__Secure-colanessa-mp-teste";
const api = "https://api.mercadopago.com";
const encoder = new TextEncoder();

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: {
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...headers,
  } });
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function cookie(value: string, age: number) {
  return cookieName + "=" + value + "; Max-Age=" + age +
    "; Path=/functions/v1/mercado-pago-marketplace-teste; Secure; HttpOnly; SameSite=Lax";
}

async function stateMac(secret: string, verifier: string, timestamp: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(appId + "." + timestamp + "." + verifier))));
}

async function mp(path: string, options: RequestInit) {
  const response = await fetch(api + path, { ...options, redirect: "error", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function checkoutLink(value: unknown) {
  if (typeof value !== "string") return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || !["www.mercadopago.com.br", "sandbox.mercadopago.com.br"].includes(url.hostname)) return null;
  return url.toString();
}

Deno.serve(async (request) => {
  if (request.method !== "GET") return json({ erro: "Método não permitido." }, 405);
  const url = new URL(request.url);
  const secret = Deno.env.get("MP_MARKETPLACE_TEST_CLIENT_SECRET");
  const seller = Deno.env.get("MP_MARKETPLACE_TEST_SELLER_ID");
  const configured = !!secret && /^[0-9]+$/.test(seller ?? "");
  const lookup = url.pathname.endsWith("/consultar");
  const start = lookup || url.pathname.endsWith("/iniciar");
  const query = url.searchParams;
  if (!start && !query.has("state") && !query.has("code") && !query.has("error")) {
    return json({ aplicacao: appId, ambiente: "teste", callback: "ativo", configurado: configured });
  }

  const cleared = { "Set-Cookie": cookie("", 0) };
  if (!configured || !secret || !seller) {
    return json({ erro: "Configure o Client Secret e o ID do vendedor de teste no Supabase." }, 503);
  }

  if (start) {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const timestamp = String(Date.now());
    const stateKey = lookup ? timestamp + ".consulta" : timestamp;
    const state = stateKey + "." + await stateMac(secret, verifier, stateKey);
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier))));
    const authorization = new URL("https://auth.mercadopago.com.br/authorization");
    authorization.search = new URLSearchParams({
      client_id: appId, response_type: "code", platform_id: "mp", redirect_uri: redirectUri,
      state, code_challenge: challenge, code_challenge_method: "S256",
    }).toString();
    return new Response(null, { status: 303, headers: {
      Location: authorization.toString(), "Set-Cookie": cookie(verifier, 600),
      "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    } });
  }

  const verifier = (request.headers.get("cookie") ?? "").split(/;\s*/)
    .find((part) => part.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  const state = query.get("state") ?? "";
  const [timestamp, operation] = state.split(".");
  const isLookup = operation === "consulta";
  const stateKey = isLookup ? timestamp + ".consulta" : timestamp;
  const age = Date.now() - Number(timestamp);
  if (!verifier || !/^[A-Za-z0-9_-]{43}$/.test(verifier) || !/^\d{13}\.(?:consulta\.)?[A-Za-z0-9_-]{43}$/.test(state) ||
      age < 0 || age > 600000 || state !== (stateKey + "." + await stateMac(secret, verifier, stateKey))) {
    return json({ erro: "Autorização inválida ou expirada. Reinicie na mesma janela." }, 400, cleared);
  }

  const code = query.get("code");
  if (!code || code.length > 1024 || query.has("error")) {
    return json({ erro: "O vendedor não concluiu a autorização." }, 400, cleared);
  }

  let stage = "troca do código OAuth";
  try {
    const tokens = await mp("/oauth/token", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: appId, client_secret: secret, code, redirect_uri: redirectUri,
        grant_type: "authorization_code", code_verifier: verifier, test_token: false,
      }),
    });
    if (String(tokens.user_id) !== seller || typeof tokens.access_token !== "string") {
      return json({ erro: "Autorize somente com o vendedor de teste cadastrado." }, 403, cleared);
    }
    stage = "verificação do vendedor de teste";
    const headers = { Authorization: "Bearer " + tokens.access_token, "Content-Type": "application/json" };
    const account = await mp("/users/me", { headers });
    if (String(account.id) !== seller || !Array.isArray(account.tags) || !account.tags.includes("test_user")) {
      return json({ erro: "A conta autorizada não foi confirmada como vendedora de teste." }, 403, cleared);
    }

    if (isLookup) {
      const [consultas, pagamentoAprovado] = await Promise.all([
        consultExistingCheckouts(headers, seller),
        compareApprovedPayment(headers, seller),
      ]);
      return json({ aplicacao: appId, pagamento_aprovado_26_11: pagamentoAprovado, consultas }, 200, cleared);
    }

    const checkouts = [];
    const comparison = crypto.randomUUID();
    for (const [variant, fee] of [["sem-comissao", 0], ["com-comissao", 1]] as const) {
      stage = "preferência " + variant;
      try {
        const reference = "colanessa-marketplace-teste-" + comparison + "-" + variant;
        const preference = await mp("/checkout/preferences", {
          method: "POST", headers,
          body: JSON.stringify({
            items: [{ title: "Cola Nessa - Inscrição de teste", quantity: 1, currency_id: "BRL", unit_price: 10 }],
            external_reference: reference,
            ...(fee > 0 ? { marketplace_fee: fee } : {}),
          }),
        });
        checkouts.push({ teste: variant, comissao_brl: fee, referencia: reference,
          preferencia_id: preference.id, checkout: checkoutLink(preference.init_point) });
      } catch (error) {
        checkouts.push({ teste: variant, erro: "Falha ao criar preferência.", status_mp: safeStatus(error) });
      }
    }
    return json({ aplicacao: appId, vendedor: seller, valor_brl: 10, checkouts }, 200, cleared);
  } catch (error) {
    return json({ erro: "Não foi possível concluir a etapa.", etapa: stage, status_mp: safeStatus(error) }, 502, cleared);
  }
});

function safeStatus(error: unknown) {
  return error instanceof Error && /^[1-5][0-9]{2}$/.test(error.message) ? Number(error.message) : null;
}

async function consultExistingCheckouts(headers: Record<string, string>, seller: string) {
  const reference = "colanessa-marketplace-teste-c52140a8-f913-47ef-84cf-f1107c8dd8c6";
  const checkouts = [
    ["sem-comissao", "3870233502-4dcc7568-4beb-49f6-a658-5a989dad57a3"],
    ["com-comissao", "3870233502-b3bec2aa-9a06-4ccf-a26b-ac8c59bae122"],
  ];
  return Promise.all(checkouts.map(async ([teste, preferencia]) => {
    const externalReference = reference + "-" + teste;
    const orderQuery = new URLSearchParams({ preference_id: preferencia });
    const paymentQuery = new URLSearchParams({ external_reference: externalReference, limit: "30" });
    const [orders, payments, preference] = await Promise.allSettled([
      mp("/merchant_orders/search?" + orderQuery, { headers }),
      mp("/v1/payments/search?" + paymentQuery, { headers }),
      mp("/checkout/preferences/" + preferencia, { headers }),
    ]);
    return {
      teste, preferencia,
      configuracao: preference.status === "fulfilled" && String(preference.value?.collector_id) === seller
        ? preferenceSummary(preference.value) : null,
      erro_preferencia: preference.status === "rejected" ? safeStatus(preference.reason) : undefined,
      pedidos: orders.status === "fulfilled" && Array.isArray(orders.value.elements)
        ? orders.value.elements.map((order: any) => ({
          id: order.id, status: order.order_status ?? order.status,
          pagamentos_associados: Array.isArray(order.payments) ? order.payments.length : null,
        })) : null,
      total_pedidos: orders.status === "fulfilled" && Number.isSafeInteger(orders.value?.total)
        ? orders.value.total : null,
      formato_pedidos: orders.status === "fulfilled"
        ? (Array.isArray(orders.value?.elements) ? "lista" : orders.value?.elements === null ? "nulo" : "inesperado")
        : "erro",
      erro_pedidos: orders.status === "rejected" ? safeStatus(orders.reason) : undefined,
      pagamentos: payments.status === "fulfilled" && Array.isArray(payments.value.results)
        ? payments.value.results.filter((payment: any) =>
          payment.external_reference === externalReference && String(payment.collector_id) === seller)
          .map((payment: any) => ({
            id: payment.id, status: payment.status, motivo: payment.status_detail,
            comissao: Array.isArray(payment.fee_details)
              ? payment.fee_details.filter((fee: any) => ["application_fee", "marketplace_fee"].includes(fee.type))
                .map((fee: any) => ({ tipo: fee.type, valor: fee.amount })) : null,
          })) : null,
      erro_pagamentos: payments.status === "rejected" ? safeStatus(payments.reason) : undefined,
    };
  }));
}

function preferenceSummary(preference: any) {
  return {
    aplicacao: preference.client_id ?? null,
    vendedor: preference.collector_id ?? null,
    comissao_brl: preference.marketplace_fee ?? null,
    modo: preference.processing_modes ?? null,
    moeda: preference.items?.[0]?.currency_id ?? null,
    valor_unitario: preference.items?.[0]?.unit_price ?? null,
  };
}

async function compareApprovedPayment(headers: Record<string, string>, seller: string) {
  const id = "190642540131";
  try {
    const payment = await mp("/v1/payments/" + id, { headers });
    if (String(payment.id) !== id || String(payment.collector_id) !== seller) {
      return { id, erro: "O ID do pagamento ou o recebedor não correspondeu à consulta.",
        pagamento_confere: String(payment.id) === id, recebedor_confere: String(payment.collector_id) === seller };
    }
    const orderId = String(payment.order?.id ?? "");
    const result = {
      id, status: payment.status, motivo: payment.status_detail,
      live_mode: typeof payment.live_mode === "boolean" ? payment.live_mode : null,
      metodo: payment.payment_method_id, tipo_pagamento: payment.payment_type_id,
      modo: payment.processing_mode, integracao: payment.order?.type ?? null,
      aplicacao: payment.application_id ?? null, valor_brl: payment.transaction_amount,
      comissao: Array.isArray(payment.fee_details)
        ? payment.fee_details.filter((fee: any) => ["application_fee","marketplace_fee"].includes(fee.type))
          .map((fee: any) => ({ tipo: fee.type, valor: fee.amount })) : null,
    };
    if (!/^\d+$/.test(orderId) || payment.order?.type !== "mercadopago") return result;
    try {
      const order = await mp("/merchant_orders/" + orderId, { headers });
      if (String(order.collector?.id) !== seller) return result;
      return { ...result, aplicacao: result.aplicacao ?? order.application_id ?? null,
        pedido: orderId, preferencia: order.preference_id ?? null };
    } catch (error) {
      return { ...result, pedido: orderId, erro_pedido: safeStatus(error) };
    }
  } catch (error) {
    return { id, erro_consulta: safeStatus(error) };
  }
}
