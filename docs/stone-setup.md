# Piloto da Conta Stone

O piloto consulta saldo e extrato da conta do NexusFi pela Stone Banking API. O cartão fica em **Configurações → Integrações → Bancos e pagamentos**. O saldo exibido vem da Stone. O extrato é paginado e a consulta não cria lançamentos no Fluxo de Caixa.

## Cadastro na Stone

1. Confirme com o time de Banking da Stone se o cadastro para consulta de saldo e extrato por API está disponível para uma Conta Stone existente. Use o e-mail cadastrado na abertura da conta. A orientação da Stone em maio de 2026 indicou indisponibilidade da integração direta para espelhar extratos em sistemas terceiros.
2. Use um par RSA de 4096 bits para o sandbox e compartilhe com a Stone apenas a chave pública PEM. Guarde a chave privada nas variáveis protegidas do ambiente de execução.
3. Obtenha o `ClientID` e o `account_id` da conta de teste. Se necessário, o `account_id` pode ser localizado pelo endpoint de contas vinculadas com o token da aplicação. Use o UID Firebase do administrador supremo que é dono do espaço piloto no NexusFi.

[Cadastro e homologação na Stone](https://docs.openbank.stone.com.br/docs/guias/stone-open-banking/) · [Chaves e autenticação](https://docs.openbank.stone.com.br/docs/guias/token-de-acesso/) · [Contas vinculadas](https://docs.openbank.stone.com.br/sandbox/docs/referencia-da-api/dados-da-conta/contas-vinculadas/) · [Resposta do suporte da Stone](https://www.reclameaqui.com.br/stone/acesso-extrato-bancario-da-conta-stone-via-api_pV9oZJL2HEMJ3fM7/)

## Variáveis do servidor

| Variável | Valor |
| --- | --- |
| `STONE_PILOT_OWNER_UID` | UID Firebase do administrador supremo dono do espaço piloto. Sem esta variável, o piloto fica indisponível. |
| `STONE_ENVIRONMENT` | `sandbox` por padrão. Use `production` após a homologação, com os dados de produção. |
| `STONE_CLIENT_ID` | Identificador da aplicação emitido pela Stone. |
| `STONE_PRIVATE_KEY` | Chave privada RSA em PEM. Pode usar quebras de linha ou `\n` literais. |
| `STONE_ACCOUNT_ID` | `account_id` da Stone em formato UUID. |

Reinicie o servidor após alterar as variáveis. Acesse o cartão com o usuário piloto e confira o saldo disponível e as movimentações com a conta de teste. Um login de outro espaço deve continuar vendo **Em breve**. Para produção, cadastre a nova chave pública e valide de novo com o `ClientID` e o `account_id` de produção após a liberação da Stone.
