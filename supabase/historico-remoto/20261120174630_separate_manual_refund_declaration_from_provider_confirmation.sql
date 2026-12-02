CREATE TABLE IF NOT EXISTS public.reembolso_controle (
 inscricao_id uuid PRIMARY KEY REFERENCES public.inscricoes(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','declarado_manual','confirmado_provedor')),
 atualizado_em timestamptz NOT NULL DEFAULT now(),
 atualizado_por uuid,
 confirmado_provedor_em timestamptz,
 provedor_referencia text,
 CONSTRAINT confirmado_exige_referencia CHECK (status <> 'confirmado_provedor' OR (confirmado_provedor_em IS NOT NULL AND nullif(provedor_referencia,'') IS NOT NULL))
);
ALTER TABLE public.reembolso_controle ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reembolso_controle FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.marcar_reembolsado(p_inscricao uuid,p_feito boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_membro(public.org_da_inscricao(p_inscricao)) THEN
  RAISE EXCEPTION 'Sem permissão';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.inscricoes WHERE id=p_inscricao AND credito_destino IS NULL) THEN
  RAISE EXCEPTION 'Inscrição inexistente ou reembolso não aplicável';
 END IF;
 INSERT INTO public.reembolso_controle(inscricao_id,status,atualizado_em,atualizado_por)
 VALUES (p_inscricao,CASE WHEN p_feito THEN 'declarado_manual' ELSE 'pendente' END,now(),auth.uid())
 ON CONFLICT (inscricao_id) DO UPDATE
 SET status=EXCLUDED.status, atualizado_em=now(), atualizado_por=auth.uid()
 WHERE public.reembolso_controle.status <> 'confirmado_provedor';
 IF NOT FOUND THEN RAISE EXCEPTION 'Reembolso já confirmado pelo provedor'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.marcar_reembolsado(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.marcar_reembolsado(uuid,boolean) TO authenticated;
