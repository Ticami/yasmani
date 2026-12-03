# Yasmani — Bot de alerta de preços de jogos via Discord

![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?logo=cloudflare&logoColor=white)
![pytest](https://img.shields.io/badge/pytest-0A9EDC?logo=pytest&logoColor=white)

**Yasmani** é um bot de Discord. Você diz quanto quer pagar num jogo e o bot acompanha a **Steam, a Epic e a Nuuvem** em **reais**. Quando o preço cai até o valor que você escolheu, ele publica um aviso num canal do servidor e **marca só quem pediu**. Feito para um grupo de amigos, rodando de graça.

| Aviso no canal de promoções | Comandos |
|---|---|
| ![Alerta de preço do Balatro com capa, preço, desconto e menor já visto](docs/alerta.png) | ![Lista de comandos do Yasmani](docs/comandos.png) |

## Teste o bot

[![Entrar no servidor de demonstração](https://img.shields.io/badge/Discord-Servidor_de_demonstra%C3%A7%C3%A3o-5865F2?logo=discord&logoColor=white)](https://discord.gg/FngaFm6cTb)

O bot roda num servidor de demonstração. Entre pelo link acima, vá ao canal **#desejos** e use `/buscar`, `/acompanhar` e `/lista`. Os avisos de preço saem em **#promocoes**. O bot funciona em um servidor por vez; para rodar no seu, veja [Como rodar](#como-rodar).

## Funcionalidades

- **Busca ao vivo no catálogo:** ao digitar o nome do jogo, o Discord sugere os resultados (via [IsThereAnyDeal](https://isthereanydeal.com)), não só uma lista fixa.
- **Preço-alvo com contexto:** as sugestões do campo de preço mostram o preço atual da Steam e o menor já registrado, com atalhos de 10%, 20%, 30% e 50% abaixo.
- **Alerta só no cruzamento:** avisa quando o preço *passa* do valor acima do alvo para dentro dele, sem repetir aviso de um preço que já era bom. Há um anti-spam de 24 horas por jogo.
- **Aviso num canal, com cartão:** capa do jogo, preço novo, preço anterior, desconto, loja e menor preço já visto. Quem está esperando o jogo é marcado; ninguém mais.
- **Canais criados pelo bot:** `/configurar` cria a categoria **Yasmani - Preços** com o canal de promoções (só o bot escreve), o de desejos (onde ficam os comandos) e um de tutorial (só o bot escreve, com o passo a passo fixo).
- **Limites para não custar nada:** 10 jogos por pessoa, 100 jogos diferentes no bot inteiro, e o bot responde só no servidor autorizado.

## Comandos

| Comando | O que faz |
|---|---|
| `/buscar nome` | Mostra o preço atual em cada loja e o menor já visto |
| `/acompanhar jogo [preco]` | Avisa quando o jogo chegar ao preço (ou em qualquer queda) |
| `/lista` | Lista o que você acompanha |
| `/remover [jogo]` | Remove um jogo; sem nome, abre uma lista para marcar vários |
| `/lojas` | Escolhe de quais lojas receber alertas |
| `/configurar` | (Admin) cria os canais de promoções, de desejos e de tutorial |

## Como funciona

```
Discord ──► Cloudflare Worker (TypeScript) ──► Postgres (Neon)
                                                  ▲
GitHub Actions (a cada 30 min) ── Python ────────┘
   coleta preços (Steam + IsThereAnyDeal) → cria alertas → publica no canal
```

- O **Worker** atende os comandos. Cada requisição tem a assinatura Ed25519 do Discord verificada.
- O **Python** roda no GitHub Actions: coleta os preços dos jogos que alguém acompanha, compara em **centavos** (nunca em ponto flutuante), cria os alertas e os envia. Jogo que ninguém acompanha não é coletado.
- Todo o preço é gravado só quando muda (mais um ponto por dia), então o histórico fica pequeno.

## Como rodar

Requisitos: Python 3.10+ e Node 18+.

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
.venv\Scripts\python -m pytest
.venv\Scripts\monitor coletar          # coleta os jogos acompanhados
.venv\Scripts\monitor buscar hollow    # busca por nome no banco local
```

Sem `DATABASE_URL`, o banco é um SQLite local em `data/precos.db` (ignorado pelo Git).

### Publicar (Neon + Cloudflare + Discord)

1. **Neon:** crie um projeto Postgres e copie a connection string para `DATABASE_URL`. `monitor coletar` cria as tabelas.
2. **Discord:** crie um app no [Developer Portal](https://discord.com/developers/applications), guarde o Application ID, a Public Key e o token do bot. Convide o bot com as permissões *Ver Canais*, *Enviar Mensagens* e *Gerenciar Canais*.
3. **Worker**, na pasta `worker/`:

```powershell
npm install
npm test
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DATABASE_URL
npx wrangler secret put ITAD_API_KEY
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler deploy
$env:DISCORD_BOT_TOKEN="..."; $env:DISCORD_APP_ID="..."; $env:DISCORD_GUILD_ID="..."; npm run register
```

4. Cole a URL do Worker em **Interactions Endpoint URL** no Developer Portal.
5. No Discord, rode `/configurar`.
6. **GitHub Actions:** crie os Secrets `DATABASE_URL`, `ITAD_API_KEY` e `DISCORD_BOT_TOKEN` no repositório. A coleta roda a cada 30 minutos.

### Configuração

| Variável | Onde | Para que serve |
|---|---|---|
| `DATABASE_URL` | Python, Worker | Connection string do Postgres (sem ela, SQLite local) |
| `ITAD_API_KEY` | Python, Worker | Chave gratuita do IsThereAnyDeal (Epic, Nuuvem e a busca do catálogo) |
| `DISCORD_BOT_TOKEN` | Python, Worker (`/configurar`) | Token do bot |
| `DISCORD_PUBLIC_KEY` | Worker | Verifica a assinatura das requisições do Discord |
| `ALLOWED_GUILD_ID` | Worker (`wrangler.toml`) | Servidor autorizado; o bot ignora os outros |
| `MAX_WATCHES_PER_USER` | Python, Worker | Jogos por pessoa (padrão 10) |
| `MAX_TRACKED_GAMES` | Worker | Jogos diferentes no bot inteiro (padrão 100) |

Copie `.env.example` para `.env` para uso local. Nunca versione valores reais.

## Estrutura

- `src/monitor/` — Python: dinheiro em centavos, Steam, IsThereAnyDeal, banco, coleta, alertas e envio.
- `worker/` — Cloudflare Worker em TypeScript: comandos, autocomplete, `/configurar` e a verificação de assinatura.
- `tests/` e `worker/test/` — testes (pytest e vitest).
- `.github/workflows/coletar.yml` — coleta agendada.

## Testes

```powershell
.venv\Scripts\python -m pytest
cd worker; npm test
```

Os testes cobrem comparação em centavos, cruzamento do alvo, anti-spam, coleta, envio, assinatura do Discord e os comandos. As respostas de exemplo da Steam e do IsThereAnyDeal foram escritas à mão a partir da documentação, não são capturas reais.

## Fontes de dados e limites

- **Steam:** endpoint público (não oficial) `appdetails` com `cc=br`, com retentativas de espera crescente.
- **Epic e Nuuvem:** API oficial do IsThereAnyDeal, com `country=BR` e sem cupons.
- Nenhum bloqueio anti-bot é contornado: se uma loja bloquear, ela fica de fora.
- Jogos que não existem na Steam (exclusivos da Epic ou da Nuuvem) também podem ser acompanhados; o primeiro preço deles chega na coleta seguinte (até 30 minutos).
- O "menor já visto" nos alertas vem do histórico que o bot gravou, então num jogo recém-adicionado ele é igual ao preço atual.

## Segurança

Token e chaves ficam só em variáveis de ambiente, nos Secrets do GitHub e nos secrets do Cloudflare. `.env` e `*.db` estão no `.gitignore`. O Worker rejeita requisições sem a assinatura do Discord, só responde no servidor autorizado e só deixa administradores usar `/configurar`. Os avisos marcam apenas os usuários que pediram (`allowed_mentions`).

<!-- last-filter:manual-review:start -->
## Limites e o que revisar manualmente

As verificações automáticas (`security_scan`, `supply_chain`, `audit`) são heurísticas: acham erros comuns, mas não provam que o app é seguro. Antes de expor este projeto, teste na mão:

- **Requisições feitas pelo servidor.** Em todo campo que faz o servidor buscar uma URL, tente `http://127.0.0.1:PORTA/`, `http://localhost/` e `http://169.254.169.254/`. Devem ser recusadas.
- **Injeção.** Coloque `'`, `"` e `;` em todo campo de texto e parâmetro de URL; nada deve dar erro nem mudar o comportamento.
- **Site no ar.** Depois de publicar, rode `last-filter probe https://seu-site --i-own-this` e confirme que `/.env`, `/.git`, `/docs` e consoles de debug não respondem.
- **Dependências.** Rode `last-filter supply-chain . --osv` (envia nomes e versões dos pacotes ao OSV.dev) ou `pip-audit` / `npm audit` com frequência.

Resultado automático: 0 alto(s), 0 médio(s), 2 baixo(s) quando esta seção foi gerada.

Fora do alcance destas ferramentas: suas regras de negócio, configuração de serviços de terceiros (painel do banco, provedor de pagamento, permissões na nuvem) e tudo o que só aparece em execução com dados reais.
<!-- last-filter:manual-review:end -->

## Licença

MIT — veja [LICENSE](LICENSE).
