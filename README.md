# Monitor de preços de jogos (Discord)

Acompanha preços de jogos em **reais** e avisa por DM quando o preço cruza o valor que você definiu. Veja o [PRD](PRD.md).

## Estado atual

| Fase | Status |
|---|---|
| 0 — coleta Steam (BRL, 20 jogos), SQLite, busca por nome | ✅ funcionando |
| 1 — regras de `/acompanhar`, `/lista`, `/remover`, `/lojas`, alerta com cruzamento + anti-spam, envio de DM | ✅ lógica e testes; ❌ falta o endpoint de slash commands (Cloudflare Worker) e o Postgres |
| Epic e Nuuvem | ❌ pendente: via IsThereAnyDeal (chave gratuita), sem scraping |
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
