CREATE OR REPLACE FUNCTION public.bloquear_alteracao_direta_confirmacao_reembolso()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
 IF OLD.reembolsado_em IS DISTINCT FROM NEW.reembolsado_em
    AND current_user IN ('authenticated','anon') THEN
   RAISE EXCEPTION 'Confirmacao de reembolso nao pode ser alterada diretamente';
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bloquear_alteracao_direta_confirmacao_reembolso() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS bloquear_alteracao_direta_confirmacao_reembolso_bu ON public.inscricoes;
CREATE TRIGGER bloquear_alteracao_direta_confirmacao_reembolso_bu
BEFORE UPDATE OF reembolsado_em ON public.inscricoes
FOR EACH ROW EXECUTE FUNCTION public.bloquear_alteracao_direta_confirmacao_reembolso();
