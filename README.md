# Monitor de preços de jogos (Discord)

Acompanha preços de jogos em **reais** e avisa por DM quando o preço cruza o valor que você definiu. Veja o [PRD](PRD.md).

## Estado atual

| Fase | Status |
|---|---|
| 0 — coleta Steam (BRL, 20 jogos), SQLite, busca por nome | ✅ funcionando |
| 1 — regras de `/acompanhar`, `/lista`, `/remover`, `/lojas`, alerta com cruzamento + anti-spam, envio de DM | ✅ lógica e testes; Worker com `/buscar`, `/acompanhar`, `/lista` e `/remover` e `/lojas` |
| Postgres (Neon/Supabase) | ✅ suportado via `DATABASE_URL=postgresql://...`; ⚠️ ainda não testado contra um Postgres real (só a tradução de SQL tem teste) |
| Epic e Nuuvem | ✅ via API do IsThereAnyDeal (código e testes com respostas de exemplo); ⚠️ não testado com chave real; a Nuuvem só entra se o ITAD a listar para BR |
| Fases 2–5 (servidor, site, Docker, deploy) | ❌ não iniciadas |

## Estrutura

```
src/monitor/   money.py (centavos) · steam.py · db.py · collector.py · alerts.py · watches.py · notify.py · cli.py
data/games.json  jogos do protótipo
tests/           pytest (preço em centavos, cruzamento, anti-spam, coleta, DM)
.github/workflows/coletar.yml  coleta agendada (a cada 30 min)
```

## Rodar localmente

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
.venv\Scripts\python -m pytest
.venv\Scripts\monitor coletar          # coleta os 20 jogos da Steam em BRL
.venv\Scripts\monitor buscar hollow    # busca por nome
```

O banco local fica em `data/precos.db` (ignorado pelo Git). Copie `.env.example` para `.env` se precisar de variáveis; `DISCORD_BOT_TOKEN` só é exigido por `monitor enviar`.

## Segurança

Token e chaves só em variável de ambiente / Secrets do GitHub. `.env` e `*.db` estão no `.gitignore`. Antes de publicar, rode `last-filter check . --history`.

## Fonte de dados

Steam: endpoint público não oficial `appdetails` com `cc=br`, com retentativa de espera crescente. Nenhum bloqueio anti-bot é contornado; se uma loja bloquear, ela fica de fora.

## Postgres (Neon ou Supabase)

1. Crie um banco gratuito e copie a connection string.
2. `DATABASE_URL` com essa string, em `.env` (local) e nos Secrets do GitHub (Actions).
3. `monitor coletar` cria as tabelas na primeira execução.

## Comandos slash (Cloudflare Worker)

Em `worker/` (TypeScript). Hoje: `/buscar`, `/acompanhar`, `/lista`, `/remover`, `/lojas`. Cada requisição tem a assinatura Ed25519 verificada.

```powershell
cd worker
npm install
npm test
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DATABASE_URL
npx wrangler deploy
$env:DISCORD_BOT_TOKEN="..."; $env:DISCORD_APP_ID="..."; $env:DISCORD_GUILD_ID="..."; npm run register
```

Depois cole a URL do Worker em "Interactions Endpoint URL" no Developer Portal do Discord.

## Epic e Nuuvem (IsThereAnyDeal)

1. Gere uma chave gratuita no ITAD e defina `ITAD_API_KEY` (em `.env` local e nos Secrets do GitHub). Ela vai no cabeçalho `ITAD-API-Key`, nunca na URL.
2. `monitor coletar` coleta a Steam e, se a chave existir, Epic e Nuuvem (`country=BR`, sem cupons). Os IDs das lojas são descobertos por título em `/service/shops/v1`; se a Nuuvem não aparecer, o log avisa e só ela fica de fora.
3. Falha ou ausência do ITAD não impede a coleta da Steam.
