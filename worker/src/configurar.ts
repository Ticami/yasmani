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

/**
 * Cria (se ainda não existirem) o canal de promoções, onde só o bot escreve, e o canal de desejos, onde ficam os
 * comandos. Os ids ficam na tabela config. Rodar de novo não duplica nada.
 */
export async function configurarCanais(db: Db, cfg: BotCfg, guildId: string): Promise<string> {
  if (!cfg.botToken || !cfg.botId) return "O Worker não tem DISCORD_BOT_TOKEN e DISCORD_APP_ID configurados.";
  await db.query("CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)", []);

  const defs = [
    {
      chave: "canal_alertas",
      nome: "promocoes",
      topic: "Avisos de preço. Só o bot publica aqui e marca quem pediu.",
      // @everyone (id = id do servidor): sem enviar mensagens. O bot: pode ver e enviar.
      overwrites: [
        { id: guildId, type: 0, deny: "2048" },
        { id: cfg.botId, type: 1, allow: "3072" },
      ],
    },
    {
      chave: "canal_desejos",
      nome: "desejos",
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
      if (r.ok && ((await r.json()) as { guild_id?: string }).guild_id === guildId) {
        linhas.push(`• <#${atual}> já existe.`);
        continue;
      }
    }
    const r = await api(cfg, "POST", `/guilds/${guildId}/channels`, {
      name: d.nome,
      type: 0,
      topic: d.topic,
      permission_overwrites: d.overwrites,
    });
    if (r.status === 403) {
      return "O bot não tem a permissão **Gerenciar Canais**. Dê essa permissão ao cargo do bot (ou convide de novo com ela) e rode /configurar outra vez.";
    }
    if (!r.ok) return `Não consegui criar o canal #${d.nome} (erro ${r.status}).`;
    const canal = (await r.json()) as { id: string };
    await db.query(
      "INSERT INTO config(chave, valor) VALUES ($1, $2) ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor",
      [d.chave, canal.id],
    );
    linhas.push(`• <#${canal.id}> criado.`);
  }
  return `✅ Canais prontos:\n${linhas.join("\n")}\nOs avisos de preço saem em #promocoes, e os comandos só funcionam em #desejos.`;
}
