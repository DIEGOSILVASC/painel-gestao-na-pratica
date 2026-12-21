# Painel Gestão na Prática (v0)

Painel das empresas participantes do programa OTIMIZE Gestão na Prática.
Site estático (HTML, CSS e JavaScript) em GitHub Pages, com Supabase para login, banco e arquivos.

- Endereço: painel.otimizesolucoes.com.br
- Banco: projeto Supabase "OTIMIZE Painel" (organização Otimize Soluções)
- Segurança: toda regra de acesso fica no banco (Row Level Security). O site usa só a chave pública.
  A chave de serviço (service_role) nunca entra neste repositório.
- Materiais: ficam no armazenamento privado do Supabase, com link temporário por download. Nada é colocado aqui.
- `vendor/supabase.js`: biblioteca supabase-js 2.121.0 (cópia local, sem CDN).
