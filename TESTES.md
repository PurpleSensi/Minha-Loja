# Relatório de verificação — Loja V5.0.0

Data: 01/01/2027.
Executado em ambiente local isolado com dados inventados. Nenhum pedido, conta, saldo ou banco do site hospedado foi modificado. Nenhum pagamento real foi efetuado.

## Testes automatizados — 5 de 5 grupos aprovados

| Grupo | Resultado | Validação |
|---|---|---|
| Banco de dados | PASSOU | Persistência após reinicialização, isolamento entre ambientes, rollback e concorrência de saldo |
| Loja e gestão | PASSOU | Cadastro, isolamento de privilégios, configuração, recarga PIX simulada, compra com saldo, idempotência, edição/ativação e download protegido |
| Migração V4 | PASSOU | Contas, saldo, catálogo e pedido anterior preservados |
| PagBank | PASSOU | Checkout simulado, validação de assinatura, valor e referência, isolamento e confirmação única |
| Sessões | PASSOU | Cookie HttpOnly, validade persistente, proteção de origem, reinício, logout, troca de senha e invalidação de sessão administrativa |

## Teste de ponta a ponta — Chromium

APROVADO em desktop e viewport móvel:
- Cadastro e recuperação da sessão após reabertura do navegador.
- Login administrativo, criação, edição de produto e upload.
- Checkout em ambiente simulado, retorno, confirmação e entrega de arquivo.
- Conferência do nome e conteúdo do arquivo entregue.
- Troca de senha, logout e painel com pedido pago.
- Inspeção da interface mobile e administrativa; checagem de ausência de overflow horizontal.

Problemas encontrados durante a revisão e corrigidos:
- Saldo desatualizado após sincronizar pagamento.
- Nome incorreto ao baixar certos arquivos.
- Bloqueio de novos produtos/pedidos cujo link de entrega retorna para o próprio site.
- Prevenção de compras duplicadas com o mesmo identificador de solicitação.

## Limites e verificações pendentes

- Não é uma auditoria de segurança independente nem teste de carga.
- Integrações de pagamento: os testes são simulados; antes do lançamento, validar o checkout/PIX no próprio sandbox da conta e realizar homologação de produção com o provedor.
- Banco: o teste de migração foi feito em PGlite, não no banco Neon do site hospedado.
- Armazenamento: arquivos no banco foram testados; o armazenamento S3 remoto opcional não foi testado.
- A V5 não foi implantada no serviço ativo. Faça backup, publique e confira no ambiente real.
- O sistema não inclui recuperação de senha ou verificação de e-mail, estorno/chargeback automatizado nem emissão fiscal. Avalie estes requisitos, políticas de privacidade, atendimento, entrega e obrigações comerciais antes da abertura real.
- O plano gratuito do Render pode suspender o serviço por inatividade.

## Reproduzir

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```
