# Piloto de Conciliação Stone

O NexusFi consulta o arquivo diário da própria loja pela API de Conciliação Stone v2. A prévia é somente leitura e mostra as vendas capturadas, os pagamentos da Stone e a quantidade de eventos do dia. O piloto atende a uma loja própria. O acesso a arquivos de outros lojistas depende do fluxo de parceiro conciliador e do consentimento de cada lojista. [Guia para clientes Stone](https://conciliacao.stone.com.br/reference/overview-da-api-cliente-stone) · [Guia para parceiros conciliadores](https://conciliacao.stone.com.br/reference/overview-da-api-parceiros-conciliadores)

## Gerar a chave de conciliação

1. Entre no Portal Stone com o acesso do titular da conta.
2. Abra **Perfil → Chaves de Autenticação → Criar Chave** e selecione **API de Conciliação Stone**.
3. Identifique o StoneCode numérico do estabelecimento. A chave e o StoneCode devem estar vinculados ao mesmo CPF ou CNPJ. [Guia para clientes Stone](https://conciliacao.stone.com.br/reference/overview-da-api-cliente-stone)

O piloto usa o fluxo de lojista com StoneCode. Estabelecimentos que receberam os novos identificadores usam um fluxo de extração próprio. [Identificadores de lojista](https://conciliacao.stone.com.br/reference/consulta-de-identificadores-do-lojista)

## Configurar o NexusFi

Configure as seguintes variáveis no arquivo `.env.local` na raiz do projeto para o teste local ou nas variáveis protegidas do servidor no ambiente hospedado.

| Variável | Valor |
| --- | --- |
| `STONE_PILOT_OWNER_UID` | UID Firebase do administrador supremo que é dono do espaço ativo no NexusFi. É a mesma variável do piloto da Conta Stone. |
| `STONE_RECONCILIATION_STONE_CODE` | StoneCode numérico da loja. Copie o código mantendo eventuais zeros à esquerda. |
| `STONE_RECONCILIATION_API_KEY` | Chave de API de Conciliação criada no Portal Stone. Mantenha-a apenas na configuração protegida do servidor. |

Reinicie o servidor após alterar as variáveis. Guarde a chave fora do Git e de mensagens ou capturas de tela.

## Conferir o arquivo

1. Entre no NexusFi com o administrador supremo e selecione o espaço piloto que ele possui.
2. Abra **Configurações → Integrações → Bancos e pagamentos → Conciliação Stone**.
3. Escolha uma data em que a loja tenha transacionado. Consulte após as **05h do dia seguinte**, no horário de São Paulo. O NexusFi consulta a API v2 e solicita o arquivo XML no layout padrão 2.2. [Referência do Extrato da Agenda Stone](https://conciliacao.stone.com.br/reference/extrato-da-agenda-stone)
4. Compare a prévia com o arquivo do mesmo dia no Portal Stone. Confira as capturas e os pagamentos separadamente, pois uma venda pode ser liquidada em outra data. [Estrutura do arquivo de conciliação](https://conciliacao.stone.com.br/reference/estrutura)

Se a Stone recusar o acesso, confirme no Portal que a chave está ativa e vinculada ao documento do estabelecimento. Se o arquivo estiver indisponível, confira a data escolhida e o horário de liberação. [Erros e autenticação para clientes Stone](https://conciliacao.stone.com.br/reference/overview-da-api-cliente-stone)
