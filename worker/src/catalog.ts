import type { Db } from "./handlers";
import { normalize } from "./logic";

const ITAD = "https://api.isthereanydeal.com";
const STEAM_SHOP_ID = 61; // mesmo id usado no cliente Python

/** Valor das sugestões vindas do catálogo: "itad:<uuid>". Nomes já conhecidos vão como texto puro. */
export const ITAD_REF = /^itad:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export class CatalogError extends Error {}

export interface Ctx {
  itadKey?: string;
  fetch?: typeof fetch;
}

/** Busca por nome no catálogo do ITAD (só jogos). Qualquer falha vira lista vazia: o autocomplete nunca quebra. */
export async function itadSearch(ctx: Ctx, termo: string): Promise<{ id: string; title: string }[]> {
  if (!ctx.itadKey) return [];
  const f = ctx.fetch ?? fetch;
  try {
    const r = await f(`${ITAD}/games/search/v1?title=${encodeURIComponent(termo)}&results=15`, {
      headers: { "ITAD-API-Key": ctx.itadKey },
      signal: AbortSignal.timeout(1800),
    });
    if (!r.ok) return [];
    const data = (await r.json()) as any[];
    return data.filter((g) => g?.type === "game" && g.id && g.title).map((g) => ({ id: String(g.id), title: String(g.title) }));
  } catch {
    return [];
  }
}

export interface SteamGame {
  nome: string;
  centavos: number | null; // null = sem preço (ex.: gratuito ou ainda sem lançamento)
  desconto: number;
  capa: string | null;
}

/** Interpreta a resposta de appdetails (cc=br). Nunca aceita moeda diferente de BRL. */
export function parseAppDetails(appId: number, json: any): SteamGame {
  const e = json?.[String(appId)];
  if (!e?.success || !e.data) throw new CatalogError("A Steam não retornou dados desse jogo.");
  const d = e.data;
  if (d.type !== "game") throw new CatalogError("Só acompanho jogos (não DLC, trilhas ou softwares).");
  const po = d.price_overview;
  if (po && po.currency !== "BRL") throw new CatalogError("A Steam não devolveu o preço em reais.");
  return {
    nome: String(d.name).slice(0, 200),
    centavos: po ? Number(po.final) : null,
    desconto: po ? Number(po.discount_percent ?? 0) : 0,
    capa: d.header_image ? String(d.header_image) : null,
  };
}

const INDISPONIVEL = "Não consegui consultar o catálogo agora. Tente de novo em instantes.";

/** Jogo que não existe na Steam (ex.: exclusivo da Epic): cadastra pelo ITAD. O preço chega na próxima coleta. */
async function cadastrarSemSteam(db: Db, ctx: Ctx, itadId: string): Promise<{ id: number; nome: string }> {
  const f = ctx.fetch ?? fetch;
  let info: any;
  try {
    const r = await f(`${ITAD}/games/info/v2?id=${encodeURIComponent(itadId)}`, {
      headers: { "ITAD-API-Key": ctx.itadKey! },
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) throw new Error(`itad ${r.status}`);
    info = await r.json();
  } catch {
    throw new CatalogError(INDISPONIVEL);
  }
  if (info?.type !== "game" || !info.title) throw new CatalogError("Só acompanho jogos (não DLC, trilhas ou softwares).");
  const nome = String(info.title).slice(0, 200);
  const assets = info.assets ?? {};
  const capa = assets.banner600 ?? assets.banner400 ?? assets.boxart ?? null;
  const [jogo] = await db.query(
    "INSERT INTO games(nome, nome_norm, steam_app_id, itad_id, capa_url) VALUES ($1,$2,NULL,$3,$4) RETURNING id, nome",
    [nome, normalize(nome), itadId, capa],
  );
  return jogo;
}

/**
 * Garante que o jogo escolhido na sugestão exista no banco (com o primeiro preço da Steam) e devolve {id, nome}.
 * O nome vem sempre da Steam, nunca do texto que o usuário enviou.
 */
export async function ensureGame(db: Db, ctx: Ctx, itadId: string): Promise<{ id: number; nome: string }> {
  const conhecido = await db.query("SELECT id, nome FROM games WHERE itad_id=$1", [itadId]);
  if (conhecido[0]) return conhecido[0];
  if (!ctx.itadKey) throw new CatalogError("A busca no catálogo não está configurada.");
  const f = ctx.fetch ?? fetch;

  let appId: number | null = null;
  try {
    const r = await f(`${ITAD}/lookup/shop/${STEAM_SHOP_ID}/id/v1`, {
      method: "POST",
      headers: { "ITAD-API-Key": ctx.itadKey, "content-type": "application/json" },
      body: JSON.stringify([itadId]),
      signal: AbortSignal.timeout(2000),
    });
    if (!r.ok) throw new Error(`itad ${r.status}`);
    const res = (await r.json()) as Record<string, string[] | null>;
    const ref = (res[itadId] ?? []).find((s) => s.startsWith("app/"));
    appId = ref ? Number(ref.slice(4)) : null;
  } catch {
    throw new CatalogError(INDISPONIVEL);
  }
  if (!appId) return cadastrarSemSteam(db, ctx, itadId);

  const porApp = await db.query("SELECT id, nome FROM games WHERE steam_app_id=$1", [appId]);
  if (porApp[0]) {
    await db.query("UPDATE games SET itad_id=$1 WHERE steam_app_id=$2 AND itad_id IS NULL", [itadId, appId]);
    return porApp[0];
  }

  let steam: SteamGame;
  try {
    const r = await f(`https://store.steampowered.com/api/appdetails?appids=${appId}&cc=br&l=portuguese`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) throw new Error(`steam ${r.status}`);
    steam = parseAppDetails(appId, await r.json());
  } catch (e) {
    if (e instanceof CatalogError) throw e;
    throw new CatalogError(INDISPONIVEL);
  }

  const [jogo] = await db.query(
    `INSERT INTO games(nome, nome_norm, steam_app_id, itad_id, capa_url) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (steam_app_id) DO UPDATE SET itad_id = COALESCE(games.itad_id, EXCLUDED.itad_id)
     RETURNING id, nome`,
    [steam.nome, normalize(steam.nome), appId, itadId, steam.capa],
  );
  if (steam.centavos !== null) {
    await db.query(
      `INSERT INTO prices(game_id, store_id, preco_centavos, moeda, desconto, coletado_em, fonte)
       VALUES ($1,'steam',$2,'BRL',$3,$4,'steam_appdetails')`,
      [jogo.id, steam.centavos, steam.desconto, new Date().toISOString()],
    );
  }
  return jogo;
}

/** Menor preço já registrado da Steam em BRL (centavos), segundo o ITAD. Qualquer falha devolve null. */
export async function steamLow(ctx: Ctx, itadId: string): Promise<number | null> {
  if (!ctx.itadKey) return null;
  const f = ctx.fetch ?? fetch;
  try {
    const r = await f(`${ITAD}/games/storelow/v2?country=BR&shops=${STEAM_SHOP_ID}`, {
      method: "POST",
      headers: { "ITAD-API-Key": ctx.itadKey, "content-type": "application/json" },
      body: JSON.stringify([itadId]),
      signal: AbortSignal.timeout(1500),
    });
    if (!r.ok) return null;
    const data = (await r.json()) as any[];
    const low = data?.[0]?.lows?.find((l: any) => l?.shop?.id === STEAM_SHOP_ID);
    if (!low || low.price?.currency !== "BRL" || !Number.isInteger(low.price.amountInt)) return null;
    return low.price.amountInt as number;
  } catch {
    return null;
  }
}
