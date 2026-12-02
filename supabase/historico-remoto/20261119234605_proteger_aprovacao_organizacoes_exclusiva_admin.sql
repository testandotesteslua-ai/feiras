CREATE OR REPLACE FUNCTION public.proteger_status_organizacao()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
 IF NEW.status IS DISTINCT FROM OLD.status AND NOT public.is_admin() THEN
  RAISE EXCEPTION 'Somente a administração da plataforma pode alterar o status da organização';
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proteger_status_organizacao() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS proteger_status_organizacao_trigger ON public.organizacoes;
CREATE TRIGGER proteger_status_organizacao_trigger BEFORE UPDATE ON public.organizacoes
FOR EACH ROW EXECUTE FUNCTION public.proteger_status_organizacao();
REVOKE EXECUTE ON FUNCTION public.definir_status_organizacao(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.definir_status_organizacao(uuid,text) TO authenticated;
