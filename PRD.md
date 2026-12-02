# PRD — Monitor de preços de jogos para Discord

**Autor:** Mateus Ticami · **Status:** rascunho v1 · **Data:** 02/12/2026

> Premissas marcadas com **[A validar]** são decisões minhas que ainda precisam da sua confirmação.

## 1. Resumo

Um bot de Discord que acompanha o preço de jogos em reais (BRL) em várias lojas e avisa a comunidade quando uma oferta atinge o valor que alguém definiu. Um site público mostra o histórico de preços de cada jogo, para responder "isso é uma boa oferta mesmo?".

## 2. Problema

- Ofertas de jogos duram horas ou dias e quem não está olhando perde.
- Preço "com desconto" nem sempre é bom: lojas sobem o preço antes de promover. Sem histórico não dá para saber.
- Grupos de amigos e comunidades trocam link de oferta no chat manualmente, e isso se perde no meio das conversas.
- Boa parte das ferramentas existentes mostra dólar, não o preço real em reais.

## 3. Objetivos e não objetivos

**Objetivos**
1. Avisar no Discord, em até 15 minutos, quando um jogo observado chega ao preço-alvo.
2. Mostrar o histórico de preços em reais, com menor preço já visto e média.
3. Funcionar para uma comunidade (servidor) inteira e para usuários individuais (DM).
4. Rodar de graça ou quase de graça, em um servidor pequeno.

**Não objetivos (v1)**
- Comprar ou reservar jogos pelo bot.
- Cobrir lojas sem fonte confiável de preço (por exemplo, revendas de chave).
- Aplicativo mobile próprio. O Discord já cumpre esse papel.
- Recomendação de jogos.

## 4. Usuários

| Persona | Necessidade |
|---|---|
| **Jogador casual** | "Me avise quando o jogo X ficar abaixo de R$ 50." |
| **Caçador de ofertas** | Acompanhar vários jogos, ver histórico e saber se é o menor preço. |
| **Admin do servidor** | Canal de ofertas da comunidade, com filtro para não virar spam. |

## 5. Escopo da v1 (MVP)

### 5.1 Comandos do bot (slash commands)
| Comando | O que faz |
|---|---|
| `/buscar <nome>` | Procura o jogo e mostra preço atual por loja, menor preço histórico e link. |
| `/acompanhar <jogo> [preco]` | Coloca o jogo na lista de quem pediu; sem preço, usa "qualquer queda". |
| `/lista` | Lista os jogos acompanhados e o preço-alvo de cada um. |
| `/remover <jogo>` | Para de acompanhar. |
| `/historico <jogo>` | Gráfico de preço dos últimos 90 dias (imagem). |
| `/lojas [steam] [epic] [nuuvem]` | Cada usuário escolhe de quais lojas quer receber alertas (padrão: todas). |
| `/config canal <canal>` (admin) | Define o canal de ofertas do servidor. |
| `/config minimo <desconto%>` (admin) | Só publica oferta geral acima de X% de desconto. |

### 5.2 Alertas
- **Pessoal:** DM (ou menção no canal, à escolha) quando o preço ≤ alvo.
- **Do servidor:** no canal configurado, ofertas gerais que sejam o **menor preço histórico** ou acima do desconto mínimo.
- Cada alerta traz: capa, nome, loja, preço atual, preço anterior, desconto, menor preço histórico, data de término (se a loja informar) e botão com o link.
- **Anti-spam:** o mesmo jogo na mesma loja não é reavisado por 24 h, a menos que o preço caia de novo.

### 5.3 Site de histórico
- Página por jogo: gráfico de linha (preço por loja), menor preço, média, quantas vezes entrou em promoção.
- Busca por nome e lista de "menores preços da semana".
- Link direto do alerta do Discord para a página do jogo.
- Somente leitura e público, sem login na v1.

### 5.4 Escolha de lojas
- O usuário escolhe Steam, Epic, Nuuvem ou várias (`/lojas`); a escolha vale para os alertas pessoais.
- O canal do servidor pode ter lojas ativas definidas pelo admin.
- Todo preço é comparado por loja: o alvo dispara se **qualquer loja escolhida** cruzar o valor.

### 5.5 Cupons (Nuuvem e outras)
- Cupom não tem fonte confiável automática. Na v1: comando `/cupom adicionar <loja> <codigo> <desconto> [validade]` para a comunidade registrar, e o bot avisa no canal.
- O preço mostrado pode ser "com cupom (informado pela comunidade)", sempre separado do preço da loja, para não gerar alerta falso.

### 5.6 Coleta de preços
- Uma tarefa agendada consulta as lojas e grava um registro de preço quando há mudança (e um "ponto de vida" por dia, para o gráfico não ter buracos).
- Jogos nunca acompanhados por ninguém são consultados com menos frequência.

## 6. Fontes de dados **[A validar]**

| Fonte | Uso | Observação |
|---|---|---|
| **Steam Store (appdetails)** | Preço em BRL e desconto | Endpoint público não oficial; respeitar limite de requisições e usar `cc=br`. |
| **IsThereAnyDeal API** | Várias lojas e menor preço histórico | Requer chave gratuita; reduz muito o trabalho de scraping. |
| **CheapShark API** | Complemento (preço em USD) | Só como apoio; o foco é BRL. |
| **Epic Games Store** | Preço e jogos grátis da semana | Entra na v1. Preferir a cobertura do ITAD; o endpoint de jogos grátis da Epic é não oficial. |
| **Nuuvem** | Preço em BRL e cupons | Entra na v1 **se houver fonte estável**: sem API pública, então primeiro verificar se o ITAD cobre a loja; scraping só se os termos e o `robots.txt` permitirem. Cupons costumam ser manuais (ver 5.5). |
| **GOG** | Ofertas | Depois da v1. |

Regra: sempre preferir **API** a scraping. Nada de contornar bloqueio anti-bot de nenhuma loja; se uma loja bloquear, ela fica fora ou entra por uma fonte oficial.

## 7. Requisitos funcionais

1. O usuário só pode acompanhar até **25 jogos** (limite configurável) para evitar abuso.
2. Preço-alvo é comparado em centavos (inteiros), nunca em ponto flutuante.
3. Um alerta pessoal só dispara quando o preço **cruza** o alvo (estava acima e passou a estar ≤), não a cada coleta.
4. Se o usuário bloqueou DMs, o bot avisa uma vez no canal e marca o alerta como "entrega falhou".
5. Todo preço guardado tem: jogo, loja, valor (centavos), moeda, desconto, data/hora, fonte.
6. Dados de usuário se limitam ao ID do Discord e à lista de jogos. Nada de e-mail ou nome real.

## 8. Requisitos não funcionais

- **Latência de alerta:** ≤ 15 min depois da coleta que detectou a queda.
- **Disponibilidade:** 99% mensal; se uma fonte cair, o bot continua com as outras e registra o erro.
- **Custo:** R$ 0. Hospedagem gratuita e sem depender do seu PC ligado (ver seção 9.1).
- **Segurança:** token do bot só em variável de ambiente; limite de comandos por usuário; entradas validadas; sem `eval` nem montagem de SQL por concatenação.
- **Privacidade:** o usuário apaga seus dados com `/remover` e `/apagar-meus-dados`.
- **Observabilidade:** log estruturado, contagem de coletas, erros por fonte e alertas enviados.

## 9. Arquitetura proposta (hospedagem decidida: opção A)

```
 Fontes (Steam / ITAD)
        │  coleta agendada (worker)
        ▼
  PostgreSQL ◄──── API (FastAPI) ◄──── Site de histórico (React/Next)
        ▲                 ▲
        │                 └──── Bot Discord (discord.py)
        └──── detector de queda → fila de alertas → bot envia
```

- **Linguagem:** Python (mesma do SEARCHING; reaproveita o que você já domina).
- **Bot:** `discord.py` com slash commands.
- **Banco:** PostgreSQL (tabelas abaixo). SQLite serve para o protótipo.
- **Agendamento:** APScheduler ou cron do servidor.
- **Site:** estático gerado a partir da API ou React simples com gráficos.
- **Deploy:** Docker Compose com `bot`, `worker`, `api` e `db`.

### Modelo de dados (resumo)
- `games(id, nome, steam_app_id, itad_id, capa_url)`
- `stores(id, nome)`
- `prices(id, game_id, store_id, preco_centavos, desconto, coletado_em, fonte)`
- `users(discord_id, criado_em)`
- `watches(id, user_id, game_id, alvo_centavos, ativo, ultimo_alerta_em)`
- `guild_settings(guild_id, canal_id, desconto_minimo)`
- `alerts(id, watch_id|guild_id, game_id, preco, enviado_em, status)`

### 9.1 Hospedagem gratuita, sem o seu PC **[A validar]**
Planos gratuitos mudam com frequência; conferir as condições atuais antes de decidir.

| Opção | Como funciona | Ponto de atenção |
|---|---|---|
| **A. Sem servidor ligado (recomendada)** | Coleta e alertas rodam em **GitHub Actions** agendado (a cada 15–30 min); alertas saem pela API REST do Discord; comandos slash via endpoint HTTP em **Cloudflare Workers** (plano gratuito); dados em **Neon** ou **Supabase** (Postgres gratuito). | Mais peças, mas custo zero e nada ligado. O agendador do Actions pode atrasar alguns minutos. |
| **B. VM gratuita** | `discord.py` clássico em uma VM **Oracle Cloud Always Free**. | Pede cartão para cadastro e às vezes não há vaga. Dá mais controle, mas é um servidor para manter. |
| **C. Hospedagens com plano grátis** | Render, Railway, Fly.io. | Costumam dormir, ter só crédito de teste ou cobrar para processo contínuo; bot de Discord clássico precisa ficar conectado. |

A opção **A** força uma arquitetura com coleta separada do bot, o que também é um bom ponto de portfólio.

## 10. Fluxos principais

**Acompanhar um jogo**
1. Usuário: `/acompanhar Hollow Knight 20`.
2. Bot busca o jogo, confirma a escolha com botões se houver mais de um resultado.
3. Grava a `watch` com alvo de R$ 20,00 e responde com o preço atual.

**Alerta**
1. Worker coleta, grava o novo preço e compara com as `watches` ativas.
2. Se cruzou o alvo e passou da regra anti-spam, cria o `alert`.
3. O bot envia a mensagem com botão para a loja e para a página de histórico.

## 11. Métricas de sucesso

- ≥ 90% dos alertas entregues em até 15 min.
- Taxa de alertas "falsos" (preço mudou antes do clique) < 5%.
- Servidores ativos e jogos acompanhados por usuário (acompanhar o crescimento).
- Para portfólio: README com GIF do bot funcionando e página pública de histórico no ar.

## 12. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Endpoint não oficial da Steam mudar ou limitar | Cache, intervalo de coleta respeitoso, ITAD como fonte principal. |
| Bloqueio por excesso de requisições | Fila com limite de taxa e retentativa com espera crescente. |
| Preço errado exibido (moeda, região) | Fixar região BR, guardar a moeda em cada registro, testes com respostas reais gravadas. |
| Spam no servidor | Anti-spam de 24 h, desconto mínimo e limite de alertas por hora. |
| Termos de uso das lojas/APIs | Usar só APIs e endpoints públicos, citar a fonte na mensagem. |
| Vazamento do token do bot | `.env` fora do Git, verificação com o Last Filter antes de cada push. |

## 13. Roteiro

| Fase | Entrega |
|---|---|
| **0 — Protótipo** | Coleta da Steam para 20 jogos, grava no SQLite, `/buscar`. |
| **1 — MVP do bot** | `/acompanhar`, `/lista`, `/remover`, alertas por DM, anti-spam. |
| **2 — Servidor** | Canal de ofertas, `/config`, menor preço histórico. |
| **3 — Site** | Página de histórico por jogo, gráfico, link nos alertas. |
| **4 — Qualidade** | Testes, Docker Compose, CI, README com GIF, deploy. |
| **5 — Extras** | Epic/GOG, jogos grátis, lista de desejos da Steam, ranking de ofertas. |

## 14. Critérios de aceite da v1

- [ ] Usuário acompanha um jogo e recebe DM quando o preço cruza o alvo.
- [ ] Mesmo preço não gera alerta repetido em 24 h.
- [ ] `/historico` e a página web mostram o mesmo gráfico e o menor preço.
- [ ] Servidor configura o canal e recebe só ofertas acima do desconto mínimo.
- [ ] Falha de uma fonte não derruba o bot.
- [ ] Testes automatizados cobrem comparação de preço, anti-spam e cruzamento do alvo.
- [ ] `last-filter check . --history` sem segredos e sem achados altos.

## 15. Perguntas em aberto

1. ~~Lojas~~ **Decidido:** Steam, Epic e Nuuvem, com escolha por usuário.
2. ~~Escopo~~ **Decidido:** só o servidor do Mateus na v1.
3. ~~Hospedagem~~ **Decidido:** opção **A** da seção 9.1 (GitHub Actions + Cloudflare Workers + Postgres gratuito), sem o PC ligado e com custo zero.
4. O site precisa de domínio próprio?
5. Nome do projeto e do bot.
