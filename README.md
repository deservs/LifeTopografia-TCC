# LifeTopografia

Aplicação web da LifeTopografia para atendimento de clientes e gestão de serviços de topografia. O projeto reúne um frontend em React, um servidor Fastify e integração com Supabase. Clientes autenticados podem conversar com a equipe, enviar documentos e acompanhar etapas do serviço. Há também áreas de administração e uma ferramenta para extrair dados de matrículas em PDF e gerar arquivos DXF.

## Funcionalidades

- Páginas públicas de início, sobre, serviços e FAQ.
- Cadastro, login, recuperação e definição de senha, com autenticação do Supabase e verificação Turnstile.
- Área autenticada com perfil e chat para conversar com a equipe e compartilhar arquivos.
- Ferramentas administrativas para consultar usuários e gerenciar permissões e membros de empresas.
- Leitura de matrículas PDF no navegador: tenta extrair texto nativo e permite OCR com PaddleOCR; os dados tratados podem ser usados para gerar DXF.
- Tela de pagamento integrada ao SDK do Mercado Pago. A configuração do checkout e a confirmação da transação dependem de chaves válidas e do fluxo de pagamento disponível na conta.

O estado do banco depende das migrações em `supabase/migrations/` e da configuração do projeto Supabase conectado. A existência dos arquivos de migração não confirma que foram aplicados ao ambiente remoto.

## Rotas

| Rota | Acesso | Descrição |
| --- | --- | --- |
| `/` | Público | Página inicial. |
| `/sobre` | Público | Apresentação da empresa. |
| `/servicos` | Público | Serviços de topografia. |
| `/faq` | Público | Perguntas frequentes. |
| `/cadastrar`, `/login` | Visitante | Cadastro e autenticação. Usuários autenticados são direcionados pela proteção de rota. |
| `/perfil` | Autenticado | Perfil, conta e recursos de membros. |
| `/chat` | Autenticado | Conversas e troca de arquivos com a equipe. |
| `/pagamento` | Autenticado | Checkout de serviços. |
| `/definir-senha` | Autenticado | Definição de senha. |
| `/gerar-dxf` | Administrador | Ferramenta para processar matrícula e gerar DXF. |
| `/admin/usuarios`, `/admin/check-user` | Administrador | Consulta e verificação administrativa de usuários. |

Rotas legadas `/sobre-nos` e `/about` redirecionam para `/sobre`; `/FAQ` redireciona para `/faq`. Rotas desconhecidas exibem uma página 404.

## Requisitos

- Node.js e npm.
- Projeto Supabase configurado, incluindo Auth e o esquema necessário pelas migrações.
- Credenciais para os serviços usados no ambiente: Supabase, Cloudflare Turnstile e R2. O envio de e-mail usa Resend; o checkout usa Mercado Pago.

## Configuração local

1. Instale as dependências:

   ```bash
   npm install
   ```

2. Copie `.env.example` para `.env` e preencha as credenciais. O frontend usa `VITE_` para as variáveis que são expostas ao navegador; nunca coloque chaves secretas com esse prefixo.

   Variáveis do frontend validadas em `src/lib/env.ts`:

   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_PUBLISHABLE_KEY`
   - `VITE_MERCADO_PAGO_PUBLIC_KEY`
   - `VITE_R2_PUBLIC_URL`
   - `VITE_TURNSTILE_SITE_KEY`

   O backend valida as credenciais do Supabase e do R2 na inicialização. `RESEND_API_KEY`, credenciais do Mercado Pago, `FRONTEND_URL` e `PORT` são usadas conforme os recursos habilitados. Consulte `server/src/config/env.ts` e `.env.example` para a lista e os valores padrão.

3. Inicie o frontend:

   ```bash
   npm run dev
   ```

4. Em outro terminal, inicie a API:

   ```bash
   npm run dev:server
   ```

O Vite fica, por padrão, em `http://localhost:5173` e encaminha `/api` para `http://localhost:3001`. O Fastify usa a porta `3001` por padrão.

## Comandos disponíveis

```bash
npm run dev           # frontend em desenvolvimento
npm run dev:server    # API Fastify em modo de desenvolvimento
npm run build         # verificação TypeScript e build do frontend
npm run build:server  # build do servidor
npm run lint          # análise estática
npm run preview       # prévia do build do frontend
npm run start:server  # inicia o servidor compilado
```

## Processamento de PDF e geração de DXF

A ferramenta fica em `/gerar-dxf` e é restrita a administradores. O pipeline do navegador usa PDF.js para ler páginas e o texto nativo quando disponível; o usuário também pode solicitar reconhecimento visual com PaddleOCR. As rotinas em `src/utils/pdfConversor/` sanitizam e validam os dados geométricos antes de montar o DXF. Os modelos do OCR ficam em `public/models/ocr/` e os recursos do ONNX Runtime em `public/wasm/`.

## Estrutura do projeto

| Caminho | Conteúdo |
| --- | --- |
| `src/container/` | Páginas e fluxos da aplicação. |
| `src/components/` | Componentes reutilizáveis e elementos de layout. |
| `src/context/` | Estado compartilhado, incluindo autenticação. |
| `src/lib/` | Clientes e integrações do frontend. |
| `src/utils/` | Utilitários de PDF, geometria e geração de DXF. |
| `server/src/` | API Fastify, autenticação, chat, serviços, administração e integrações. |
| `supabase/migrations/` | Migrações versionadas do banco. |
| `supabase/` | Configuração e dados de seed do Supabase local. |
| `public/` | Arquivos estáticos, modelos de OCR e WASM. |

## Observações

- Algumas integrações precisam de credenciais e configuração correspondentes no ambiente antes de funcionar localmente ou em produção.
- O checkout requer uma chave pública válida do Mercado Pago; o backend também aceita credenciais privadas, mas a tela de checkout não substitui a validação da transação no servidor.
- Não há garantia de que as migrações locais estejam sincronizadas com o banco remoto. Confira o ambiente Supabase antes de aplicar alterações.
