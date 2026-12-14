-- Reconciliar também instalações que já receberam a correção manual.
revoke execute on function public.org_da_pre(uuid) from public, authenticated;
drop policy if exists "comprovantes pre: equipe envia" on storage.objects;
create policy "comprovantes pre: equipe envia" on storage.objects for insert to authenticated
with check (bucket_id='comprovantes' and split_part(name,'/',1)='pre'
  and public.cn_acesso_comprovante(name,true));
drop policy if exists "comprovantes pre: equipe lê" on storage.objects;
create policy "comprovantes pre: equipe lê" on storage.objects for select to authenticated
using (bucket_id='comprovantes' and split_part(name,'/',1)='pre'
  and public.cn_acesso_comprovante(name,false));
drop policy if exists "fotos: dono lê" on storage.objects;
create policy "fotos: dono lê" on storage.objects for select to authenticated
using (bucket_id='fotos-marcas' and split_part(name,'/',1)=(select auth.uid())::text);
