CREATE TABLE IF NOT EXISTS public.reembolso_auditoria (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 inscricao_id uuid NOT NULL,
 alterado_em timestamptz NOT NULL DEFAULT now(),
 alterado_por uuid DEFAULT auth.uid(),
 valor_anterior timestamptz,
 valor_novo timestamptz,
 origem text NOT NULL DEFAULT 'alteracao_banco_nao_verificada'
);
ALTER TABLE public.reembolso_auditoria ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reembolso_auditoria FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.registrar_reembolso_auditoria()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
 IF OLD.reembolsado_em IS DISTINCT FROM NEW.reembolsado_em THEN
   INSERT INTO public.reembolso_auditoria(inscricao_id, alterado_por, valor_anterior, valor_novo)
   VALUES (NEW.id, auth.uid(), OLD.reembolsado_em, NEW.reembolsado_em);
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.registrar_reembolso_auditoria() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS registrar_reembolso_auditoria_au ON public.inscricoes;
CREATE TRIGGER registrar_reembolso_auditoria_au AFTER UPDATE OF reembolsado_em ON public.inscricoes
FOR EACH ROW EXECUTE FUNCTION public.registrar_reembolso_auditoria();
