# Loja V5 — sessão persistente e gestão profissional

Mantém o design da V4 e os dados PostgreSQL existentes. Inclui login persistente, edição de catálogo, busca e filtros de pedidos, proteção contra operações duplicadas, alteração da senha pelo cliente e melhor fluxo de entrega digital.

## Atualizar a V4 que já está no Render

1. Antes da atualização, faça backup do banco de dados e confirme o repositório e o serviço existentes.
2. Extraia o ZIP e substitua os arquivos da aplicação no mesmo repositório `PurpleSensi/Minha-Loja`. Inclua os novos `auth.js`, `tests/` e lockfile. Não envie o ZIP, `node_modules` nem um arquivo `.env` real ao GitHub.
3. Continue usando o mesmo serviço do Render (`minhalojastore.onrender.com`) e o mesmo DATABASE_URL, APP_SECRET, credenciais administrativas e variáveis PagBank. Não crie outro serviço ou Blueprint. A atualização do banco é aditiva e automática: contas, catálogo, saldo, pedidos e arquivos da V4 são preservados no mesmo ambiente.
4. Aguarde o deploy e verifique o endereço /health. Faça login novamente uma única vez, pois as sessões antigas são substituídas.
5. Com PagBank em sandbox, confirme login, catálogo, pagamento fictício, entrega e painel. Se algum produto antigo aponta para a própria loja, edite o destino real em /gestao. Compras anteriores continuam com o destino registrado no momento da compra.

**Sessão persistente:** com “Manter conectado” marcado, o cliente permanece conectado por até 30 dias no mesmo navegador, inclusive após fechar e reabrir. No painel, marcar a opção mantém a sessão por até 12 horas; sem marcar, a sessão administrativa dura até 2 horas e usa cookie de sessão. Limpar os cookies, sair, trocar senha ou expirar a sessão exige novo login. Cada ambiente de pagamento tem sessões isoladas. Não são guardadas senhas no navegador.

**Nota:** os testes locais usam um banco PostgreSQL embarcado de teste e APIs de pagamentos simuladas. Consulte TESTES.md. A produção exige homologação com os provedores, hospedagem adequada, revisão das políticas comerciais e backups. Não há recuperação de senha por e-mail, verificação de e-mail ou processamento automatizado de estornos/chargebacks.

## 1. Publicar uma instalação nova (somente se ainda não tiver hospedagem)

1. Crie um repositório privado no [GitHub](https://github.com/new) e extraia este ZIP.
2. Envie **os arquivos e pastas extraídos** ao repositório (não envie o ZIP como único arquivo). Inclua arquivos ocultos `.gitignore` e `.env.example`. Nunca envie `.env`, credenciais nem tokens.
3. Crie um projeto separado para a loja no [Neon](https://console.neon.tech/). Copie a conexão PostgreSQL com pooling na opção Connect, mantendo o texto privado.
4. No [Render](https://dashboard.render.com/), escolha **New → Blueprint**, conecte o repositório e escolha o arquivo `render.yaml` na raiz. O Blueprint usa o plano Free para testes.
5. Preencha as variáveis solicitadas:
   - `DATABASE_URL`: conexão Neon privada do banco da loja.
   - `ADMIN_EMAIL`: seu e-mail de administração.
   - `ADMIN_PASSWORD`: senha forte e exclusiva, com pelo menos 12 caracteres.
   - `APP_SECRET`: o Blueprint gera automaticamente.
6. Confirme o deploy. O serviço cria as tabelas automaticamente na primeira inicialização. Abra a URL fornecida pelo Render e confira `/health` e `/gestao`.
7. O Render fornece automaticamente `RENDER_EXTERNAL_URL`. Não é necessário preencher BASE_URL se você usar o domínio gratuito onrender.com. Se usar domínio próprio, configure BASE_URL com a origem HTTPS, sem caminho nem barra final.

Se preferir Web Service manual, configure Node 24, Build Command `npm ci --omit=dev`, Start Command `npm start` e Health Check Path `/health`. Gere APP_SECRET com pelo menos 32 caracteres aleatórios. Use as variáveis do render.yaml e do .env.example.

O plano Free do Render pode pausar por inatividade e tem limites; use-o para homologação e demonstração, não para receber pagamentos reais com disponibilidade garantida. O Neon também tem limites de armazenamento/compute e não substitui backups. Confira os planos antes da abertura comercial.

## 2. Painel administrativo
O endereço é `https://SEU-SITE.onrender.com/gestao`. Use as credenciais que configurou no Render, não as de um antigo .env. A página pública não contém o link para a gestão, mas a proteção vem da autenticação, não da URL secreta. Alterar ADMIN_PASSWORD invalida sessões administrativas anteriores.

## 3. PagBank
- Obtenha token de **Sandbox** no [portal de desenvolvedores](https://developer.pagbank.com.br/docs/token-de-autenticacao).
- Em Render → serviço → Environment, adicione `PAGBANK_TOKEN` com o valor **privado**, `PAGBANK_ENV=sandbox` e `PAGBANK_METHODS=PIX,CREDIT_CARD,BOLETO`. A aplicação usa automaticamente o endereço HTTPS e informa ao checkout o webhook `/api/pagbank/webhook`.
- Após reiniciar, acesse /gestao, crie produtos fictícios e faça testes conforme a documentação do PagBank. As credenciais já configuradas para o ambiente de teste continuam válidas. O sandbox usa o schema PostgreSQL loja_sandbox, isolado do schema loja_prod. O Mercado Pago fica desativado no sandbox. Não cadastre dados de clientes reais.
- Para operação comercial, conclua a homologação, confirme a habilitação dos meios de pagamento, use hospedagem apropriada, configure o token de produção, `PAGBANK_ENV=production` e **só então** `PAYMENTS_LIVE_ENABLED=true`. Reinicie, recadastre/teste o catálogo de produção e habilite PagBank no painel. A criação de cobranças reais fica bloqueada por padrão. Ao alternar ambiente as sessões são invalidadas, e os dados de teste não são copiados para produção.
- Cartão inicialmente em uma parcela; recargas são solicitadas por PIX. As opções efetivas dependem da habilitação da conta. Os dados de cartão são tratados pelo checkout do PagBank, não pela loja.
- Os pedidos só são liberados após conferência da cobrança real pelo servidor; retorno do navegador não confirma pagamento.

Documentação: [Checkout](https://developer.pagbank.com.br/docs/checkout), [criação](https://developer.pagbank.com.br/reference/criar-checkout), [webhooks](https://developer.pagbank.com.br/reference/webhooks-checkout).

## 4. Mercado Pago (opcional)
Configure MP_ACCESS_TOKEN e MP_WEBHOOK_SECRET no Render e registre a URL HTTPS /api/webhook na plataforma Mercado Pago. Requer PAYMENTS_LIVE_ENABLED=true e modo não-sandbox. Não envie os tokens por chat. Homologue e teste antes de usar reais.

## 5. Onde os dados e arquivos ficam
- Contas, produtos, pedidos, configurações, saldos e arquivos pequenos ficam no Neon PostgreSQL, persistindo em reinicializações do Render.
- Por padrão, uploads ficam no PostgreSQL privado, limitados a 5 MB por arquivo e 50 MB no total por ambiente. Links HTTPS continuam disponíveis.
- Para arquivos maiores, configure FILES_STORAGE=s3 com bucket privado compatível com S3, LOJA_BUCKET, AWS_REGION, AWS_ENDPOINT_URL_S3 e credenciais AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY em Environment. Uploads de até 50 MB. Os arquivos são entregues pelo servidor após autorização de compra, sem tornar o bucket público. Mantenha as credenciais de armazenamento caso haja arquivos antigos. O S3 é opcional, requer configuração e não foi testado contra um serviço remoto.
- O banco novo não importa automaticamente os bancos SQLite das versões anteriores. Caso tenha dados antigos para preservar, solicite migração antes de trocar a versão.

## 6. Rodar local
Node.js 24 recomendado.
```sh
npm ci
npm run configurar
```
Edite o arquivo .env privado, preencha DATABASE_URL com uma conexão Neon de teste e execute `npm start`. Não use o mesmo banco de produção para desenvolvimento.
Loja http://localhost:3000 | Painel http://localhost:3000/gestao.
`npm test` executa testes locais com PostgreSQL embarcado de teste (PGlite), APIs de pagamento simuladas, transações, migração da V4, persistência e separação dos ambientes. Para executar os testes de interface:
```sh
npx playwright install chromium
npm run test:browser
```
Se já tiver Chromium compatível instalado, pode definir CHROMIUM_EXECUTABLE com o caminho executável. Nenhum pagamento real é executado.

Referências: [Render Blueprint](https://render.com/docs/blueprint-spec), [variáveis Render](https://render.com/docs/environment-variables), [Render Free](https://render.com/docs/free), [Neon](https://neon.com/docs/introduction).
