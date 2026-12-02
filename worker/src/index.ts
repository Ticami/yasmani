import { neon } from "@neondatabase/serverless";
import { acompanhar, lista, lojas, remover, type Db } from "./handlers";
import { likePattern, mensagemBusca, verifyDiscord, type Linha } from "./logic";

export interface Env {
  DISCORD_PUBLIC_KEY: string;
  DATABASE_URL: string;
  MAX_WATCHES_PER_USER?: string;
}

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
    const body = await req.text();
    const ok = await verifyDiscord(
      env.DISCORD_PUBLIC_KEY,
      req.headers.get("x-signature-ed25519") ?? "",
      req.headers.get("x-signature-timestamp") ?? "",
      body,
    );
    if (!ok) return new Response("assinatura inválida", { status: 401 });

    const it = JSON.parse(body);
    if (it.type === 1) return json({ type: 1 }); // PING

    if (it.type === 2 && it.data?.name === "buscar") {
      const termo = String(it.data.options?.find((o: any) => o.name === "nome")?.value ?? "").slice(0, 100);
      if (!termo.trim()) return json({ type: 4, data: { content: "Informe o nome do jogo." } });
      const sql = neon(env.DATABASE_URL);
      const jogos = (await sql`
        SELECT g.id, g.nome, (SELECT MIN(p.preco_centavos) FROM prices p WHERE p.game_id = g.id) AS menor
        FROM games g WHERE g.nome_norm LIKE ${likePattern(termo)} ESCAPE '\\'
        ORDER BY g.nome LIMIT 5`) as { id: number; nome: string; menor: number | null }[];
      const ids = jogos.map((j) => j.id);
      const atuais = ids.length
        ? ((await sql.query(
            `SELECT DISTINCT ON (game_id, store_id) game_id, store_id AS loja, preco_centavos AS centavos, desconto
             FROM prices WHERE game_id = ANY($1::int[]) ORDER BY game_id, store_id, coletado_em DESC, id DESC`,
            [ids],
          )) as any[])
        : [];
      const rows: Linha[] = jogos.map((j) => ({
        nome: j.nome,
        menor: j.menor,
        precos: atuais.filter((a) => a.game_id === j.id),
      }));
      return json({ type: 4, data: { content: mensagemBusca(termo, rows), allowed_mentions: { parse: [] } } });
    }
    if (it.type === 2) {
      const sql = neon(env.DATABASE_URL);
      const db: Db = { query: async (t, p) => (await sql.query(t, p)) as any[] };
      const max = Number(env.MAX_WATCHES_PER_USER ?? 25) || 25;
      try {
        if (it.data?.name === "acompanhar") return json(await acompanhar(db, it, max));
        if (it.data?.name === "lista") return json(await lista(db, it));
        if (it.data?.name === "lojas") return json(await lojas(db, it));
        if (it.data?.name === "remover") return json(await remover(db, it));
      } catch (e) {
        console.error("erro_comando", it.data?.name, String(e));
        return json({ type: 4, data: { content: "Erro interno. Tente de novo em instantes.", flags: 64 } });
      }
    }
    return json({ type: 4, data: { content: "Comando ainda não disponível.", flags: 64 } });
  },
};
