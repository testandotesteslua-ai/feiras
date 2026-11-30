import { assinaturaValida, atender } from "./handler.ts";

function assert(ok: unknown, message: string) {
  if (!ok) throw new Error(message);
}

async function evento(id: string, segredo: string, ts = String(Date.now())) {
  const requestId = "cn-teste-1";
  const encoder = new TextEncoder();
  const chave = await crypto.subtle.importKey("raw", encoder.encode(segredo),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const assinatura = new Uint8Array(await crypto.subtle.sign("HMAC", chave,
    encoder.encode(`id:${id};request-id:${requestId};ts:${ts};`)));
  const hash = Array.from(assinatura, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return new Request("https://example.com/webhook?data.id=" + id, { method: "POST", headers: {
    "x-signature": `ts=${ts},v1=${hash}`, "x-request-id": requestId,
  } });
}

Deno.test("webhook comercial valida identificação, assinatura e tempo", async () => {
  const chave = "chave-ficticia";
  const request = await evento("123", chave);
  assert(await assinaturaValida(request, "123", chave), "Assinatura válida rejeitada");
  assert(!await assinaturaValida(request, "124", chave), "ID adulterado aceito");
  assert(!await assinaturaValida(request, "123", "outra-chave"), "Segredo inválido aceito");
  const antigo = await evento("123", chave, String(Date.now() - 11 * 60 * 1000));
  assert(!await assinaturaValida(antigo, "123", chave), "Assinatura vencida aceita");
});

Deno.test("checkout permanece indisponível sem ativação explícita", async () => {
  const anterior = Deno.env.get("CN_COMERCIAL_MP_TESTE");
  Deno.env.delete("CN_COMERCIAL_MP_TESTE");
  try {
    const resp = await atender(new Request("https://example.com", { method:"POST" }));
    assert(resp.status === 503, "Checkout ativo sem flag");
  } finally {
    if (anterior !== undefined) Deno.env.set("CN_COMERCIAL_MP_TESTE", anterior);
  }
});
