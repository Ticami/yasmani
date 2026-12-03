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

    const sql = neon(env.DATABASE_URL);
    const db: Db = { query: async (t, p) => (await sql.query(t, p)) as any[] };

    /**
     * O Discord só espera 3 s por uma resposta. Os comandos fazem várias consultas ao banco (e o Neon pode estar
     * "dormindo"), então respondemos "pensando" na hora e editamos a mensagem quando o trabalho termina
     * (o Discord dá 15 minutos para isso).
     */
    const deferir = (efemero: boolean, trabalho: () => Promise<any>) => {
      ctx.waitUntil(
        (async () => {
          let data: any;
          try {
            data = (await trabalho())?.data ?? { content: "Comando ainda não disponível." };
          } catch (e) {
            console.error("erro_comando", it.data?.name, String(e));
            data = { content: "Erro interno. Tente de novo em instantes." };
          }
          const { content, embeds, components, allowed_mentions } = data;
          const r = await fetch(`https://discord.com/api/v10/webhooks/${env.DISCORD_APP_ID}/${it.token}/messages/@original`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content, embeds, components, allowed_mentions: allowed_mentions ?? { parse: [] } }),
          });
          if (!r.ok) console.error("erro_resposta_discord", r.status, await r.text());
        })(),
      );
      return json({ type: 5, data: efemero ? { flags: 64 } : {} });
    };

    if (it.type === 2 && it.data?.name === "configurar") {
      if ((BigInt(it.member?.permissions ?? "0") & 8n) === 0n) {
        return json({ type: 4, data: { content: "Só administradores podem usar /configurar.", flags: 64 } });
      }
      return deferir(true, async () => ({
        data: {
          content: await configurarCanais(db, { botToken: env.DISCORD_BOT_TOKEN, botId: env.DISCORD_APP_ID }, String(it.guild_id)),
        },
      }));
    }

    if (it.type === 2) {
      const nome = it.data?.name as string;
      const max = Number(env.MAX_WATCHES_PER_USER ?? 10) || 10;
      const maxJogos = Number(env.MAX_TRACKED_GAMES ?? 100) || 100;
      // /buscar é público; os demais comandos respondem só para quem os usou.
      return deferir(nome !== "buscar", async () => {
        // Com o canal de desejos configurado, os comandos só valem nele.
        const desejos = await getConfig(db, "canal_desejos").catch(() => null);
        if (desejos && it.channel_id !== desejos) {
          return { data: { content: `Use este comando em <#${desejos}>.`, allowed_mentions: { parse: [] } } };
        }
        if (nome === "acompanhar") return acompanhar(db, it, max, { itadKey: env.ITAD_API_KEY }, maxJogos);
        if (nome === "lista") return lista(db, it, max);
        if (nome === "lojas") return lojas(db, it);
        if (nome === "remover") return remover(db, it);
        if (nome === "buscar") return buscar(db, it, env);
        return undefined;
      });
    }

    if (it.type === 3) {
      // Seleção na lista do /remover.
      if (it.data?.custom_id !== REMOVER_MENU) return json({ type: 6 });
      try {
        return json(await removerSelecao(db, it));
      } catch (e) {
        console.error("erro_componente", String(e));
        return json({ type: 7, data: { content: "Erro interno. Tente de novo em instantes.", components: [] } });
      }
    }

    if (it.type === 4) {
      // Autocomplete: nunca devolver erro ao Discord, no pior caso a lista de sugestões fica vazia.
      try {
        return json(await autocomplete(db, it, { itadKey: env.ITAD_API_KEY }));
      } catch (e) {
        console.error("erro_autocomplete", String(e));
        return json({ type: 8, data: { choices: [] } });
      }
    }

    return json({ type: 4, data: { content: "Comando ainda não disponível.", flags: 64 } });
  },
};

async function buscar(db: Db, it: any, env: Env) {
  let termo = String(it.data.options?.find((o: any) => o.name === "nome")?.value ?? "").slice(0, 100);
  if (!termo.trim()) return { data: { content: "Informe o nome do jogo." } };
  if (ITAD_REF.test(termo)) {
    // Sugestão do catálogo: cadastra o jogo (com o preço da Steam) e busca pelo nome oficial.
    const r = await resolveGame(db, termo, { itadKey: env.ITAD_API_KEY });
    if (!r.game) return { data: { content: r.erro } };
    termo = r.game.nome;
  }
  const jogos = (await db.query(
    `SELECT g.id, g.nome, (SELECT MIN(p.preco_centavos) FROM prices p WHERE p.game_id = g.id) AS menor
     FROM games g WHERE g.nome_norm LIKE $1 ESCAPE '\\' ORDER BY g.nome LIMIT 5`,
    [likePattern(termo)],
  )) as { id: number; nome: string; menor: number | null }[];
  const ids = jogos.map((j) => j.id);
  const atuais = ids.length
    ? await db.query(
        `SELECT DISTINCT ON (game_id, store_id) game_id, store_id AS loja, preco_centavos AS centavos, desconto
         FROM prices WHERE game_id = ANY($1::int[]) ORDER BY game_id, store_id, coletado_em DESC, id DESC`,
        [ids],
      )
    : [];
  const rows: Linha[] = jogos.map((j) => ({
    nome: j.nome,
    menor: j.menor,
    precos: atuais.filter((a) => a.game_id === j.id),
  }));
  return { data: { content: mensagemBusca(termo, rows), allowed_mentions: { parse: [] } } };
}
