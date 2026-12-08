// Função "ler-planta": recebe a foto do rascunho do local e devolve a planta pronta pro app.
// Precisa do segredo ANTHROPIC_API_KEY no Supabase (Edge Functions → Secrets).
import { createClient } from "npm:@supabase/supabase-js@2.117.2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resp = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const AREAS = ["entrada", "outra", "musica", "tattoo", "kids", "pintura", "roleta"];

const INSTRUCOES = `Você transforma a foto de um rascunho ou planta de um local de feira numa planta em metros.

Sistema de coordenadas: retângulo do local com largura W (eixo x, da esquerda pra direita) e comprimento H (eixo y, de cima pra baixo), origem no canto de cima à esquerda, tudo em metros. Se o local não for retangular (formato de L, U, com recortes), W × H é o retângulo que envolve tudo, e as partes que não fazem parte do local viram itens "fora".

Leia as medidas escritas no rascunho. Se faltar alguma, estime pela proporção do desenho e avise em "avisos". Se te passarem W e H, use exatamente esses valores.

Marque SÓ o que não é espaço livre pra bancas:
- "fora": paredes grossas, partes que não pertencem ao local, recortes do formato, escadas, áreas sem uso. {"t":"fora","x","y","w","h"}
- "area": salas e espaços com função. Campos: "tipo" (um de: entrada, outra, musica, tattoo, kids, pintura, roleta) e "nome" curto (ex.: "Sala 1", "Banheiro", "Cozinha", "Palco"). Banheiro, cozinha, depósito e salas fechadas são tipo "outra". A porta de entrada principal é tipo "entrada": um retângulo de uns 2 m de largura por 1 m, colado na parede, no lugar da porta.
- "bloq": pilares, colunas, divisórias soltas no meio do salão (tamanho real, pilar comum 0,4 a 0,6 m). Campo "nome".
- "tomada": tomadas desenhadas. Só {"t":"tomada","x","y"}, encostadas na parede.
- "zona": partes ao ar livre. Campo "tipo": "externa" (pátio, jardim, varanda, área descoberta), "calcada" (calçada) ou "pista" (a parte da rua onde passam carros). Numa rua, desenhe as calçadas e a pista como faixas separadas. Num lugar só coberto, não use zona.
- Peças de rua são "bloq" com "rua" e "nome": {"t":"bloq","rua":"poste|arvore|faixa|garagem|banco|lixeira|hidrante|ponto", "nome":"Poste"...}. Poste, hidrante e lixeira ~0,4 m; árvore ~1,2 m; faixa de pedestre e entrada de garagem ~3 m de largura. Só marque o que aparece no desenho.

NÃO desenhe vagas, bancas nem corredores: o app calcula isso depois.
Todos os retângulos precisam ficar dentro de 0 ≤ x, x+w ≤ W, 0 ≤ y, y+h ≤ H. Use no máximo uma casa decimal.

Responda SÓ com um JSON, sem texto antes ou depois:
{"W": número, "H": número, "itens": [...], "avisos": ["frase curta em português sobre o que você não teve certeza"]}
Se a imagem não for um rascunho ou planta de um lugar, responda {"erro":"explique em uma frase"}.`;

const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? Math.round(v * 100) / 100 : null);

const ZONAS = ["externa", "calcada", "pista"];
const RUA = ["poste", "arvore", "faixa", "garagem", "banco", "lixeira", "hidrante", "ponto"];
const RUA_NOME: Record<string, string> = { poste: "💡 Poste", arvore: "🌳 Árvore", faixa: "🚸 Faixa de pedestre", garagem: "🚗 Entrada de garagem", banco: "🪑 Banco", lixeira: "🗑️ Lixeira", hidrante: "🧯 Hidrante", ponto: "🚏 Ponto de ônibus" };

function limpa(bruto: any, Wd?: number | null, Hd?: number | null) {
  const W = Wd || num(bruto?.W), H = Hd || num(bruto?.H);
  if (!W || !H || W < 2 || H < 2 || W > 400 || H > 400) return null;
  const dentro = (i: any) => {
    let x = num(i.x) ?? 0, y = num(i.y) ?? 0, w = num(i.w) ?? 0, h = num(i.h) ?? 0;
    x = Math.max(0, Math.min(W, x)); y = Math.max(0, Math.min(H, y));
    w = Math.round(Math.min(w, W - x) * 100) / 100; h = Math.round(Math.min(h, H - y) * 100) / 100;
    return { x, y, w, h };
  };
  const itens: any[] = [];
  for (const i of Array.isArray(bruto?.itens) ? bruto.itens.slice(0, 120) : []) {
    if (!i || typeof i !== "object") continue;
    if (i?.t === "tomada") { const x = num(i.x), y = num(i.y); if (x != null && y != null) itens.push({ t: "tomada", x: Math.max(0, Math.min(W, x)), y: Math.max(0, Math.min(H, y)) }); continue; }
    const r = dentro(i); if (r.w < 0.1 || r.h < 0.1) continue;
    if (i?.t === "fora") itens.push({ t: "fora", ...r, fixo: true });
    else if (i?.t === "bloq") {
      const rua = RUA.includes(i.rua) ? i.rua : null;
      itens.push({ t: "bloq", ...r, nome: String(i.nome || (rua ? RUA_NOME[rua] : "Pilar")).slice(0, 30), ...(rua ? { rua } : {}) });
    }
    else if (i?.t === "zona" && ZONAS.includes(i.tipo)) itens.push({ t: "zona", tipo: i.tipo, ...r });
    else if (i?.t === "area") {
      const tipo = AREAS.includes(i.tipo) ? i.tipo : "outra";
      itens.push({ t: "area", tipo, nome: String(i.nome || "").slice(0, 30), ...r, ...(tipo === "outra" ? { fixo: true } : {}) });
    }
  }
  const avisos = (Array.isArray(bruto?.avisos) ? bruto.avisos : []).map((a: unknown) => String(a).slice(0, 200)).slice(0, 8);
  return { W, H, itens, avisos };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resp({ erro: "Use POST" }, 405);
  const chave = Deno.env.get("ANTHROPIC_API_KEY");
  if (!chave) return resp({ erro: "A leitura por IA ainda não foi configurada (falta a chave da IA no Supabase)." }, 503);

  // quem chama precisa estar logado e organizar alguma feira
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user || u.user.is_anonymous) return resp({ erro: "Entre na sua conta pra usar a leitura por IA." }, 401);

  let corpo: any;
  try { corpo = await req.json(); } catch { return resp({ erro: "Pedido inválido" }, 400); }
  const m = typeof corpo?.imagem === "string" &&
    /^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/]+={0,2})$/i.exec(corpo.imagem);
  if (!m) return resp({ erro: "Mande a foto do rascunho" }, 400);
  if (m[2].length > 7_000_000) return resp({ erro: "Foto grande demais" }, 413);
  const { data: vinculo, error: erroVinculo } = await sb.from("membros_organizacao")
    .select("organizacao_id").eq("user_id", u.user.id).limit(1).maybeSingle();
  if (erroVinculo) return resp({ erro: "Não foi possível verificar seu vínculo com a organização." }, 503);
  if (!vinculo) return resp({ erro: "Leitura disponível para a organização do evento." }, 403);

  const uso = await sb.rpc("registrar_uso_ia", { p_limite: 15 });
  if (uso.error?.code === "42501") return resp({ erro: "Leitura disponível para a organização do evento." }, 403);
  if (uso.error) return resp({ erro: "Leitura indisponível agora. Confira seu limite diário e tente novamente." }, 429);
  const Wd = num(corpo?.W), Hd = num(corpo?.H);
  const vaga = Array.isArray(corpo?.vaga) ? corpo.vaga.map(num) : [2, 1.3];

  const pedido = `${Wd && Hd ? `O local mede ${Wd} m de largura por ${Hd} m de comprimento (use esses valores).` : "Descubra as medidas do local pelo rascunho."} As bancas medem ${vaga[0] || 2} × ${vaga[1] || 1.3} m (só pra referência de escala; não desenhe bancas).`;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": chave, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("MODELO") || "claude-sonnet-5-5",
      max_tokens: 6000,
      system: INSTRUCOES,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } },
        { type: "text", text: pedido },
      ] }],
    }),
  });
  if (!r.ok) {
    console.error("IA falhou", r.status);
    return resp({ erro: "A IA não respondeu agora. Tente de novo em instantes." }, 502);
  }
  const j = await r.json();
  const texto = (j?.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  const a = texto.indexOf("{"), b = texto.lastIndexOf("}");
  let bruto: any = null;
  try { bruto = JSON.parse(texto.slice(a, b + 1)); } catch { /* resposta fora do formato */ }
  if (bruto?.erro) return resp({ erro: String(bruto.erro).slice(0, 200) }, 422);
  const planta = bruto && limpa(bruto, Wd, Hd);
  if (!planta) return resp({ erro: "A IA não conseguiu entender o rascunho. Tente uma foto mais nítida, de cima, com as medidas escritas." }, 422);
  return resp(planta);
});
