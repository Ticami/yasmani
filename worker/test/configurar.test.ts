import { describe, expect, it } from "vitest";
import { configurarCanais, estilizar, getConfig } from "../src/configurar";
import type { Db } from "../src/handlers";

function fakeDb(config: Record<string, string> = {}) {
  const gravados: Record<string, string> = {};
  const db: Db = {
    async query(text, params) {
      if (text.startsWith("SELECT valor")) {
        const v = config[params[0] as string];
        return v ? [{ valor: v }] : [];
      }
      if (text.startsWith("INSERT INTO config")) gravados[params[0] as string] = params[1] as string;
      return [];
    },
  };
  return { db, gravados };
}

function fakeFetch(respostas: (method: string, url: string, body: any) => { status: number; json?: unknown }, chamadas: any[] = []) {
  return (async (url: any, init: any) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    chamadas.push({ method: init.method, url: String(url), body, auth: init.headers.Authorization });
    const r = respostas(init.method, String(url), body);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status });
  }) as typeof fetch;
}

describe("/configurar", () => {
  it("cria os dois canais; no de promoções só o bot escreve", async () => {
    const { db, gravados } = fakeDb();
    const chamadas: any[] = [];
    let n = 0;
    const f = fakeFetch(() => ({ status: 201, json: { id: `10${++n}` } }), chamadas);
    const msg = await configurarCanais(db, { botToken: "tok", botId: "999", fetch: f }, "777");
    expect(gravados).toEqual({ categoria: "101", canal_tutorial: "102", canal_alertas: "104", canal_desejos: "105" });
    expect(chamadas[0].body).toEqual({ name: "Yasmani - Preços", type: 4 });
    const criados = chamadas.filter((c) => c.method === "POST" && c.url.endsWith("/channels") && c.body.type === 0);
    expect(criados.length).toBe(3);
    expect(criados.every((c) => c.body.parent_id === "101")).toBe(true);   // canais dentro da categoria
    expect(criados[0].body.name).toBe("📘" + estilizar("Tutorial"));   // o tutorial é criado primeiro, fica no topo
    const promo = criados[1].body;
    expect(promo.name).toBe("🤑" + estilizar("Promoções"));
    expect(promo.permission_overwrites).toEqual([
      { id: "777", type: 0, deny: "2048" },
      { id: "999", type: 1, allow: "3072" },
    ]);
    expect(criados[2].body.permission_overwrites).toEqual([]);
    expect(criados[0].body.permission_overwrites).toEqual(promo.permission_overwrites);   // tutorial: só o bot escreve
    const post = chamadas.find((c) => c.url.endsWith("/channels/102/messages"));
    expect(post.body.embeds[0].title).toContain("Como usar o Yasmani");
    expect(chamadas[0].auth).toBe("Bot tok");
    expect(msg).toContain("<#104>");
  });
  it("rodar de novo não duplica canais que ainda existem", async () => {
    const { db, gravados } = fakeDb({ canal_alertas: "1", canal_desejos: "2", canal_tutorial: "3", categoria: "9" });
    const chamadas: any[] = [];
    const f = fakeFetch((m) => ({ status: m === "GET" ? 200 : 201, json: { id: "x", guild_id: "7", type: 4, parent_id: "9" } }), chamadas);
    const msg = await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7");
    expect(chamadas.every((c) => c.method === "GET")).toBe(true);
    expect(gravados).toEqual({});
    expect(msg).toContain("já existe");
  });
  it("recria o canal que foi apagado", async () => {
    const { db, gravados } = fakeDb({ canal_alertas: "1", canal_desejos: "2", canal_tutorial: "3", categoria: "9" });
    const f = fakeFetch((m, url) => (m === "GET" && url.endsWith("/1") ? { status: 404 } : m === "GET" ? { status: 200, json: { guild_id: "7", type: 4, parent_id: "9" } } : { status: 201, json: { id: "55" } }));
    await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7");
    expect(gravados).toEqual({ canal_alertas: "55" });
  });
  it("canal configurado em outro servidor é recriado neste", async () => {
    const { db, gravados } = fakeDb({ canal_alertas: "1", canal_desejos: "2", canal_tutorial: "3", categoria: "9" });
    const f = fakeFetch((m) => (m === "GET" ? { status: 200, json: { guild_id: "OUTRO" } } : { status: 201, json: { id: "88" } }));
    await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7");
    expect(gravados).toEqual({ categoria: "88", canal_alertas: "88", canal_desejos: "88", canal_tutorial: "88" });
  });
  it("sem permissão avisa o que fazer", async () => {
    const { db } = fakeDb();
    const f = fakeFetch(() => ({ status: 403 }));
    expect(await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7")).toContain("Gerenciar Canais");
  });
  it("canal que existe fora da categoria é movido para dentro dela", async () => {
    const { db } = fakeDb({ canal_alertas: "1", canal_desejos: "2", canal_tutorial: "3", categoria: "9" });
    const chamadas: any[] = [];
    const f = fakeFetch((m) => ({ status: 200, json: { guild_id: "7", type: m === "GET" ? 4 : 0, parent_id: null } }), chamadas);
    await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7");
    const movidos = chamadas.filter((c) => c.method === "PATCH");
    expect(movidos).toHaveLength(3);
    expect(movidos[0].body).toEqual({ parent_id: "9" });
  });
  it("estiliza o nome em negrito-itálico mantendo os acentos", () => {
    expect(estilizar("Tutorial")).toBe("𝑻𝒖𝒕𝒐𝒓𝒊𝒂𝒍");
    expect(estilizar("Promoções").normalize("NFD")).toContain("̧");   // cedilha preservada
  });
  it("getConfig devolve null quando não há valor", async () => {
    expect(await getConfig(fakeDb().db, "canal_desejos")).toBeNull();
  });
});
