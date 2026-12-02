GRANT SELECT ON public.reembolso_controle TO authenticated;
DROP POLICY IF EXISTS "reembolso_controle: envolvidos consultam" ON public.reembolso_controle;
CREATE POLICY "reembolso_controle: envolvidos consultam" ON public.reembolso_controle
FOR SELECT TO authenticated
USING (EXISTS (
 SELECT 1 FROM public.inscricoes i
 WHERE i.id = inscricao_id
 AND (i.dono = (SELECT auth.uid()) OR public.is_membro(public.org_da_edicao(i.edicao_id)))
));
