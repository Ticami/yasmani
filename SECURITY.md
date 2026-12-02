# Política de Segurança

## Versões com suporte
Correções de segurança são aplicadas na versão mais recente (e na branch principal).

## Como relatar uma vulnerabilidade
Relate **em particular** pelo GitHub:
[Relatar uma vulnerabilidade](https://github.com/Ticami/monitor-precos-jogos/security/advisories/new) (ative o *Private vulnerability
reporting* nas configurações do repositório se o link não funcionar). Não abra issues públicas para vulnerabilidades ainda não divulgadas.

Inclua os passos para reproduzir, o impacto e, se tiver, uma sugestão de correção. Você pode esperar uma resposta em alguns dias.

## Escopo
O Worker recebe requisições do Discord (assinatura Ed25519 verificada) e usa o texto digitado pelos usuários apenas em consultas SQL parametrizadas. O código Python chama as APIs da Steam e do IsThereAnyDeal e a API do Discord. Tokens e chaves vêm só de variáveis de ambiente. Vulnerabilidades como vazamento de segredos, bypass da verificação de assinatura, injeção de SQL ou marcação indevida de usuários estão no escopo.
