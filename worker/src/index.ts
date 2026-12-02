import { neon } from "@neondatabase/serverless";
import { ITAD_REF } from "./catalog";
import { configurarCanais, getConfig } from "./configurar";
import { acompanhar, autocomplete, lista, lojas, remover, REMOVER_MENU, removerSelecao, resolveGame, type Db } from "./handlers";
import { likePattern, mensagemBusca, verifyDiscord, type Linha } from "./logic";

export interface Env {
  DISCORD_PUBLIC_KEY: string;
  DATABASE_URL: string;
  ITAD_API_KEY?: string;
  DISCORD_BOT_TOKEN?: string; // só para criar os canais no /configurar
  DISCORD_APP_ID?: string;
  MAX_WATCHES_PER_USER?: string;
  MAX_TRACKED_GAMES?: string;
  ALLOWED_GUILD_ID?: string; // se definido, o bot só responde nesse servidor
}

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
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

    // Trava de servidor: só o servidor autorizado usa o bot (o PING de verificação do Discord passa antes).
    if (env.ALLOWED_GUILD_ID && it.guild_id !== env.ALLOWED_GUILD_ID) {
      if (it.type === 4) return json({ type: 8, data: { choices: [] } });
      return json({ type: 4, data: { content: "Este bot só funciona no servidor autorizado.", flags: 64 } });
    }

    if (it.type === 2) {
      const sql = neon(env.DATABASE_URL);
      const db: Db = { query: async (t, p) => (await sql.query(t, p)) as any[] };
      if (it.data?.name === "configurar") {
        if ((BigInt(it.member?.permissions ?? "0") & 8n) === 0n) {
          return json({ type: 4, data: { content: "Só administradores podem usar /configurar.", flags: 64 } });
        }
        // Criar canais passa dos 3 s do Discord: responde "pensando" e edita a resposta quando terminar.
        const aviso = async (content: string) => {
          await fetch(`https://discord.com/api/v10/webhooks/${env.DISCORD_APP_ID}/${it.token}/messages/@original`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
          });
        };
        ctx.waitUntil(
          configurarCanais(db, { botToken: env.DISCORD_BOT_TOKEN, botId: env.DISCORD_APP_ID }, String(it.guild_id))
            .catch((e) => {
              console.error("erro_configurar", String(e));
              return "Erro ao criar os canais. Tente de novo em instantes.";
            })
            .then(aviso),
        );
        return json({ type: 5, data: { flags: 64 } });
      }
      // Com o canal de desejos configurado, os comandos só valem nele.
      const desejos = await getConfig(db, "canal_desejos").catch(() => null);
      if (desejos && it.channel_id !== desejos) {
        return json({ type: 4, data: { content: `Use este comando em <#${desejos}>.`, flags: 64, allowed_mentions: { parse: [] } } });
      }
    }

    if (it.type === 3) {
      // Clique/seleção em componente de mensagem (hoje só a lista do /remover).
      if (it.data?.custom_id !== REMOVER_MENU) return json({ type: 6 });
      try {
        const sql = neon(env.DATABASE_URL);
        return json(await removerSelecao({ query: async (t, p) => (await sql.query(t, p)) as any[] }, it));
      } catch (e) {
        console.error("erro_componente", String(e));
        return json({ type: 7, data: { content: "Erro interno. Tente de novo em instantes.", components: [] } });
      }
    }

    if (it.type === 4) {
      // Autocomplete: nunca devolver erro ao Discord, no pior caso a lista de sugestões fica vazia.
      try {
        const sql = neon(env.DATABASE_URL);
        return json(await autocomplete({ query: async (t, p) => (await sql.query(t, p)) as any[] }, it, { itadKey: env.ITAD_API_KEY }));
      } catch (e) {
        console.error("erro_autocomplete", String(e));
        return json({ type: 8, data: { choices: [] } });
      }
    }

    if (it.type === 2 && it.data?.name === "buscar") {
      let termo = String(it.data.options?.find((o: any) => o.name === "nome")?.value ?? "").slice(0, 100);
      if (!termo.trim()) return json({ type: 4, data: { content: "Informe o nome do jogo." } });
      const sql = neon(env.DATABASE_URL);
      if (ITAD_REF.test(termo)) {
        // Sugestão do catálogo: cadastra o jogo (com o preço da Steam) e busca pelo nome oficial.
        const r = await resolveGame({ query: async (t, p) => (await sql.query(t, p)) as any[] }, termo, { itadKey: env.ITAD_API_KEY });
        if (!r.game) return json({ type: 4, data: { content: r.erro, flags: 64 } });
        termo = r.game.nome;
      }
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
      const max = Number(env.MAX_WATCHES_PER_USER ?? 10) || 10;
      const maxJogos = Number(env.MAX_TRACKED_GAMES ?? 100) || 100;
      try {
        if (it.data?.name === "acompanhar") return json(await acompanhar(db, it, max, { itadKey: env.ITAD_API_KEY }, maxJogos));
        if (it.data?.name === "lista") return json(await lista(db, it, max));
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
