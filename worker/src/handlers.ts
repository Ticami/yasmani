import { CatalogError, ensureGame, itadSearch, ITAD_REF, steamLow, type Ctx } from "./catalog";
import { formatBRL, likePattern, normalize, parseBRL } from "./logic";

export interface Db {
  query(text: string, params: unknown[]): Promise<any[]>;
}

const EPHEMERAL = 64;
const reply = (content: string) => ({
  type: 4,
  data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } },
});

export async function resolveGame(
  db: Db,
  termo: string,
  ctx: Ctx = {},
): Promise<{ game?: { id: number; nome: string }; erro?: string }> {
  const ref = ITAD_REF.exec(termo);
  if (ref) {
    try {
      return { game: await ensureGame(db, ctx, ref[1].toLowerCase()) };
    } catch (e) {
      if (e instanceof CatalogError) return { erro: e.message };
      throw e;
    }
  }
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

export async function acompanhar(db: Db, it: any, maxWatches = 10, ctx: Ctx = {}, maxTracked = 100) {
  const uid = userId(it);
  if (!uid) return reply("Não consegui identificar você.");
  const termo = (opt(it, "jogo") ?? "").trim();
  if (!termo) return reply("Informe o nome do jogo.");
  let alvo: number | null = null;
  const precoTxt = opt(it, "preco")?.trim();
  // "qualquer", "queda" ou "-" = sem preço-alvo (avisa em qualquer queda). Ajuda quem não consegue deixar o campo vazio.
  if (precoTxt && !QUALQUER.test(precoTxt)) {
    try {
      alvo = parseBRL(precoTxt);
    } catch {
      return reply("Preço inválido. Exemplo: 20 ou 19,90.");
    }
    if (alvo <= 0) return reply("O preço-alvo deve ser maior que zero.");
  }
  const { game, erro } = await resolveGame(db, termo, ctx);
  if (!game) return reply(erro!);

  await db.query("INSERT INTO users(discord_id, criado_em) VALUES ($1, $2) ON CONFLICT DO NOTHING", [uid, new Date().toISOString()]);
  const existe = await db.query("SELECT id FROM watches WHERE user_id=$1 AND game_id=$2", [uid, game.id]);
  if (existe.length === 0) {
    const [{ c }] = await db.query("SELECT COUNT(*)::int AS c FROM watches WHERE user_id=$1 AND ativo=1", [uid]);
    if (c >= maxWatches) return reply(`Limite de ${maxWatches} jogos acompanhados atingido.`);
    // Limite do bot inteiro: só conta jogo que ninguém acompanha ainda (quem já é acompanhado não custa mais nada).
    const alguem = await db.query("SELECT 1 FROM watches WHERE game_id=$1 AND ativo=1 LIMIT 1", [game.id]);
    if (alguem.length === 0) {
      const n = (await db.query("SELECT COUNT(DISTINCT game_id)::int AS n FROM watches WHERE ativo=1", []))[0]?.n ?? 0;
      if (n >= maxTracked) return reply(`O bot já acompanha o máximo de ${maxTracked} jogos diferentes. Escolha um jogo que já esteja na lista.`);
    }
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
  const preco = atual[0]
    ? ` Preço atual na Steam: ${formatBRL(atual[0].preco_centavos)}.`
    : " Os preços aparecem na próxima coleta (até 30 minutos).";
  const regra = alvo === null ? "qualquer queda de preço" : `preço ≤ ${formatBRL(alvo)}`;
  return reply(`✅ Acompanhando **${game.nome}** (${regra}).${preco}`);
}

const NOMES_LOJA: Record<string, string> = { steam: "Steam", epic: "Epic", nuuvem: "Nuuvem" };

/** Lista com o preço de agora, o alvo e quanto (%) o preço ainda precisa cair para chegar nele. */
export async function lista(db: Db, it: any, maxWatches = 10) {
  const uid = userId(it);
  const rows = await db.query(
    `SELECT g.id, g.nome, g.steam_app_id, w.alvo_centavos FROM watches w JOIN games g ON g.id = w.game_id
     WHERE w.user_id=$1 AND w.ativo=1 ORDER BY g.nome`,
    [uid],
  );
  if (rows.length === 0) return reply("Você não está acompanhando nenhum jogo. Use /acompanhar.");
  const [precos, lojasUser, links] = await Promise.all([
    db.query(
      `SELECT DISTINCT ON (game_id, store_id) game_id, store_id, preco_centavos FROM prices
       WHERE game_id = ANY($1::int[]) ORDER BY game_id, store_id, coletado_em DESC, id DESC`,
      [rows.map((r) => r.id)],
    ),
    db.query("SELECT store_id FROM user_stores WHERE discord_id=$1", [uid]),
    // Links das lojas (tabela criada pela coleta); se ainda não existir, a lista sai sem link.
    db.query("SELECT game_id, store_id, url FROM game_links WHERE game_id = ANY($1::int[])", [rows.map((r) => r.id)]).catch(() => []),
  ]);
  const minhas = new Set<string>(lojasUser.length ? lojasUser.map((l) => l.store_id) : Object.keys(NOMES_LOJA));
  const linhas = rows.map((r) => {
    const melhor = precos
      .filter((p) => p.game_id === r.id && minhas.has(p.store_id))
      .sort((a, b) => a.preco_centavos - b.preco_centavos)[0];
    const texto = melhor ? `${NOMES_LOJA[melhor.store_id] ?? melhor.store_id} ${formatBRL(melhor.preco_centavos)}` : "";
    const url = !melhor
      ? null
      : melhor.store_id === "steam" && r.steam_app_id
        ? `https://store.steampowered.com/app/${r.steam_app_id}`
        : (links.find((l) => l.game_id === r.id && l.store_id === melhor.store_id)?.url as string | undefined) ?? null;
    const agora = url ? `[${texto}](${url.replace(/\)/g, "%29")})` : texto;
    const alvo = r.alvo_centavos as number | null;
    let detalhe: string;
    if (!melhor) detalhe = "sem preço ainda (aparece na próxima coleta)";
    else if (alvo === null) detalhe = `qualquer queda · agora ${agora}`;
    else if (melhor.preco_centavos <= alvo) detalhe = `✅ já está no alvo · ${agora}`;
    else {
      const pct = Math.round(((melhor.preco_centavos - alvo) * 100) / melhor.preco_centavos);
      detalhe = `precisa cair **${pct}%** · agora ${agora}`;
    }
    const meta = alvo === null ? "qualquer queda" : `alvo **${formatBRL(alvo)}**`;
    return `**${r.nome}**\n↳ ${meta} · ${detalhe}`;
  });
  return {
    type: 4,
    data: {
      flags: EPHEMERAL,
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: `📋 Seus jogos acompanhados (${rows.length}/${maxWatches})`,
          description: linhas.join("\n\n").slice(0, 4000),
          color: 0x00d68f,
          footer: { text: "Mostra o menor preço entre as suas lojas (veja /lojas)" },
        },
      ],
    },
  };
}

export async function remover(db: Db, it: any) {
  const uid = userId(it);
  const termo = (opt(it, "jogo") ?? "").trim();
  if (!termo) return menuRemover(db, uid);
  const { game, erro } = await resolveGame(db, termo);
  if (!game) return reply(erro!);
  const del = await db.query("DELETE FROM watches WHERE user_id=$1 AND game_id=$2 RETURNING id", [uid, game.id]);
  return reply(del.length ? `🗑️ **${game.nome}** removido da sua lista.` : `Você não acompanhava **${game.nome}**.`);
}

/** Sugestões enquanto o usuário digita (interação tipo 4 -> resposta tipo 8). Máximo de 25 opções. */
export async function autocomplete(db: Db, it: any, ctx: Ctx = {}) {
  const foco = (it.data?.options ?? []).find((o: any) => o.focused);
  if (foco?.name === "preco") return autocompletePreco(db, it, ctx);
  const termo = String(foco?.value ?? "").slice(0, 100);
  const padrao = likePattern(termo);
  // /remover sugere só o que o usuário acompanha; os demais sugerem o catálogo todo.
  const rows =
    it.data?.name === "remover"
      ? await db.query(
          `SELECT g.nome FROM watches w JOIN games g ON g.id = w.game_id
           WHERE w.user_id=$1 AND w.ativo=1 AND g.nome_norm LIKE $2 ESCAPE '\\' ORDER BY g.nome LIMIT 25`,
          [userId(it), padrao],
        )
      : await db.query("SELECT nome FROM games WHERE nome_norm LIKE $1 ESCAPE '\\' ORDER BY nome LIMIT 25", [padrao]);
  const choices = rows.map((r) => ({ name: String(r.nome).slice(0, 100), value: String(r.nome).slice(0, 100) }));
  // Completa com o catálogo do ITAD (jogos que ainda não estão no banco). Só a partir de 3 letras.
  if (it.data?.name !== "remover" && termo.trim().length >= 3 && choices.length < 25) {
    const jaTem = new Set(rows.map((r) => normalize(r.nome)));
    for (const g of await itadSearch(ctx, termo)) {
      if (choices.length >= 25) break;
      if (jaTem.has(normalize(g.title))) continue;
      choices.push({ name: g.title.slice(0, 100), value: `itad:${g.id}` });
    }
  }
  return { type: 8, data: { choices } };
}

export const REMOVER_MENU = "remover_sel";

/** /remover sem nome: mostra uma lista para marcar vários jogos de uma vez. */
async function menuRemover(db: Db, uid: string) {
  const rows = await db.query(
    `SELECT g.id, g.nome FROM watches w JOIN games g ON g.id = w.game_id
     WHERE w.user_id=$1 AND w.ativo=1 ORDER BY g.nome LIMIT 25`,
    [uid],
  );
  if (rows.length === 0) return reply("Você não está acompanhando nenhum jogo.");
  return {
    type: 4,
    data: {
      content: "Marque os jogos que você quer parar de acompanhar:",
      flags: EPHEMERAL,
      components: [
        {
          type: 1,
          components: [
            {
              type: 3,
              custom_id: REMOVER_MENU,
              placeholder: "Escolha um ou mais jogos",
              min_values: 1,
              max_values: rows.length,
              options: rows.map((r) => ({ label: String(r.nome).slice(0, 100), value: String(r.id) })),
            },
          ],
        },
      ],
    },
  };
}

/** Resposta ao envio da lista do /remover (interação de componente). Só apaga o que é do próprio usuário. */
export async function removerSelecao(db: Db, it: any) {
  const uid = userId(it);
  const ids = ((it.data?.values ?? []) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 25);
  if (!uid || ids.length === 0) return { type: 7, data: { content: "Nada selecionado.", components: [] } };
  const del = await db.query(
    `DELETE FROM watches w USING games g
     WHERE w.game_id = g.id AND w.user_id=$1 AND w.game_id = ANY($2::int[]) RETURNING g.nome`,
    [uid, ids],
  );
  const nomes = del.map((r) => `• ${r.nome}`).join("\n");
  const content = del.length ? `🗑️ Removido(s) da sua lista:\n${nomes}` : "Esses jogos já não estavam na sua lista.";
  return { type: 7, data: { content, components: [], allowed_mentions: { parse: [] } } };
}

const cortar = (t: string) => (t.length > 100 ? t.slice(0, 99) + "…" : t);
const valorTxt = (c: number) => `${Math.floor(c / 100)},${String(c % 100).padStart(2, "0")}`;
const QUALQUER = /^(qualquer( queda)?|queda|-)$/i;

/** Sugestões do campo "preco": mostram o preço atual da Steam e o menor já registrado do jogo escolhido. */
async function autocompletePreco(db: Db, it: any, ctx: Ctx) {
  const opts = it.data?.options ?? [];
  const digitado = String(opts.find((o: any) => o.name === "preco")?.value ?? "").trim();
  const jogoVal = String(opts.find((o: any) => o.name === "jogo")?.value ?? "").trim();
  let jogoId: number | null = null;
  let low: number | null = null;
  try {
    const ref = ITAD_REF.exec(jogoVal);
    if (ref) {
      const id = ref[1].toLowerCase();
      const [g, l] = await Promise.all([ensureGame(db, ctx, id), steamLow(ctx, id)]);
      jogoId = g.id;
      low = l;
    } else if (jogoVal) {
      const g = (await db.query("SELECT id, itad_id FROM games WHERE nome_norm=$1", [normalize(jogoVal)]))[0];
      jogoId = g?.id ?? null;
      if (g?.itad_id) low = await steamLow(ctx, g.itad_id);
    }
  } catch {
    /* sem dados do jogo: fica só a opção genérica */
  }
  let atual: number | null = null;
  let quando = "";
  if (jogoId !== null) {
    const p = (await db.query(
      "SELECT preco_centavos, coletado_em FROM prices WHERE game_id=$1 AND store_id='steam' ORDER BY coletado_em DESC, id DESC LIMIT 1",
      [jogoId],
    ))[0];
    if (p) {
      atual = p.preco_centavos;
      const d = new Date(p.coletado_em);
      const hoje = d.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);
      quando = hoje ? "hoje" : `em ${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    }
  }
  const info = [atual !== null ? `Steam ${quando}: ${formatBRL(atual)}` : "", low !== null ? `menor já visto: ${formatBRL(low)}` : ""]
    .filter(Boolean)
    .join(" · ");
  const choices: { name: string; value: string }[] = [];
  if (digitado && !QUALQUER.test(digitado)) {
    try {
      choices.push({ name: cortar(`Avisar em ${formatBRL(parseBRL(digitado))}${info ? ` (${info})` : ""}`), value: digitado.slice(0, 100) });
    } catch {
      /* texto que ainda não é um valor: ignora */
    }
  }
  choices.push({ name: cortar(`Qualquer queda${info ? ` (${info})` : ""}`), value: "qualquer" });
  if (atual !== null) {
    for (const pct of [10, 20, 30, 50]) {
      const v = Math.floor((atual * (100 - pct)) / 100);
      if (v > 0) choices.push({ name: `${pct}% abaixo: ${formatBRL(v)}`, value: valorTxt(v) });
    }
  }
  if (low !== null && (atual === null || low < atual)) choices.push({ name: `Menor preço já registrado: ${formatBRL(low)}`, value: valorTxt(low) });
  return { type: 8, data: { choices } };
}

const LOJAS: Record<string, string> = { steam: "Steam", epic: "Epic Games", nuuvem: "Nuuvem" };

const statusLojas = (ativas: string[]) =>
  Object.entries(LOJAS)
    .map(([id, nome]) => `${ativas.includes(id) ? "✅" : "❌"} ${nome}`)
    .join("\n");

/** Sem opções mostra o estado atual; com opções muda só as lojas citadas e mantém as outras como estavam. */
export async function lojas(db: Db, it: any) {
  const uid = userId(it);
  if (!uid) return reply("Não consegui identificar você.");
  const dadas = (it.data?.options ?? []).filter((o: any) => o.name in LOJAS && typeof o.value === "boolean");
  const rows = await db.query("SELECT store_id FROM user_stores WHERE discord_id=$1 ORDER BY store_id", [uid]);
  const atuais: string[] = rows.length ? rows.map((r) => r.store_id) : Object.keys(LOJAS);
  if (dadas.length === 0) {
    return reply(`Lojas dos seus alertas:\n${statusLojas(atuais)}${rows.length ? "" : "\n(padrão: todas)"}`);
  }
  const novas = new Set(atuais);
  for (const o of dadas) {
    if (o.value === true) novas.add(o.name);
    else novas.delete(o.name);
  }
  if (novas.size === 0) return reply("Deixe pelo menos uma loja ativa (marque True em alguma).");
  const escolhidas = [...novas].sort();
  await db.query("INSERT INTO users(discord_id, criado_em) VALUES ($1, $2) ON CONFLICT DO NOTHING", [uid, new Date().toISOString()]);
  await db.query("DELETE FROM user_stores WHERE discord_id=$1", [uid]);
  for (const loja of escolhidas) {
    await db.query("INSERT INTO user_stores(discord_id, store_id) VALUES ($1, $2)", [uid, loja]);
  }
  return reply(`✅ Atualizado. Lojas dos seus alertas:\n${statusLojas(escolhidas)}`);
}
