import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

const seller = "3870233502";
const organization = "efbef4e2-687c-4d21-9dd6-502fc377bd71";
const inscription = "11111111-1111-4111-8111-111111111111";
const reference = "22222222-2222-4222-8222-222222222222";
const paymentId = "98765";
const signatureKey = "local-test-fixture";
const sourceSignatureKey = "local-source-fixture";
const legacySignatureKey = "local-legacy-fixture";
const edge = "https://test.invalid/functions/v1/mercado-pago-oauth-retorno";
const checkout = "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=123-abc";
const charge = {
  inscricao_id: inscription, organizacao_id: organization, vendedor_id: seller, referencia: reference,
  total_centavos: 1000, preferencia_id: "123-abc", checkout_url: checkout, situacao: "novo",
};
const preference = {
  id: charge.preferencia_id, external_reference: reference, collector_id: seller, marketplace_fee: 0,
  items: [{ id: inscription, currency_id: "BRL", quantity: 1, unit_price: 10 }],
  metadata: { colanessa_teste_direto: true }, init_point: checkout,
};

let handle;
globalThis.Deno = {
  env: { get: (name) => ({
    SUPABASE_URL: "https://supabase.invalid",
    MERCADO_PAGO_CLIENT_ID: "fixture-client",
    MERCADO_PAGO_CLIENT_SECRET: "fixture-secret",
    MERCADO_PAGO_MARKETPLACE_CLIENT_SECRET: "fixture-marketplace-secret",
    MERCADO_PAGO_TEST_ACCESS_TOKEN: "TEST-fixture",
    MERCADO_PAGO_CHECKOUT_SOURCE_WEBHOOK_SECRET: sourceSignatureKey,
    MERCADO_PAGO_CHECKOUT_WEBHOOK_SECRET: signatureKey,
    MERCADO_PAGO_WEBHOOK_TEST_SECRET: legacySignatureKey,
  })[name] },
  serve: (callback) => { handle = callback; },
};
await import("../supabase/functions/mercado-pago-oauth-retorno/index.ts");
const handlePayment = handle;
await import("../supabase/functions/asaas-sandbox/index.ts");
const handleAsaas = handle;

let oauthCiphertext;
test("OAuth da Feira A valida a conta de teste e registra a origem da credencial", async (t) => {
  for (const verifiedTestAccount of [false, true]) {
    let saved = false;
    t.mock.method(globalThis, "fetch", async (input, init) => {
      const url = new URL(input);
      if (url.pathname === "/rest/v1/mp_oauth_tentativas_teste") {
        return Response.json([{ organizacao_id: organization, user_id: inscription }]);
      }
      if (url.pathname === "/rest/v1/organizacoes") return Response.json([{ id: organization }]);
      if (url.pathname === "/rest/v1/mp_conexoes_teste") {
        if (init.method === "PATCH") {
          saved = true;
          oauthCiphertext = JSON.parse(init.body).token_cifrado;
          assert.match(oauthCiphertext, /^checkout-oauth:/);
          return new Response(null, { status: 204 });
        }
        return Response.json([{ vendedor_id: seller }]);
      }
      if (url.pathname === "/oauth/token") {
        const request = JSON.parse(init.body);
        assert.equal(request.test_token, "false");
        assert.equal(request.client_id, "6655504327390144");
        assert.equal(request.client_secret, "fixture-marketplace-secret");
        return Response.json({
          user_id: seller, live_mode: true, access_token: "APP_USR-oauth-fixture", expires_in: 3600,
        });
      }
      if (url.pathname === "/users/me") return Response.json({
        id: seller, tags: verifiedTestAccount ? ["test_user"] : [],
      });
      throw new Error("Chamada inesperada: " + url.pathname);
    });
    const response = await handlePayment(new Request(edge + "?code=fixture&state=" + reference + inscription));
    assert.equal(response.status, 303);
    assert.equal(new URL(response.headers.get("location")).searchParams.get("mp-conexao"),
      verifiedTestAccount ? "conectada" : "ambiente");
    assert.equal(saved, verifiedTestAccount);
    t.mock.restoreAll();
  }
});

function webhook({
  ref = reference, status = "approved", signingKey = signatureKey, localCharge = charge, amount = 10,
} = {}) {
  const actions = [];
  const ts = String(Date.now());
  const requestId = "fixture-request";
  const digest = createHmac("sha256", signingKey)
    .update(`id:${paymentId};request-id:${requestId};ts:${ts};`).digest("hex");
  const request = new Request(edge + "/pagamentos?" + new URLSearchParams({ "data.id": paymentId, ref }), {
    method: "POST",
    headers: { "x-request-id": requestId, "x-signature": `ts=${ts},v1=${digest}` },
    body: JSON.stringify({ type: "payment", user_id: "1" }),
  });
  const fetchMock = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/users/me") return Response.json({ id: seller, tags: ["test_user"] });
    if (url.pathname === "/v1/payments/" + paymentId) {
      return Response.json({
        id: paymentId, live_mode: false, currency_id: "BRL", collector_id: seller,
        external_reference: reference, transaction_amount: amount, status,
      });
    }
    if (url.pathname === "/rest/v1/mp_checkout_inscricoes") {
      assert.equal(url.searchParams.get("referencia"), "eq." + reference);
      return Response.json([localCharge]);
    }
    if (url.pathname === "/rest/v1/rpc/mp_registrar_pagamento_inscricao") {
      actions.push(JSON.parse(init.body));
      return Response.json(status === "approved" ? "confirmado" : "pendente");
    }
    if (url.pathname === "/checkout/preferences/" + charge.preferencia_id && init.method === "PUT") {
      return Response.json({});
    }
    throw new Error("Chamada inesperada: " + url.pathname);
  };
  return { request, actions, fetchMock };
}

test("webhook usa a referência consultada e mantém os estados do provedor", async (t) => {
  for (const status of ["approved", "pending", "rejected", "cancelled", "refunded", "charged_back"]) {
    const { request, actions, fetchMock } = webhook({ status, ref: inscription });
    t.mock.method(globalThis, "fetch", fetchMock);
    assert.equal((await handlePayment(request)).status, 200);
    assert.deepEqual(actions, [{
      p_referencia: reference, p_pagamento: paymentId, p_vendedor: seller,
      p_centavos: 1000, p_moeda: "BRL", p_teste: true, p_status: status,
    }]);
    t.mock.restoreAll();
  }
});

test("webhook aguarda a preferência e rejeita divergências financeiras", async (t) => {
  for (const [config, expected] of [
    [{ localCharge: { ...charge, preferencia_id: null } }, 503],
    [{ amount: 11 }, 200],
    [{ localCharge: { ...charge, vendedor_id: "1" } }, 200],
  ]) {
    const { request, actions, fetchMock } = webhook(config);
    t.mock.method(globalThis, "fetch", fetchMock);
    assert.equal((await handlePayment(request)).status, expected);
    assert.deepEqual(actions, []);
    t.mock.restoreAll();
  }
});

test("webhook aceita as chaves configuradas para origem, checkout e teste", async (t) => {
  for (const signingKey of [sourceSignatureKey, signatureKey, legacySignatureKey]) {
    const { request, actions, fetchMock } = webhook({ signingKey });
    t.mock.method(globalThis, "fetch", fetchMock);
    assert.equal((await handlePayment(request)).status, 200);
    assert.equal(actions.length, 1);
    t.mock.restoreAll();
  }
});

test("webhook rejeita assinatura incorreta antes de consultar dados", async (t) => {
  const { request } = webhook({ signingKey: "unconfigured-fixture" });
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Consulta com assinatura inválida"));
  assert.equal((await handlePayment(request)).status, 401);
  assert.equal(fetch.mock.callCount(), 0);
});

test("checkout reaberto exige preferência correspondente e sem comissão", async (t) => {
  const valid = { preference, status: 200, url: checkout };
  const withFee = { preference: { ...preference, marketplace_fee: 0.5 }, status: 409 };
  const withWrongItem = { preference: { ...preference, items: [{ ...preference.items[0], unit_price: 15 }] }, status: 409 };
  for (const fixture of [valid, withFee, withWrongItem]) {
    t.mock.method(globalThis, "fetch", async (input) => {
      const url = new URL(input);
      if (url.pathname === "/auth/v1/user") return Response.json({ id: inscription });
      if (url.pathname === "/rest/v1/rpc/mp_dados_inscricao_teste") {
        return Response.json({ status: "confirmada", edicoes: { organizacao_id: organization, preco_2m: 10 } });
      }
      if (url.pathname === "/rest/v1/mp_checkout_inscricoes") return Response.json([charge]);
      if (url.pathname === "/rest/v1/organizacoes") return Response.json([{ id: organization }]);
      if (url.pathname === "/rest/v1/mp_inscricoes_checkout_teste") return Response.json([]);
      if (url.pathname === "/users/me") return Response.json({ id: seller, tags: ["test_user"] });
      if (url.pathname === "/v1/payments/search") return Response.json({ results: [] });
      if (url.pathname === "/checkout/preferences/" + charge.preferencia_id) return Response.json(fixture.preference);
      throw new Error("Chamada inesperada: " + url.pathname);
    });
    const response = await handlePayment(new Request(edge, {
      method: "POST", headers: { Authorization: "Bearer fixture" },
      body: JSON.stringify({ acao: "inscricao-checkout", inscricao: inscription }),
    }));
    assert.equal(response.status, fixture.status);
    assert.equal((await response.json()).checkout, fixture.url);
    t.mock.restoreAll();
  }
});

test("Asaas recusa operações e encerra notificações legadas sem consultar dados", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Integração desativada fez consulta"));
  const url = "https://test.invalid/functions/v1/asaas-sandbox";
  assert.equal(handleAsaas(new Request(url, { method: "POST" })).status, 410);
  assert.equal(handleAsaas(new Request(url + "/webhook", { method: "POST" })).status, 204);
  assert.equal(handleAsaas(new Request(url, { method: "OPTIONS" })).status, 204);
  assert.equal(fetch.mock.callCount(), 0);
});

test("somente a edição OAuth exige o vínculo da organizadora para emitir novas preferências", async (t) => {
  const webhookEdition = "19c90905-8da5-43f9-99a3-c4b397da7118";
  const oauthEdition = "6a93aeac-57dd-4605-af48-76b86eea4ea9";
  const freshEdition = "6a98f37a-5be1-49e3-b0dd-5b23f32fdeba";
  for (const [edition, connected] of [
    [webhookEdition, false], [inscription, false], [oauthEdition, true], [oauthEdition, false],
    [freshEdition, true], [freshEdition, false],
  ]) {
    const oauth = [oauthEdition, freshEdition].includes(edition);
    const available = !oauth || connected;
    const pending = { ...charge, preferencia_id: null, emitido_via_oauth: oauth };
    let outbound;
    t.mock.method(globalThis, "fetch", async (input, init) => {
      const url = new URL(input);
      if (url.pathname === "/auth/v1/user") return Response.json({ id: inscription });
      if (url.pathname === "/rest/v1/rpc/mp_dados_inscricao_teste") {
        return Response.json({
          edicao_id: edition, status: "confirmada", edicoes: { organizacao_id: organization, preco_2m: 10 },
        });
      }
      if (url.pathname === "/rest/v1/organizacoes") return Response.json([{ id: organization }]);
      if (url.pathname === "/rest/v1/mp_inscricoes_checkout_teste") return Response.json([]);
      if (url.pathname === "/rest/v1/mp_conexoes_teste") {
        assert.equal(oauth, true);
        return Response.json([{
          vendedor_id: seller, expira_em: new Date(Date.now() + 3600000).toISOString(),
          token_cifrado: connected ? oauthCiphertext : "orders:legacy",
        }]);
      }
      if (url.pathname === "/rest/v1/mp_checkout_inscricoes") {
        if (init.method === "POST") {
          assert.equal(available, true);
          assert.equal(JSON.parse(init.body).emitido_via_oauth, oauth);
          return Response.json([pending]);
        }
        if (init.method === "PATCH") return new Response(null, { status: 204 });
        return Response.json([]);
      }
      if (url.pathname === "/users/me") return Response.json({ id: seller, tags: ["test_user"] });
      if (url.pathname === "/checkout/preferences" && init.method === "POST") {
        assert.equal(init.headers.Authorization, oauth ? "Bearer APP_USR-oauth-fixture" : "Bearer TEST-fixture");
        outbound = JSON.parse(init.body);
        return Response.json(preference);
      }
      throw new Error("Chamada inesperada: " + url.pathname);
    });
    const response = await handlePayment(new Request(edge, {
      method: "POST", headers: { Authorization: "Bearer fixture" },
      body: JSON.stringify({ acao: "inscricao-checkout", inscricao: inscription }),
    }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.disponivel, available);
    assert.equal(body.checkout, available ? checkout : undefined);
    if (!available) {
      assert.equal(outbound, undefined);
      t.mock.restoreAll();
      continue;
    }
    assert.deepEqual(outbound.metadata, oauth ? { colanessa_teste_oauth: true } : { colanessa_teste_direto: true });
    assert.equal(new URL(outbound.notification_url).searchParams.get("oauth"), oauth ? "1" : null);
    assert.equal(new URL(outbound.notification_url).searchParams.get("ref"), reference);
    if (edition === webhookEdition) {
      assert.equal("back_urls" in outbound, false);
      assert.equal("auto_return" in outbound, false);
    } else {
      assert.equal(outbound.auto_return, "approved");
      assert.equal(new URL(outbound.back_urls.success).searchParams.get("id"), edition);
    }
    t.mock.restoreAll();
  }
});


test("webhook de preferência OAuth consulta o pagamento com a credencial da organizadora", async (t) => {
  const localCharge = { ...charge, emitido_via_oauth: true };
  const { request, actions, fetchMock } = webhook({ localCharge });
  const url = new URL(request.url);
  url.searchParams.set("oauth", "1");
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const path = new URL(input).pathname;
    if (path === "/rest/v1/mp_conexoes_teste") return Response.json([{
      vendedor_id: seller, expira_em: new Date(Date.now() + 3600000).toISOString(),
      token_cifrado: oauthCiphertext,
    }]);
    if (path === "/users/me" || path.startsWith("/v1/payments/") || path.startsWith("/checkout/preferences/")) {
      assert.equal(init.headers.Authorization, "Bearer APP_USR-oauth-fixture");
    }
    return fetchMock(input, init);
  });
  assert.equal((await handlePayment(new Request(url, request))).status, 200);
  assert.equal(actions.length, 1);
});
