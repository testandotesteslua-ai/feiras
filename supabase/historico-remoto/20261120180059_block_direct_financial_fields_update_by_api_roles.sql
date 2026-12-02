CREATE OR REPLACE FUNCTION public.bloquear_edicao_direta_campos_financeiros()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
 IF current_user IN ('authenticated','anon') AND (
 OLD.pago IS DISTINCT FROM NEW.pago OR
 OLD.pago_sinal IS DISTINCT FROM NEW.pago_sinal OR
 OLD.valor_pago IS DISTINCT FROM NEW.valor_pago OR
 OLD.isento IS DISTINCT FROM NEW.isento OR
 OLD.cancel_valor IS DISTINCT FROM NEW.cancel_valor OR
 OLD.credito_destino IS DISTINCT FROM NEW.credito_destino
 ) THEN
  RAISE EXCEPTION 'Campos financeiros devem ser alterados por operacao autorizada';
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bloquear_edicao_direta_campos_financeiros() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS bloquear_edicao_direta_campos_financeiros_bu ON public.inscricoes;
CREATE TRIGGER bloquear_edicao_direta_campos_financeiros_bu
BEFORE UPDATE OF pago,pago_sinal,valor_pago,isento,cancel_valor,credito_destino
ON public.inscricoes FOR EACH ROW EXECUTE FUNCTION public.bloquear_edicao_direta_campos_financeiros();
