// The sandbox integration was retired. Acknowledge legacy deliveries without changing history.
Deno.serve((req) => {
  const headers = {
    "Access-Control-Allow-Origin": "https://colanessa.pages.dev",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
  };
  if (req.method === "OPTIONS" ||
      (req.method === "POST" && new URL(req.url).pathname.endsWith("/webhook"))) {
    return new Response(null, { status: 204, headers });
  }
  return Response.json({ erro: "A integração de teste com o Asaas foi encerrada." }, { status: 410, headers });
});
