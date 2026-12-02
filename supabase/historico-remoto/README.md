# Histórico aplicado no Supabase

Este diretório conserva o SQL recuperado do histórico oficial de `plataforma-feiras` com o número registrado no banco. A coleta de 2 de dezembro de 2026 encontrou 76 versões, das quais 17 já tinham a mesma versão em `supabase/migrations`. Das outras 59, este diretório contém 58. A versão `20261119192158` ficou somente no Supabase por conter um identificador de conta administrativa fixo.

Os arquivos são uma referência para reconciliação, fora do diretório processado pela CLI. O histórico remoto inclui versões equivalentes por nome a arquivos locais com timestamps diferentes, e cinco versões locais estão ausentes sob o mesmo número no histórico remoto. Antes de mover arquivos para `supabase/migrations`, confira a equivalência e a ordem de dependências. A coleta não aplicou nem reparou migrações no banco.
