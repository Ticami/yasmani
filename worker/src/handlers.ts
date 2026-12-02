import { formatBRL, likePattern, normalize, parseBRL } from "./logic";

export interface Db {
  query(text: string, params: unknown[]): Promise<any[]>;
}

const EPHEMERAL = 64;
const reply = (content: string) => ({
  type: 4,
  data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } },
});

async function resolveGame(db: Db, termo: string): Promise<{ game?: { id: number; nome: string }; erro?: string }> {
  const rows = await db.query(
    "SELECT id, nome FROM games WHERE nome_norm LIKE $1 ESCAPE '\\' ORDER BY nome LIMIT 5",
    [likePattern(termo)],
  );
  if (rows.length === 0) return { erro: `Nenhum jogo encontrado para "${termo}".` };
  const exato = rows.find((r) => normalize(r.nome) === normalize(termo));
  if (exato) return { game: exato };
  if (rows.length === 1) return { game: rows[0] };
  return { erro: `Mais de um jogo encontrado. Seja mais específico:\n${rows.map((r) => `• ${r.nome}`).join("\n")}` };
}

function opt(it: any, name: string): string | undefined {
  const v = it.data?.options?.find((o: any) => o.name === name)?.value;
  return v === undefined ? undefined : String(v).slice(0, 100);
}

const userId = (it: any): string => String(it.member?.user?.id ?? it.user?.id ?? "");

export async function acompanhar(db: Db, it: any, maxWatches = 25) {
  const uid = userId(it);
  if (!uid) return reply("Não consegui identificar você.");
  const termo = (opt(it, "jogo") ?? "").trim();
  if (!termo) return reply("Informe o nome do jogo.");
  let alvo: number | null = null;
  const precoTxt = opt(it, "preco");
  if (precoTxt) {
    try {
      alvo = parseBRL(precoTxt);
    } catch {
      return reply("Preço inválido. Exemplo: 20 ou 19,90.");
    }
    if (alvo <= 0) return reply("O preço-alvo deve ser maior que zero.");
  }
  const { game, erro } = await resolveGame(db, termo);
  if (!game) return reply(erro!);

  await db.query("INSERT INTO users(discord_id, criado_em) VALUES ($1, $2) ON CONFLICT DO NOTHING", [uid, new Date().toISOString()]);
  const existe = await db.query("SELECT id FROM watches WHERE user_id=$1 AND game_id=$2", [uid, game.id]);
  if (existe.length === 0) {
    const [{ c }] = await db.query("SELECT COUNT(*)::int AS c FROM watches WHERE user_id=$1 AND ativo=1", [uid]);
    if (c >= maxWatches) return reply(`Limite de ${maxWatches} jogos acompanhados atingido.`);
  }
  await db.query(
    `INSERT INTO watches(user_id, game_id, alvo_centavos, ativo) VALUES ($1,$2,$3,1)
     ON CONFLICT (user_id, game_id) DO UPDATE SET alvo_centavos = EXCLUDED.alvo_centavos, ativo = 1`,
    [uid, game.id, alvo],
  );
  const atual = await db.query(
    "SELECT preco_centavos FROM prices WHERE game_id=$1 AND store_id='steam' ORDER BY coletado_em DESC, id DESC LIMIT 1",
    [game.id],
  );
  const preco = atual[0] ? ` Preço atual na Steam: ${formatBRL(atual[0].preco_centavos)}.` : "";
  const regra = alvo === null ? "qualquer queda de preço" : `preço ≤ ${formatBRL(alvo)}`;
  return reply(`✅ Acompanhando **${game.nome}** (${regra}).${preco}`);
}

export async function lista(db: Db, it: any) {
  const rows = await db.query(
    `SELECT g.nome, w.alvo_centavos FROM watches w JOIN games g ON g.id = w.game_id
     WHERE w.user_id=$1 AND w.ativo=1 ORDER BY g.nome`,
    [userId(it)],
  );
  if (rows.length === 0) return reply("Você não está acompanhando nenhum jogo. Use /acompanhar.");
  const linhas = rows.map((r) => `• ${r.nome} — ${r.alvo_centavos === null ? "qualquer queda" : "alvo " + formatBRL(r.alvo_centavos)}`);
  return reply(linhas.join("\n"));
}

export async function remover(db: Db, it: any) {
  const uid = userId(it);
  const termo = (opt(it, "jogo") ?? "").trim();
  if (!termo) return reply("Informe o nome do jogo.");
  const { game, erro } = await resolveGame(db, termo);
  if (!game) return reply(erro!);
  const del = await db.query("DELETE FROM watches WHERE user_id=$1 AND game_id=$2 RETURNING id", [uid, game.id]);
  return reply(del.length ? `🗑️ **${game.nome}** removido da sua lista.` : `Você não acompanhava **${game.nome}**.`);
}

const LOJAS: Record<string, string> = { steam: "Steam", epic: "Epic Games", nuuvem: "Nuuvem" };
const nomesLojas = (ids: string[]) => ids.map((i) => LOJAS[i]).join(", ");

export async function lojas(db: Db, it: any) {
  const uid = userId(it);
  if (!uid) return reply("Não consegui identificar você.");
  const dadas = (it.data?.options ?? []).filter((o: any) => o.name in LOJAS && typeof o.value === "boolean");
  if (dadas.length === 0) {
    const rows = await db.query("SELECT store_id FROM user_stores WHERE discord_id=$1 ORDER BY store_id", [uid]);
    const ids = rows.length ? rows.map((r) => r.store_id) : Object.keys(LOJAS);
    return reply(`Suas lojas: ${nomesLojas(ids)}${rows.length ? "" : " (padrão: todas)"}.`);
  }
  const escolhidas = dadas.filter((o: any) => o.value === true).map((o: any) => o.name as string).sort();
  if (escolhidas.length === 0) return reply("Escolha pelo menos uma loja (marque True em alguma).");
  await db.query("INSERT INTO users(discord_id, criado_em) VALUES ($1, $2) ON CONFLICT DO NOTHING", [uid, new Date().toISOString()]);
  await db.query("DELETE FROM user_stores WHERE discord_id=$1", [uid]);
  for (const loja of escolhidas) {
    await db.query("INSERT INTO user_stores(discord_id, store_id) VALUES ($1, $2)", [uid, loja]);
  }
  return reply(`✅ Alertas só das lojas: ${nomesLojas(escolhidas)}.`);
}
