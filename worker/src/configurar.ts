import type { Db } from "./handlers";

const API = "https://discord.com/api/v10";

export interface BotCfg {
  botToken?: string;
  botId?: string; // id do usuário do bot (igual ao Application ID)
  fetch?: typeof fetch;
}

export async function getConfig(db: Db, chave: string): Promise<string | null> {
  const rows = await db.query("SELECT valor FROM config WHERE chave=$1", [chave]);
  return rows[0]?.valor ?? null;
}

const api = (cfg: BotCfg, method: string, path: string, body?: unknown) =>
  (cfg.fetch ?? fetch)(`${API}${path}`, {
    method,
    headers: { Authorization: `Bot ${cfg.botToken}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });

/** Letras em negrito-itálico (alfabeto matemático do Unicode); acentos viram marcas combinadas depois da letra. */
export function estilizar(texto: string): string {
  return [...texto.normalize("NFD")]
    .map((c) => {
      if (c >= "A" && c <= "Z") return String.fromCodePoint(0x1d468 + c.charCodeAt(0) - 65);
      if (c >= "a" && c <= "z") return String.fromCodePoint(0x1d482 + c.charCodeAt(0) - 97);
      return c;
    })
    .join("");
}

const NOME_CATEGORIA = "Yasmani - Preços";
const SEM_PERMISSAO =
  "O bot não tem a permissão **Gerenciar Canais**. Dê essa permissão ao cargo do bot (ou convide de novo com ela) e rode /configurar outra vez.";

const COR = 0x00d68f; // verde-água, igual ao dos avisos

/** Mensagem fixa do canal de tutorial. */
const TUTORIAL = {
  title: "🎮 Como usar o Yasmani",
  description: "O Yasmani avisa quando um jogo chega no preço que você quer. Ele olha a **Steam, a Epic e a Nuuvem**, em reais.",
  color: COR,
  fields: [
    { name: "1️⃣ Vá ao canal de desejos", value: "Os comandos só funcionam lá." },
    { name: "2️⃣ Procure o jogo", value: "Digite `/buscar` e comece a escrever o nome. Escolha o jogo na lista que aparece e aperte Enter." },
    {
      name: "3️⃣ Diga quanto quer pagar",
      value: "Digite `/acompanhar`, escolha o jogo e clique em `preco`. Escolha uma sugestão (como \"20% abaixo\") ou digite um valor, como `50`. Para ser avisado em qualquer queda, escolha \"Qualquer queda\".",
    },
    { name: "4️⃣ Espere o aviso", value: "Quando o preço chegar, o bot publica no canal de promoções e **marca você**." },
    {
      name: "Outros comandos",
      value: "`/lista` mostra seus jogos e quanto falta para o preço chegar.\n`/remover` tira jogos (sem nome, abre uma lista para marcar vários).\n`/lojas` escolhe de quais lojas você quer aviso.",
    },
    { name: "Bom saber", value: "Cada pessoa pode acompanhar até **10 jogos**. O preço de um jogo novo pode levar até 30 minutos para aparecer." },
  ],
};

/** Categoria que agrupa os canais do bot. Devolve o id, ou a mensagem de erro. */
async function garantirCategoria(db: Db, cfg: BotCfg, guildId: string): Promise<{ id?: string; erro?: string }> {
  const atual = await getConfig(db, "categoria");
  if (atual) {
    const r = await api(cfg, "GET", `/channels/${atual}`);
    if (r.ok) {
      const c = (await r.json()) as { guild_id?: string; type?: number };
      if (c.guild_id === guildId && c.type === 4) return { id: atual };
    }
  }
  const r = await api(cfg, "POST", `/guilds/${guildId}/channels`, { name: NOME_CATEGORIA, type: 4 });
  if (r.status === 403) return { erro: SEM_PERMISSAO };
  if (!r.ok) return { erro: `Não consegui criar a categoria (erro ${r.status}).` };
  const c = (await r.json()) as { id: string };
  await db.query(
    "INSERT INTO config(chave, valor) VALUES ($1, $2) ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor",
    ["categoria", c.id],
  );
  return { id: c.id };
}

/**
 * Cria (se ainda não existirem) os canais de promoções e de tutorial, onde só o bot escreve, e o de desejos, onde ficam
 * os comandos. Os ids ficam na tabela config. Rodar de novo não duplica nada.
 */
export async function configurarCanais(db: Db, cfg: BotCfg, guildId: string): Promise<string> {
  if (!cfg.botToken || !cfg.botId) return "O Worker não tem DISCORD_BOT_TOKEN e DISCORD_APP_ID configurados.";
  await db.query("CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)", []);

  const cat = await garantirCategoria(db, cfg, guildId);
  if (!cat.id) return cat.erro!;
  const categoria = cat.id;

  // @everyone sem enviar mensagens; o bot pode ver e enviar.
  const soBot = [
    { id: guildId, type: 0, deny: "2048" },
    { id: cfg.botId, type: 1, allow: "3072" },
  ];
  const defs: { chave: string; nome: string; topic: string; overwrites: unknown[]; depois?: (id: string) => Promise<unknown> }[] = [
    // O tutorial vem primeiro: os canais são criados nesta ordem, então ele fica no topo da categoria.
    {
      chave: "canal_tutorial",
      nome: `📘${estilizar("Tutorial")}`,
      topic: "Como usar o Yasmani, passo a passo. Só o bot escreve aqui.",
      overwrites: soBot,
      depois: (id) => api(cfg, "POST", `/channels/${id}/messages`, { embeds: [TUTORIAL] }),
    },
    {
      chave: "canal_alertas",
      nome: `🤑${estilizar("Promoções")}`,
      topic: "Avisos de preço. Só o bot publica aqui e marca quem pediu.",
      overwrites: soBot,
    },
    {
      chave: "canal_desejos",
      nome: `📍${estilizar("Desejos")}`,
      topic: "Use /acompanhar, /lista, /remover, /lojas e /buscar aqui.",
      overwrites: [],
    },
  ];

  const linhas: string[] = [];
  for (const d of defs) {
    const atual = await getConfig(db, d.chave);
    if (atual) {
      const r = await api(cfg, "GET", `/channels/${atual}`);
      // Só vale se o canal ainda existe E é deste servidor (a configuração pode ser de outro servidor).
      const c = r.ok ? ((await r.json()) as { guild_id?: string; parent_id?: string | null }) : null;
      if (c && c.guild_id === guildId) {
        // Canal já existe: só garante que está dentro da categoria.
        if (c.parent_id !== categoria) await api(cfg, "PATCH", `/channels/${atual}`, { parent_id: categoria });
        linhas.push(`• <#${atual}> já existe.`);
        continue;
      }
    }
    const r = await api(cfg, "POST", `/guilds/${guildId}/channels`, {
      name: d.nome,
      type: 0,
      topic: d.topic,
      parent_id: categoria,
      permission_overwrites: d.overwrites,
    });
    if (r.status === 403) return SEM_PERMISSAO;
    if (!r.ok) return `Não consegui criar o canal ${d.nome} (erro ${r.status}).`;
    const canal = (await r.json()) as { id: string };
    await db.query(
      "INSERT INTO config(chave, valor) VALUES ($1, $2) ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor",
      [d.chave, canal.id],
    );
    await d.depois?.(canal.id);
    linhas.push(`• <#${canal.id}> criado.`);
  }
  return `✅ Categoria **${NOME_CATEGORIA}** pronta, com os canais:\n${linhas.join("\n")}\nOs avisos de preço saem no canal de promoções, os comandos só funcionam no de desejos, e o tutorial fica fixo no primeiro.`;
}
