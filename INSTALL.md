# Instalação da Plataforma Comercial com IA

A plataforma roda nas suas contas: as telas no Cloudflare, e o banco e as funções no Supabase.

## 1. Antes de começar

Crie as três contas, de preferência com o mesmo e-mail:

- **GitHub**, onde fica a sua cópia do código. Se o repositório da plataforma for privado, aceite antes o convite que chega por e-mail.
- **Cloudflare**, onde a plataforma fica no ar.
- **Supabase**, onde ficam o banco e as funções.

A chave da IA (OpenAI, Anthropic ou Gemini) e o WhatsApp entram depois, com a plataforma já aberta.

## 2. Instalar

1. **Copie o código.** No repositório da plataforma, clique em **Use this template › Create a new repository**. Escolha a sua conta e deixe como **Private**.
2. **Publique no Cloudflare.** Em **Workers & Pages**, crie uma aplicação a partir do GitHub, autorize o acesso e escolha o repositório que você criou. Confira os dois comandos e publique:
   - Build: `npm run build`
   - Deploy: `npx wrangler deploy`
3. **Abra o endereço** que o Cloudflare mostrou. Ele termina em `.workers.dev` e abre direto na tela de instalação.
4. **Cole o token do Supabase.** O link da própria tela leva até a página em que ele é criado.
5. **Escolha o seu e-mail e a sua senha** e clique em **Instalar**. Deixe a aba aberta até terminar.

A instalação cria um projeto novo no Supabase, o banco, as funções e o seu acesso. Se algo falhar no meio, clique em **Tentar de novo**: ela continua de onde parou.

Faça a instalação logo depois de publicar. Enquanto ela não termina, quem abrir o endereço vê a tela de instalação. Depois que termina, essa tela não abre mais.

Próximo passo: [docs/CONFIGURAR.md](docs/CONFIGURAR.md), até a IA atender.

## 3. Se algo der errado

| O que aparece | O que fazer |
|---|---|
| O Supabase não aceitou esse token | Crie outro token e copie inteiro. Ele começa com `sbp_`. |
| Aviso de limite de projetos | O plano gratuito do Supabase limita os projetos ativos. Pause ou apague um que você não usa. |
| Esse projeto já tem dados | Escolha **Criar um projeto novo**. |
| A instalação parou no meio | Clique em **Tentar de novo**. Se a aba fechou, abra o endereço, cole o token e escolha, em **Onde instalar**, o projeto "Plataforma Comercial" que já foi criado. |

## 4. Depois de instalar

- **Equipe:** ninguém entra por cadastro. Convide cada pessoa na tela **Ajustes › Equipe**. Para o convite e a recuperação de senha chegarem por e-mail, ligue o Resend em **Ajustes › E-mail** ([passo a passo](docs/CONFIGURAR.md)).
- **Domínio próprio:** ligue o domínio no Cloudflare e acrescente `https://SEU-DOMINIO/**` no Supabase, em Authentication › URL Configuration › Redirect URLs. Troque também a Site URL.
- **Sua marca:** nome, cor e nome da IA ficam em `src/config/brand.ts`. O logo das telas é `public/brand-mark.png`, e o ícone da aba do navegador são `public/favicon.svg` e `public/favicon-32.png`. Troque os arquivos mantendo os nomes.
- **Não apague no Cloudflare** o Worker nem o Durable Object `Instalacao`. É nele que ficam as chaves do seu projeto.

### Atualizar o banco (para quem usa o terminal)

```bash
export SUPABASE_ACCESS_TOKEN=sbp_xxx
export PROJECT_REF=<ref-do-projeto>
npm run db:status        # só lê: mostra o que falta
npm run db:push          # aplica o que falta
npm run functions:deploy # publica as funções
```

O `/setup` e o `db:push` usam os mesmos dois registros (`public._bootstrap_state` e `supabase_migrations.schema_migrations`), então um sabe o que o outro já aplicou. Se o `db:push` parar com código 3, ele encontrou um banco sem registro e não mexeu em nada.

## 5. O que a camada CRM adiciona (resumo do schema)

`supabase/migrations/20260630120000_crm_layer.sql` cria, no schema
`whatsapp_hub`, ancorado em `contacts`:

- `pipelines` + `stages`: funis customizáveis (comercial / projeto / turma)
- `deals`: negócios (funil comercial)
- `projects` + `project_tasks`: entrega
- `courses` + `classes` + `enrollments`: educação
- `crm_activities`: tarefas / notas / follow-ups do funil
- `crm_ai_actions`: log auditável das ações da IA
- RPC `crm_promote_deal_to_project(deal_id)`: promove negócio ganho a projeto

RLS no padrão do hub: leitura para qualquer autenticado; escrita para
`admin`/`operator`.
