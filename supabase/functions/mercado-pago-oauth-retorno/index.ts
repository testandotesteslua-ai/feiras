const appOrigin = "https://colanessa.pages.dev";
const app = appOrigin + "/";
const db = Deno.env.get("SUPABASE_URL")!;
const callback = "https://guiieswqphjixidbtzvs.supabase.co/functions/v1/mercado-pago-oauth-retorno";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
const clientId = Deno.env.get("MERCADO_PAGO_CLIENT_ID");
const clientSecret = Deno.env.get("MERCADO_PAGO_CLIENT_SECRET");
const marketplaceClientId = "6655504327390144";
const marketplaceClientSecret = Deno.env.get("MERCADO_PAGO_MARKETPLACE_CLIENT_SECRET");
const mercadoPago = "https://api.mercadopago.com";
const attempts = "/rest/v1/mp_oauth_tentativas_teste";
const connections = "/rest/v1/mp_conexoes_teste";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const encoder = new TextEncoder();
const common = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const cors = {
  ...common,
  "Access-Control-Allow-Origin": appOrigin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: cors });
}

function back(result: string) {
  return new Response(null, { status: 303, headers: { ...common, Location: app + "?mp-conexao=" + result } });
}

class RequestError extends Error {
  constructor(readonly status: number) {
    super("request:" + status);
  }
}

async function requestJson(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw new RequestError(response.status);
  const body = await response.text();
  return body ? JSON.parse(body) : null;
}

function database(path: string, init: RequestInit = {}) {
  return requestJson(db + path, {
    ...init,
    headers: { apikey: service, Authorization: "Bearer " + service, "Content-Type": "application/json", ...init.headers },
  });
}

async function canConnect(user: string, org: string) {
  const [organization] = await database("/rest/v1/organizacoes?select=id&id=eq." + org + "&criado_por=eq." + user + "&status=eq.ativa");
  return !!organization;
}

function b64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}

async function stateHash(state: string) {
  return b64(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(state))));
}

async function tokenKey() {
  const key = await crypto.subtle.importKey("raw", encoder.encode(clientSecret!), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({
    name: "HKDF", hash: "SHA-256", salt: encoder.encode(db), info: encoder.encode("colanessa-mercado-pago-teste"),
  }, key, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function encryptToken(token: string, org: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(org) }, await tokenKey(), encoder.encode(token));
  return b64(iv) + "." + b64(new Uint8Array(ciphertext));
}

async function decryptToken(value: string, org: string) {
  const [iv, ciphertext] = value.split(".").map((part) =>
    Uint8Array.from(atob(part), (character) => character.charCodeAt(0)));
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM", iv, additionalData: encoder.encode(org),
  }, await tokenKey(), ciphertext);
  return new TextDecoder().decode(plaintext);
}

async function receive(url: URL) {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code && !state && !url.searchParams.has("error")) {
    return new Response("Cola Nessa — endereço de retorno do Mercado Pago.", { headers: { ...common, "Content-Type": "text/plain; charset=utf-8" } });
  }
  if (!state || !/^[a-f0-9-]{72}$/i.test(state)) return back("invalida");

  const filters = new URLSearchParams({ estado_hash: "eq." + await stateHash(state), expira_em: "gt." + new Date().toISOString() });
  const [attempt] = await database(attempts + "?" + filters, {
    method: "DELETE", headers: { Prefer: "return=representation" },
  });
  if (!attempt || !await canConnect(attempt.user_id, attempt.organizacao_id)) return back("invalida");
  if (!code || url.searchParams.has("error")) return back("cancelada");
  const configuredSeller = testScope(attempt.organizacao_id)?.seller;
  const sandbox = !!configuredSeller;
  const { id: oauthClientId, secret: oauthClientSecret, testToken } = oauthApplication(attempt.organizacao_id);
  if (!oauthClientId || !oauthClientSecret) return back("configuracao");
  const connectionFilter = "?organizacao_id=eq." + attempt.organizacao_id;
  const [current] = sandbox ? await database(connections + connectionFilter + "&select=vendedor_id") : [];
  const token = await requestJson(mercadoPago + "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: oauthClientId, client_secret: oauthClientSecret, grant_type: "authorization_code",
      code, redirect_uri: callback, test_token: sandbox ? testToken : "false",
    }),
  });
  const seller = String(token?.user_id ?? "");
  // Checkout Pro test accounts can have APP_USR credentials. Verify the account
  // against the dedicated test seller before accepting this OAuth exchange.
  if ((sandbox && (seller !== configuredSeller || (current && seller !== current.vendedor_id))) ||
      !/^[0-9]+$/.test(seller) || !Number.isFinite(token?.expires_in) || token.expires_in <= 0 ||
      !await isTestSeller(token?.access_token, seller)) return back("ambiente");

  const credentials = {
    token_cifrado: sandbox ? await sealOAuth(token, attempt.organizacao_id) :
      "orders:" + await encryptToken(token.access_token, attempt.organizacao_id),
    expira_em: new Date(Date.now() + token.expires_in * 1000).toISOString(),
  };
  if (current) {
    await database(connections + connectionFilter + "&vendedor_id=eq." + seller, {
      method: "PATCH", body: JSON.stringify(credentials),
    });
    return back("conectada");
  }

  await database(connections + "?on_conflict=organizacao_id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({
      organizacao_id: attempt.organizacao_id, vendedor_id: seller,
      ...credentials,
      tentativa: crypto.randomUUID(), order_id: null, checkout_url: null,
      controle_preferencia_id: null, controle_checkout_url: null,
      direta_order_id: null, direta_checkout_url: null,
    }),
  });
  return back("conectada");
}

function checkoutUrl(value: string) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.origin !== "https://www.mercadopago.com.br" || url.username || url.password) {
    console.warn("Mercado Pago returned an invalid checkout URL");
    throw new Error("checkout inválido");
  }
  return url.href;
}

async function isTestSeller(token: unknown, seller: string) {
  if (typeof token !== "string" || !(token.startsWith("APP_USR-") || token.startsWith("TEST-"))) return false;
  const account = await requestJson(mercadoPago + "/users/me", {
    headers: { Authorization: "Bearer " + token },
  });
  return String(account?.id ?? "") === seller &&
    Array.isArray(account?.tags) && account.tags.includes("test_user");
}

const chargeTable = "/rest/v1/mp_checkout_inscricoes";
const legacyChargeTable = "/rest/v1/mp_inscricoes_checkout_teste";
const webhookUrl = callback + "/pagamentos";
function readWebhookSecret(name: string) {
  const value = Deno.env.get(name)?.trim();
  return value && !/^[*•●·.]+$/u.test(value) ? value : undefined;
}

// Registration payments use verified test sellers. A notification may
// be signed by the application that issued the preference or by the dashboard simulator.
const webhookSecrets = [
  readWebhookSecret("MERCADO_PAGO_MARKETPLACE_WEBHOOK_SECRET"),
  readWebhookSecret("MERCADO_PAGO_CHECKOUT_SOURCE_WEBHOOK_SECRET"),
  readWebhookSecret("MERCADO_PAGO_CHECKOUT_WEBHOOK_SECRET"),
  readWebhookSecret("MERCADO_PAGO_WEBHOOK_TEST_SECRET"),
].filter((secret): secret is string => Boolean(secret));
const webhookKeys = [...new Set(webhookSecrets)].map((secret) =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]));
// Feira A retains its direct-credential pilot outside the dedicated OAuth edition.
const pilotOrganization = "efbef4e2-687c-4d21-9dd6-502fc377bd71";
const webhookOnlyPilotEdition = "19c90905-8da5-43f9-99a3-c4b397da7118";
const pilotSellerId = "3870233502";
const oauthTestEditions = [
  "ceb085f8-550d-4d59-80a8-3f788c481d65",
  "6b3a34f5-2916-42d6-b3e5-3c14316438c7",
  "6a93aeac-57dd-4605-af48-76b86eea4ea9",
  "6a98f37a-5be1-49e3-b0dd-5b23f32fdeba",
];
const pilotOAuthPrefix = "checkout-oauth:";
const pilotTestToken = Deno.env.get("MERCADO_PAGO_TEST_ACCESS_TOKEN")?.trim();
const preferenceId = /^[0-9]+-[a-z0-9-]+$/i;
const numericId = /^[0-9]{1,30}$/;

function activeConnection(row: any) {
  return Date.parse(row?.expira_em) > Date.now() &&
    (row.token_cifrado?.startsWith("orders:") || row.token_cifrado?.startsWith(pilotOAuthPrefix));
}

// Additional test editions and their sellers are bound to organizations on the server.
function testScope(org: string): { editions: string[]; seller: string } | null {
  if (org === pilotOrganization) return { editions: oauthTestEditions, seller: pilotSellerId };
  try {
    const scopes = JSON.parse(Deno.env.get("MERCADO_PAGO_OAUTH_TEST_SCOPES") ?? "{}");
    const entry = scopes?.[org];
    return uuid.test(entry?.edition ?? "") && typeof entry?.seller === "string" &&
      numericId.test(entry.seller) && entry.seller !== pilotSellerId &&
      Object.values(scopes).filter((item: any) => item?.seller === entry.seller).length === 1 ? { editions: [entry.edition], seller: entry.seller } : null;
  } catch { return null; }
}

function oauthApplication(org: string) {
  return org === pilotOrganization
    ? { id: marketplaceClientId, secret: marketplaceClientSecret, testToken: "false" }
    : { id: clientId, secret: clientSecret, testToken: "true" };
}

const renewablePrefix = pilotOAuthPrefix + "v2:";
const pausedPrefix = "paused:";

function connectionState(value: string) {
  const paused = value.startsWith(pausedPrefix);
  if (paused) value = value.slice(pausedPrefix.length);
  const lease = /^refreshing:(\d+):/.exec(value);
  return { paused, leaseUntil: lease ? Number(lease[1]) : 0, value: lease ? value.slice(lease[0].length) : value };
}

async function sealOAuth(token: any, org: string) {
  if (typeof token.refresh_token !== "string" || !token.refresh_token) {
    return pilotOAuthPrefix + await encryptToken(token.access_token, org);
  }
  return renewablePrefix + await encryptToken(JSON.stringify({
    access: token.access_token, refresh: token.refresh_token,
  }), org);
}

async function oauthConnection(org: string, seller: string, existing = true) {
  const [row] = await database(connections + "?organizacao_id=eq." + org +
    "&vendedor_id=eq." + seller + "&select=vendedor_id,token_cifrado,expira_em");
  if (row?.vendedor_id !== seller || typeof row.token_cifrado !== "string") return null;
  const state = connectionState(row.token_cifrado);
  if (!state.value.startsWith(pilotOAuthPrefix) || (state.paused && !existing)) return null;
  return Date.parse(row.expira_em) > Date.now() || state.value.startsWith(renewablePrefix) ? row : null;
}

function updateOAuth(org: string, previous: string, changes: object) {
  return database(connections + "?" + new URLSearchParams({
    organizacao_id: "eq." + org, token_cifrado: "eq." + previous,
  }), {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(changes),
  });
}

async function oauthAccessToken(org: string, row: any): Promise<string | null> {
  const state = connectionState(row.token_cifrado);
  const renewable = state.value.startsWith(renewablePrefix);
  const expires = Date.parse(row.expira_em);
  const cleartext = await decryptToken(state.value.slice(
    renewable ? renewablePrefix.length : pilotOAuthPrefix.length,
  ), org);
  if (!renewable) return expires > Date.now() ? cleartext : null;
  const { access, refresh } = JSON.parse(cleartext);
  if (expires > Date.now() + 60_000) return access;
  const { id, secret, testToken } = oauthApplication(org);
  if (state.leaseUntil > Date.now() || !id || !secret) return null;
  const prefix = state.paused ? pausedPrefix : "";
  const lease = prefix + "refreshing:" + (Date.now() + 30_000) + ":" + state.value;
  const [claimed] = await updateOAuth(org, row.token_cifrado, { token_cifrado: lease });
  if (!claimed) return null;
  const token = await requestJson(mercadoPago + "/oauth/token", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: id, client_secret: secret, grant_type: "refresh_token",
      refresh_token: refresh, test_token: testToken,
    }),
  });
  if (String(token?.user_id ?? "") !== row.vendedor_id || !Number.isFinite(token?.expires_in) ||
      token.expires_in <= 0 || typeof token.access_token !== "string" ||
      typeof token.refresh_token !== "string" || !token.refresh_token) return null;
  const [saved] = await updateOAuth(org, lease, {
    token_cifrado: prefix + await sealOAuth(token, org),
    expira_em: new Date(Date.now() + token.expires_in * 1000).toISOString(),
  });
  return saved ? token.access_token : null;
}

async function paymentHeaders(connection?: any, org = pilotOrganization) {
  const token = connection ? await oauthAccessToken(org, connection) : pilotTestToken;
  return await isTestSeller(token, connection?.vendedor_id ?? pilotSellerId) ? { Authorization: "Bearer " + token } : null;
}

function paymentMatches(payment: any, charge: any) {
  // Checkout Pro can report live_mode=true for a verified test seller's payment.
  const seller = charge.emitido_via_oauth ? testScope(charge.organizacao_id)?.seller :
    charge.organizacao_id === pilotOrganization ? pilotSellerId : null;
  return !!seller && charge.vendedor_id === seller &&
    typeof payment?.live_mode === "boolean" && payment.currency_id === "BRL" &&
    payment.external_reference === charge.referencia && String(payment.collector_id) === charge.vendedor_id &&
    typeof payment.transaction_amount === "number" &&
    Math.round(payment.transaction_amount * 100) === charge.total_centavos &&
    numericId.test(String(payment.id));
}

function preferenceMatches(preference: any, charge: any) {
  const items = preference?.items;
  if (!Array.isArray(items) || items.length !== 1) return false;
  const [item] = items;
  return preferenceId.test(preference.id ?? "") && preference.external_reference === charge.referencia &&
    String(preference.collector_id) === charge.vendedor_id && Number(preference.marketplace_fee ?? 0) === 0 &&
    item?.id === charge.inscricao_id && item.currency_id === "BRL" && item.quantity === 1 &&
    Math.round(Number(item.unit_price) * 100) === charge.total_centavos;
}

async function closePreference(id: string, headers: Record<string, string>) {
  const end = new Date(Date.now() - 1000);
  await requestJson(mercadoPago + "/checkout/preferences/" + id, {
    method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      expires: true,
      expiration_date_from: new Date(end.getTime() - 86400000).toISOString(),
      expiration_date_to: end.toISOString(),
    }),
  });
}

async function applyPayment(payment: any, charge: any, headers: Record<string, string>) {
  if (!paymentMatches(payment, charge)) return "ignorado";
  const result = await database("/rest/v1/rpc/mp_registrar_pagamento_inscricao", {
    method: "POST",
    body: JSON.stringify({
      p_referencia: charge.referencia, p_pagamento: String(payment.id), p_vendedor: charge.vendedor_id,
      p_centavos: charge.total_centavos, p_moeda: payment.currency_id, p_teste: true,
      p_status: payment.status,
    }),
  });
  if (result === "duplicado" || result === "revisao") {
    console.warn("Pagamento de teste requer revisão", { referencia: charge.referencia, situacao: result });
  }
  if (payment.status === "approved" && ["confirmado", "duplicado", "revisao"].includes(result)) {
    await closePreference(charge.preferencia_id, headers).catch(() => {
      console.warn("Não foi possível encerrar a preferência já conciliada", { referencia: charge.referencia });
    });
  }
  return result;
}

async function paymentById(id: string, headers: Record<string, string>) {
  try {
    return await requestJson(mercadoPago + "/v1/payments/" + id, { headers });
  } catch (error) {
    if (error instanceof RequestError && error.status === 404) return null;
    throw error;
  }
}

async function reconcile(charge: any, headers: Record<string, string>, paymentId?: string) {
  let returnedPayment;
  if (paymentId && numericId.test(paymentId)) {
    const payment = await paymentById(paymentId, headers).catch(() => null);
    if (paymentMatches(payment, charge)) {
      if (payment.status === "approved") {
        await applyPayment(payment, charge, headers);
        return;
      }
      returnedPayment = payment;
    }
  }
  const query = new URLSearchParams({ external_reference: charge.referencia, limit: "50" });
  const payments = await requestJson(mercadoPago + "/v1/payments/search?" + query, { headers });
  const matches = (Array.isArray(payments?.results) ? payments.results : [])
    .filter((payment: any) => paymentMatches(payment, charge));
  const approved = matches.filter((payment: any) => payment.status === "approved");
  if (approved.length) {
    for (const payment of approved) await applyPayment(payment, charge, headers);
    return;
  }
  const last = matches.find((payment: any) => String(payment.id) === charge.pagamento_id) ??
    matches.find((payment: any) => ["pending", "in_process", "authorized", "in_mediation"].includes(payment.status)) ??
    returnedPayment ?? matches[0];
  if (last) await applyPayment(last, charge, headers);
}

async function paymentWebhook(req: Request, url: URL) {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (!webhookKeys.length) return new Response(null, { status: 503 });
  const ids = url.searchParams.getAll("data.id");
  const id = ids[0] ?? "";
  const requestId = req.headers.get("x-request-id") ?? "";
  const signature = req.headers.get("x-signature") ?? "";
  // O painel de teste também envia Orders para esta URL de Checkout Pro.
  const sandboxOrder = /^ORDTST[A-Z0-9]{10,40}$/i.test(id);
  const validId = ids.length === 1 && (numericId.test(id) || sandboxOrder);
  const validRequestId = /^[a-z0-9_-]{1,128}$/i.test(requestId);
  if (!validId || !validRequestId || signature.length > 512) {
    console.warn("MP checkout webhook: metadados invalidos", { validId, validRequestId, signaturePresent: !!signature });
    return new Response(null, { status: 401 });
  }
  const fields = signature.split(",").map((part) => part.trim());
  const timestamps = fields.filter((part) => part.startsWith("ts="));
  const hashes = fields.filter((part) => part.startsWith("v1="));
  const ts = timestamps[0]?.slice(3) ?? "";
  const hash = hashes[0]?.slice(3) ?? "";
  if (timestamps.length !== 1 || hashes.length !== 1 || !/^\d{10,13}$/.test(ts) || !/^[a-f0-9]{64}$/i.test(hash)) {
    console.warn("MP checkout webhook: formato de assinatura invalido", { signaturePresent: !!signature });
    return new Response(null, { status: 401 });
  }
  const bytes = Uint8Array.from(hash.match(/../g)!, (byte) => parseInt(byte, 16));
  // Mercado Pago pode normalizar IDs alfanuméricos para minúsculas no manifesto.
  const canonicalIds = sandboxOrder ? [...new Set([id.toLowerCase(), id])] : [id];
  const verified = await Promise.all(canonicalIds.flatMap((value) => {
    const manifest = encoder.encode(`id:${value};request-id:${requestId};ts:${ts};`);
    return webhookKeys.map(async (key) => crypto.subtle.verify("HMAC", await key, bytes, manifest));
  }));
  if (!verified.includes(true)) {
    console.warn("MP checkout webhook: assinatura nao confere", { chavesConfiguradas: webhookKeys.length });
    return new Response(null, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  if (sandboxOrder) {
    // Orders de teste não autorizam alterações de inscrição ou de saldo.
    if (body?.type !== "order" || typeof body.data?.id !== "string" ||
        body.data.id.toLowerCase() !== id.toLowerCase()) {
      return new Response(null, { status: 400 });
    }
    console.info("MP checkout webhook: Order de teste autenticada, sem liquidação");
    return new Response(null, { status: 200 });
  }
  if (body?.type !== "payment") return new Response(null, { status: 200 });
  const reference = url.searchParams.get("ref") ?? "";
  const oauth = url.searchParams.get("oauth") === "1";
  const chargeFilter = "?referencia=eq.";
  // The URL hint can select the credential only. The signed payment ID and
  // the provider's external reference still identify the charge to reconcile.
  let hint;
  if (oauth) {
    if (!uuid.test(reference)) return new Response(null, { status: 200 });
    [hint] = await database(chargeTable + chargeFilter + reference);
    if (!hint?.emitido_via_oauth || !hint.vendedor_id || hint.vendedor_id !== testScope(hint.organizacao_id)?.seller) return new Response(null, { status: 200 });
  }
  const connection = oauth ? await oauthConnection(hint.organizacao_id, hint.vendedor_id) : null;
  const headers = oauth && !connection ? null : await paymentHeaders(connection, hint?.organizacao_id);
  if (!headers) return new Response(null, { status: 503 });
  const payment = await paymentById(id, headers);
  if (!payment) {
    // The payment can take time to appear in the API. Request another delivery for a known reference.
    if (oauth) return new Response(null, { status: 503 });
    const [known] = uuid.test(reference) ? await database(chargeTable + "?select=referencia&referencia=eq." +
      reference + "&organizacao_id=eq." + pilotOrganization + "&vendedor_id=eq." + pilotSellerId) : [];
    return new Response(null, { status: known ? 503 : 200 });
  }
  if (String(payment?.id) !== id || !uuid.test(payment?.external_reference ?? "")) {
    return new Response(null, { status: 200 });
  }
  // Only the reference returned by Mercado Pago for the signed payment ID identifies a charge.
  const [charge] = await database(chargeTable + "?referencia=eq." + payment.external_reference);
  if (!charge || (oauth && charge.referencia !== hint.referencia) || !paymentMatches(payment, charge)) return new Response(null, { status: 200 });
  if (!charge.preferencia_id || !!charge.emitido_via_oauth !== oauth) return new Response(null, { status: 503 });
  await applyPayment(payment, charge, headers);
  return new Response(null, { status: 200 });
}

async function recoverPreference(reference: string, headers: Record<string, string>) {
  const query = new URLSearchParams({ external_reference: reference, limit: "2" });
  const list = await requestJson(mercadoPago + "/checkout/preferences/search?" + query, { headers });
  const entries = Array.isArray(list?.elements) ? list.elements : [];
  if (entries.length !== 1 || !preferenceId.test(entries[0]?.id ?? "")) return null;
  return requestJson(mercadoPago + "/checkout/preferences/" + entries[0].id, { headers });
}

async function inscriptionCheckout(user: string, body: any) {
  const id = body.inscricao;
  if (typeof id !== "string" || !uuid.test(id)) return json({ erro: "Inscrição inválida." }, 400);
  const ins = await database("/rest/v1/rpc/mp_dados_inscricao_teste", {
    method: "POST", body: JSON.stringify({ p_inscricao: id, p_dono: user }),
  });
  if (!ins?.edicoes) return json({ erro: "Inscrição indisponível." }, 404);
  const edition = ins.edicoes;
  const org = edition.organizacao_id;
  const scope = testScope(org);
  if (!scope) return json({ disponivel: false });
  const filter = "?inscricao_id=eq." + id;
  const [[saved], [organization], [legacy]] = await Promise.all([
    database(chargeTable + filter),
    database("/rest/v1/organizacoes?select=id&id=eq." + org + "&status=eq.ativa"),
    database(legacyChargeTable + filter + "&select=preferencia_id,referencia,vendedor_id"),
  ]);
  let charge = saved;
  const price = ins.valor_combinado ?? (ins.dia_unico && edition.preco_dia != null ? edition.preco_dia
    : ins.tamanho === "unico" ? edition.preco_unico : ins.tamanho === "3m" ? edition.preco_3m : edition.preco_2m);
  const total = Math.round(Number(price) * 100);
  const eligible = !!organization && ins.status === "confirmada" && !ins.isento && !ins.pago && !ins.pago_sinal &&
    !(Number(ins.valor_pago) > 0) && !(Number(ins.credito_usado) > 0) && !ins.tem_comprovante &&
    !edition.gratuita && !edition.cancelada_em && Number.isSafeInteger(total) && total > 0 && total <= 2147483647;
  const oauth = charge ? !!charge.emitido_via_oauth : scope.editions.includes(ins.edicao_id);
  const seller = oauth ? scope.seller : pilotSellerId;
  const connection = oauth && eligible && webhookKeys.length ? await oauthConnection(org, seller, !!charge) : null;
  const active = webhookKeys.length > 0 && (oauth ? !!connection : org === pilotOrganization && !!pilotTestToken) &&
    (!charge || (charge.vendedor_id === seller && charge.organizacao_id === org));
  const response = (checkout?: string) => json({
    disponivel: eligible && active,
    aprovado: charge?.situacao === "confirmado",
    situacao: charge?.situacao ?? "novo",
    total_centavos: charge?.total_centavos ?? total,
    ...(checkout && { checkout }),
  });
  if (body.acao === "inscricao-status" || !active || !eligible || charge?.aprovado_em) return response();
  const headers = await paymentHeaders(connection, org);
  if (!headers) return json({ erro: "A conta de vendedor de teste não pôde ser confirmada." }, 503);
  let created = false;
  if (charge?.preferencia_id) {
    await reconcile(charge, headers, body.pagamento);
    [charge] = await database(chargeTable + filter);
    if (charge?.total_centavos !== total && !charge?.aprovado_em) {
      await closePreference(charge.preferencia_id, headers);
      return json({ erro: "O valor da edição mudou. Peça à organização para conferir a cobrança antes de pagar." }, 409);
    }
    if (body.acao !== "inscricao-checkout" || !["novo", "recusado", "cancelado"].includes(charge?.situacao)) {
      return response();
    }
    const preference = await requestJson(mercadoPago + "/checkout/preferences/" + charge.preferencia_id, { headers });
    if (preference?.id !== charge.preferencia_id || String(preference?.collector_id) !== seller ||
        preference?.external_reference !== charge.referencia) {
      return json({ erro: "O Mercado Pago não confirmou a cobrança anterior." }, 502);
    }
    if (oauth || String(preference.metadata?.colanessa_teste_direto) === "true" || charge.situacao !== "novo" || charge.pagamento_id) {
      if (!preferenceMatches(preference, charge)) {
        return json({ erro: "A cobrança anterior precisa ser revisada antes de reabrir o checkout." }, 409);
      }
      return response(checkoutUrl(charge.checkout_url));
    }

    await closePreference(charge.preferencia_id, headers);
    const lookup = new URLSearchParams({ external_reference: charge.referencia, limit: "50" });
    const payments = await requestJson(mercadoPago + "/v1/payments/search?" + lookup, { headers });
    if (!Array.isArray(payments?.results) || payments.results.length) {
      return json({ erro: "A cobrança anterior precisa ser revisada antes de abrir outro checkout." }, 409);
    }

    const previous = charge;
    [charge] = await database(chargeTable + filter + "&referencia=eq." + previous.referencia +
      "&preferencia_id=eq." + previous.preferencia_id + "&situacao=eq.novo&pagamento_id=is.null&aprovado_em=is.null", {
      method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ referencia: crypto.randomUUID(), preferencia_id: null, checkout_url: null }),
    });
    if (!charge) return json({ erro: "A cobrança mudou. Consulte o estado da inscrição antes de pagar." }, 409);
    created = true;
  }
  if (body.acao !== "inscricao-checkout") return response();
  if (!charge && legacy?.preferencia_id) {
    if (org !== pilotOrganization) return json({ erro: "A cobrança anterior precisa ser revisada." }, 409);
    const legacyHeaders = await paymentHeaders();
    if (!legacyHeaders) return json({ erro: "A cobrança anterior precisa ser revisada." }, 409);
    if (legacy.vendedor_id !== pilotSellerId || !preferenceId.test(legacy.preferencia_id)) {
      return json({ erro: "A cobrança anterior precisa ser revisada antes de abrir outro checkout." }, 409);
    }
    const query = new URLSearchParams({ external_reference: legacy.referencia, limit: "50" });
    await closePreference(legacy.preferencia_id, legacyHeaders);
    const previous = await requestJson(mercadoPago + "/v1/payments/search?" + query, { headers: legacyHeaders });
    if (!Array.isArray(previous?.results) || previous.results.some((payment: any) =>
      !["rejected", "cancelled", "refunded", "charged_back"].includes(payment.status))) {
      return json({ erro: "A cobrança anterior precisa ser revisada antes de abrir outro checkout." }, 409);
    }
  }
  if (!charge) {
    [charge] = await database(chargeTable + "?on_conflict=inscricao_id", {
      method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({ inscricao_id: id, organizacao_id: org, vendedor_id: seller, total_centavos: total, emitido_via_oauth: oauth }),
    });
    if (!charge) return json({ erro: "O checkout está sendo preparado. Consulte novamente em instantes." }, 409);
    created = true;
  }
  if (charge.total_centavos !== total) return json({ erro: "O valor da inscrição mudou e precisa de revisão." }, 409);
  const attemptFilter = filter + "&referencia=eq." + charge.referencia + "&preferencia_id=is.null";
  let preference;
  if (created) {
    const returnUrl = app + "?" + new URLSearchParams({ abrir: "ed", id: ins.edicao_id, "mp-inscricao": "1" });
    const notificationUrl = webhookUrl + "?" + new URLSearchParams({
      ref: charge.referencia, source_news: "webhooks", ...(oauth && { oauth: "1" }),
    });
    // This test edition isolates the provider webhook from reconciliation on the buyer's return.
    const redirect = ins.edicao_id === webhookOnlyPilotEdition ? {} : {
      back_urls: { success: returnUrl, pending: returnUrl, failure: returnUrl },
      auto_return: "approved",
    };
    try {
      preference = await requestJson(mercadoPago + "/checkout/preferences", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json", "X-Idempotency-Key": charge.referencia },
        body: JSON.stringify({
          external_reference: charge.referencia, notification_url: notificationUrl,
          metadata: oauth ? { colanessa_teste_oauth: true } : { colanessa_teste_direto: true },
          items: [{ id, title: "Inscrição de teste no Cola Nessa", quantity: 1, currency_id: "BRL", unit_price: total / 100 }],
          ...redirect,
        }),
      });
    } catch (error) {
      if (error instanceof RequestError && [400, 401, 403, 422].includes(error.status)) {
        await database(chargeTable + attemptFilter, { method: "DELETE" });
      }
      throw error;
    }
  } else {
    preference = await recoverPreference(charge.referencia, headers);
    if (!preference) return json({ erro: "Checkout em confirmação. Consulte novamente antes de tentar pagar." }, 409);
  }
  if (!preferenceMatches(preference, charge)) {
    return json({ erro: "O Mercado Pago retornou uma preferência diferente da inscrição." }, 502);
  }
  const checkout = checkoutUrl(preference.init_point);
  await database(chargeTable + attemptFilter, {
    method: "PATCH", body: JSON.stringify({ preferencia_id: preference.id, checkout_url: checkout }),
  });
  return response(checkout);
}

async function operate(req: Request) {
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ erro: "Entre no Cola Nessa." }, 401);
  const userResponse = await fetch(db + "/auth/v1/user", {
    headers: { apikey: anon, Authorization: authorization }, signal: AbortSignal.timeout(5000),
  });
  if (!userResponse.ok) return json({ erro: "Entre no Cola Nessa." }, 401);
  const user = await userResponse.json();
  if (!uuid.test(user.id ?? "") || user.is_anonymous) return json({ erro: "Entre no Cola Nessa." }, 401);
  const body = await req.json().catch(() => null);
  if (["inscricao-status", "inscricao-checkout", "inscricao-consultar"].includes(body?.acao)) {
    return inscriptionCheckout(user.id, body);
  }
  const org = body?.organizacao;
  if (typeof org !== "string" || !uuid.test(org) || !["status", "conectar", "desconectar"].includes(body.acao)) {
    return json({ erro: "Dados do teste inválidos." }, 400);
  }
  if (!await canConnect(user.id, org)) return json({ erro: "Disponível à proprietária da organização ativa." }, 403);
  const filter = "?organizacao_id=eq." + org;
  if (body.acao === "conectar") {
    const { id: oauthClientId, secret: oauthClientSecret } = oauthApplication(org);
    if (!oauthClientId || !oauthClientSecret) {
      return json({ erro: "Credenciais OAuth ainda ausentes no Supabase." }, 503);
    }
    const state = crypto.randomUUID() + crypto.randomUUID();
    await database(attempts + "?on_conflict=organizacao_id", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({
        estado_hash: await stateHash(state), organizacao_id: org, user_id: user.id,
        expira_em: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      }),
    });
    const url = new URL("https://auth.mercadopago.com.br/authorization");
    url.search = new URLSearchParams({
      client_id: oauthClientId, response_type: "code", platform_id: "mp", redirect_uri: callback, state,
      ...(testScope(org) && { scope: "offline_access read write" }),
    }).toString();
    return json({ autorizacao: url.href });
  }

  const [row] = await database(connections + filter + "&select=vendedor_id,expira_em,token_cifrado");
  const seller = testScope(org)?.seller;
  const state = typeof row?.token_cifrado === "string" ? connectionState(row.token_cifrado) : null;
  const linked = !!seller && row?.vendedor_id === seller && !!state?.value.startsWith(pilotOAuthPrefix);
  if (body.acao === "desconectar") {
    if (!linked || state!.paused) return json({ desconectada: true });
    if (state!.leaseUntil > Date.now()) return json({ erro: "A renovação está em andamento. Tente novamente." }, 409);
    const [saved] = await updateOAuth(org, row.token_cifrado, { token_cifrado: pausedPrefix + state!.value });
    return saved ? json({ desconectada: true }) : json({ erro: "A conexão mudou. Tente novamente." }, 409);
  }
  const active = seller ? linked && !state!.paused &&
    (Date.parse(row.expira_em) > Date.now() || state!.value.startsWith(renewablePrefix)) : activeConnection(row);
  return json({ conectada: active, vendedor: active ? row.vendedor_id : null, pode_desconectar: linked && !state!.paused });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const url = new URL(req.url);
  if (url.pathname.endsWith("/pagamentos")) {
    try {
      return await paymentWebhook(req, url);
    } catch (error) {
      console.warn("Falha ao reconciliar webhook do Mercado Pago", { status: error instanceof RequestError ? error.status : null });
      return new Response(null, { status: 503 });
    }
  }
  if (req.method === "GET") {
    try { return await receive(new URL(req.url)); } catch { return back("erro"); }
  }
  if (req.method !== "POST") return json({ erro: "Método inválido." }, 405);
  try { return await operate(req); } catch (error) {
    const status = error instanceof RequestError ? error.status : undefined;
    return json({ erro: "Não foi possível acessar o Mercado Pago de teste.", ...(status && { codigo: status }) }, 502);
  }
});

