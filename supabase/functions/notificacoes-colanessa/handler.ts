const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const messages: Record<string, string> = {
  teste: "Suas notificações estão funcionando!",
  admin_chat_resposta:
    "Uma nova mensagem chegou em um chamado. Confira na central administrativa.",
  chat_resposta:
    "O suporte Colanessa respondeu seu chamado. Confira a conversa no aplicativo.",
  admin_suporte: "Novo chamado de suporte. Confira na central administrativa.",
  admin_denuncia: "Nova denúncia recebida. Confira na central administrativa.",
  admin_falha_critica:
    "Um incidente técnico foi registrado. Confira na central administrativa.",
  admin_falha_pagamento:
    "Uma falha de pagamento foi registrada. Confira na central administrativa.",
  admin_falha_reembolso:
    "Uma falha de reembolso foi registrada. Confira na central administrativa.",
  admin_nova_org:
    "Uma nova organização foi cadastrada. Confira no painel administrativo.",
  alteracao:
    "O evento teve alterações de data, horário ou local. Confira no app.",
  lembrete_evento: "Seu evento acontece amanhã!",
  pedir_feedback: "Como foi o evento? Envie seu feedback.",
  novo_feedback: "Você recebeu um novo feedback.",
  reembolsado: "A organização registrou seu reembolso.",
  nova: "Uma nova inscrição foi recebida.",
  comprovante: "Há um novo comprovante para conferir.",
  reembolso: "Há uma solicitação de reembolso para conferir.",
  confirmada: "Sua inscrição foi confirmada.",
  mapa: "Confira a escolha de vaga no evento.",
  vaga: "Sua vaga foi atualizada pela organização.",
  cancelada: "Uma edição foi cancelada. Confira os detalhes no app.",
  inscricao_cancelada: "A organização cancelou sua inscrição. Confira o motivo e a devolução no app.",
  edicao_nova: "Há uma nova edição de um evento que você conhece.",
  abertura: "As inscrições de um evento que você conhece abriram.",
};

function reply(status: number, data: object) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}
async function sameSecret(a: string, b: string) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all(
    [a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))),
  );
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}
function allowed(endpoint: string) {
  try {
    const u = new URL(endpoint), h = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      (h === "fcm.googleapis.com" || h === "web.push.apple.com" ||
        h.endsWith(".web.push.apple.com") ||
        h === "push.services.mozilla.com" ||
        h.endsWith(".push.services.mozilla.com") ||
        h === "notify.windows.com" || h.endsWith(".notify.windows.com"));
  } catch {
    return false;
  }
}
type Config = {
  vapid_public: string | null;
  vapid_private: string | null;
  hook_secret: string;
};
type Job = {
  id: string;
  trava: string;
  evento: Record<string, unknown>;
  processados: string[];
};
type Device = { id: string; endpoint: string; p256dh: string; auth: string };

export function criarHandler(
  createClient: typeof import("npm:@supabase/supabase-js@2.49.4").createClient,
  webpush: typeof import("npm:web-push@3.6.7").default,
  env: (name: string) => string | undefined,
) {
  return async (req: Request) => {
    if (req.method !== "POST") return reply(405, { error: "method" });
    const hook = req.headers.get("x-hook") || "";
    if (hook.length !== 72) return reply(401, { error: "unauthorized" });
    const url = env("SUPABASE_URL"), key = env("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) return reply(503, { error: "not_configured" });
    const db = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    try {
      const { data: config, error } = await db.from("push_config").select(
        "vapid_public,vapid_private,hook_secret",
      ).eq("id", 1).single();
      if (error) return reply(503, { error: "configuration_failed" });
      if (
        !config?.hook_secret || !(await sameSecret(hook, config.hook_secret))
      ) return reply(401, { error: "unauthorized" });
      const raw = await req.text();
      if (raw.length > 4096) return reply(413, { error: "request_too_large" });
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply(400, { error: "bad_request" });
      }
      if (body?.tipo === "processar_fila") {
        if (!config.vapid_public || !config.vapid_private) {
          return reply(503, { error: "not_configured" });
        }
        let processados = 0;
        const limite = Date.now() + 30000;
        while (processados < 5 && Date.now() < limite) {
          const { data, error } = await db.rpc("cn_push_proximo");
          if (error) return reply(503, { error: "queue_unavailable" });
          const job = data as Job | null;
          if (!job) break;
          let concluido = false;
          try {
            const response = await entregar(job.evento, config, job, limite);
            concluido = response.status < 500;
          } catch { /* A trava será liberada com reagendamento. */ }
          const { data: gravado, error: saveError } = await db.rpc(
            "cn_push_progresso",
            {
              p_id: job.id,
              p_trava: job.trava,
              p_processados: [],
              p_concluido: concluido,
            },
          );
          if (saveError || !gravado) {
            return reply(503, { error: "queue_progress_failed" });
          }
          processados++;
        }
        return reply(200, { ok: true, processados });
      }
      return await entregar(body, config);
    } catch {
      return reply(503, { error: "delivery_failed" });
    }

    async function entregar(
      body: Record<string, unknown>,
      config: Config,
      job?: Job,
      limite = Infinity,
    ) {
      const tipo = body?.tipo;
      if (tipo === "inicializar") {
        if (!config.vapid_public && !config.vapid_private) {
          const v = webpush.generateVAPIDKeys();
          const { error: save } = await db.from("push_config").update({
            vapid_public: v.publicKey,
            vapid_private: v.privateKey,
          }).eq("id", 1).is("vapid_public", null).is("vapid_private", null);
          if (save) return reply(503, { error: "initialization_failed" });
        }
        return reply(200, { ok: true });
      }
      if (typeof tipo !== "string" || !Object.hasOwn(messages, tipo)) {
        return reply(400, { error: "bad_request" });
      }
      if (!config.vapid_public || !config.vapid_private) {
        return reply(503, { error: "not_configured" });
      }
      let users: string[] = [];
      let testEvent = false;
      if (body.teste_evento === true && tipo !== "teste") {
        if (
          typeof body.teste_user !== "string" || !uuid.test(body.teste_user)
        ) return reply(400, { error: "bad_request" });
        const { data: profile, error: profileError } = await db.from("perfis")
          .select("eh_admin").eq("id", body.teste_user).single();
        if (profileError || profile?.eh_admin !== true) {
          return reply(403, { error: "forbidden" });
        }
        users = [body.teste_user];
        testEvent = true;
      } else if (tipo === "teste") {
        if (
          typeof body.teste_user !== "string" || !uuid.test(body.teste_user)
        ) return reply(400, { error: "bad_request" });
        users = [body.teste_user];
      } else if (tipo === "admin_chat_resposta" || tipo === "chat_resposta") {
        if (
          typeof body.mensagem_id !== "string" || !uuid.test(body.mensagem_id)
        ) return reply(400, { error: "bad_request" });
        const { data: m, error: me } = await db.from("cn_mensagens").select(
          "chamado_id,autor_id,administracao",
        ).eq("id", body.mensagem_id).single();
        if (me || !m) return reply(404, { error: "message_not_found" });
        if (tipo === "admin_chat_resposta" && !m.administracao) {
          const { data, error } = await db.from("perfis").select("id").eq(
            "eh_admin",
            true,
          );
          if (error) return reply(503, { error: "recipients_failed" });
          users = (data || []).map((p) => p.id).filter((id) =>
            id !== m.autor_id
          );
        } else if (tipo === "chat_resposta" && m.administracao) {
          const { data: c, error } = await db.from("cn_chamados").select(
            "autor_id,organizacao_origem_id",
          ).eq("id", m.chamado_id).single();
          if (error) return reply(503, { error: "recipients_failed" });
          if (c?.autor_id && c.autor_id !== m.autor_id) {
            if (c.organizacao_origem_id) {
              const { data: member, error: memberError } = await db.from(
                "membros_organizacao",
              ).select("user_id")
                .eq("organizacao_id", c.organizacao_origem_id).eq(
                  "user_id",
                  c.autor_id,
                ).maybeSingle();
              if (memberError) {
                return reply(503, { error: "recipients_failed" });
              }
              if (!member) return reply(200, { ok: true, sent: 0, failed: 0 });
            }
            users = [c.autor_id];
          }
        }
      } else if (tipo.startsWith("admin_")) {
        const { data, error } = await db.from("perfis").select("id").eq(
          "eh_admin",
          true,
        );
        if (error) return reply(503, { error: "recipients_failed" });
        users = (data || []).map((p) => p.id);
      } else {
        if (
          typeof body.edicao_id !== "string" || !uuid.test(body.edicao_id) ||
          (body.inscricao_id != null &&
            (typeof body.inscricao_id !== "string" ||
              !uuid.test(body.inscricao_id)))
        ) return reply(400, { error: "bad_request" });
        const { data, error: recipients } = await db.rpc("push_destinatarios", {
          p_tipo: tipo,
          p_ins: body.inscricao_id ?? null,
          p_ed: body.edicao_id,
        });
        if (recipients) return reply(503, { error: "recipients_failed" });
        users = (data || []).map((r: { user_id: string }) => r.user_id);
      }
      let sent = 0, failed = 0, retry = false;
      const processados = new Set(job?.processados || []);
      const payload = JSON.stringify({
        title: testEvent ? "Colanessa · TESTE" : "Colanessa",
        body: messages[tipo],
        url: tipo === "inscricao_cancelada"
          ? "https://colanessa.pages.dev/?abrir=ed&id=" + encodeURIComponent(String(body.edicao_id))
          : "https://colanessa.pages.dev/",
        ...(job ? { tag: "cn-" + job.id } : {}),
      });
      for (let offset = 0; offset < users.length; offset += 50) {
        let batch = users.slice(offset, offset + 50);
        if (!testEvent && tipo !== "teste") {
          const { data: prefs, error: prefError } = await db.from(
            "push_preferencias",
          ).select("user_id").eq("tipo", tipo).eq("ativo", false).in(
            "user_id",
            batch,
          );
          if (prefError) return reply(503, { error: "preferences_failed" });
          const muted = new Set((prefs || []).map((p) => p.user_id));
          batch = batch.filter((u) => !muted.has(u));
          if (!batch.length) continue;
        }
        const { data: subs, error: subError } = await db.from("push_subs")
          .select("id,endpoint,p256dh,auth").in("user_id", batch);
        if (subError) return reply(503, { error: "subscriptions_failed" });
        const devices = (subs || []).filter((s) => !processados.has(s.id));
        for (let i = 0; i < devices.length; i += 8) {
          if (Date.now() >= limite) {
            return reply(503, { error: "delivery_budget", sent, failed });
          }
          const resultados = await Promise.all(
            devices.slice(i, i + 8).map((device) =>
              enviar(device, payload, config)
            ),
          );
          sent += resultados.filter((r) => r.resultado === "enviado").length;
          failed += resultados.filter((r) => r.resultado !== "enviado").length;
          if (resultados.some((r) => r.resultado === "transitorio")) {
            retry = true;
          }
          const concluidos = resultados.filter((r) =>
            r.resultado !== "transitorio"
          ).map((r) => r.id);
          if (job && concluidos.length) {
            const { data: gravado, error: saveError } = await db.rpc(
              "cn_push_progresso",
              {
                p_id: job.id,
                p_trava: job.trava,
                p_processados: concluidos,
                p_concluido: null,
              },
            );
            if (saveError || !gravado) {
              return reply(503, { error: "queue_progress_failed" });
            }
          }
        }
      }
      return reply(retry ? 503 : 200, { ok: !retry, sent, failed });
    }

    async function enviar(device: Device, payload: string, config: Config) {
      const id = device.id;
      if (!allowed(device.endpoint)) return { id, resultado: "permanente" };
      try {
        await webpush.sendNotification(
          {
            endpoint: device.endpoint,
            keys: { p256dh: device.p256dh, auth: device.auth },
          },
          payload,
          {
            TTL: 3600,
            timeout: 5000,
            vapidDetails: {
              subject: "https://colanessa.pages.dev/",
              publicKey: config.vapid_public!,
              privateKey: config.vapid_private!,
            },
          },
        );
        return { id, resultado: "enviado" };
      } catch (e) {
        const status = (e as { statusCode?: number })?.statusCode;
        if (status === 404 || status === 410) {
          await db.from("push_subs").delete().eq("id", id).eq(
            "endpoint",
            device.endpoint,
          );
        }
        const transitorio = !status || status === 408 || status === 425 ||
          status === 429 || status >= 500;
        return { id, resultado: transitorio ? "transitorio" : "permanente" };
      }
    }
  };
}
