CREATE TABLE IF NOT EXISTS public.auditoria_cancelamentos (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 edicao_id uuid NOT NULL,
 acao text NOT NULL CHECK (acao IN ('cancelamento','reabertura')),
 ator_id uuid,
 ocorrido_em timestamptz NOT NULL DEFAULT now(),
 motivo text,
 inscricoes_existentes integer NOT NULL DEFAULT 0
);
ALTER TABLE public.auditoria_cancelamentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auditoria_cancelamentos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.auditoria_cancelamentos TO authenticated;
CREATE POLICY "auditoria somente administradora" ON public.auditoria_cancelamentos FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE OR REPLACE FUNCTION public.registrar_auditoria_cancelamento()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF (OLD.cancelada_em IS NULL AND NEW.cancelada_em IS NOT NULL) OR (OLD.cancelada_em IS NOT NULL AND NEW.cancelada_em IS NULL) THEN
  INSERT INTO public.auditoria_cancelamentos(edicao_id,acao,ator_id,motivo,inscricoes_existentes)
  VALUES(NEW.id, CASE WHEN NEW.cancelada_em IS NULL THEN 'reabertura' ELSE 'cancelamento' END,
  auth.uid(), NEW.motivo_cancelamento,
  (SELECT count(*) FROM public.inscricoes WHERE edicao_id=NEW.id));
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.registrar_auditoria_cancelamento() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS auditar_cancelamento_edicao ON public.edicoes;
CREATE TRIGGER auditar_cancelamento_edicao AFTER UPDATE OF cancelada_em ON public.edicoes
FOR EACH ROW EXECUTE FUNCTION public.registrar_auditoria_cancelamento();
REVOKE EXECUTE ON FUNCTION public.cancelar_edicao(uuid,text,date,uuid,text,numeric) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.desfazer_cancelamento(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.escolher_cancelamento(uuid,text,text,text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.marcar_reembolsado(uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancelar_edicao(uuid,text,date,uuid,text,numeric),public.desfazer_cancelamento(uuid),public.escolher_cancelamento(uuid,text,text,text),public.marcar_reembolsado(uuid,boolean) TO authenticated;
