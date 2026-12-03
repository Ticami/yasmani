import { describe, expect, it } from "vitest";
import { configurarCanais, getConfig } from "../src/configurar";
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
    expect(gravados).toEqual({ canal_alertas: "101", canal_desejos: "102" });
    const promo = chamadas[0].body;
    expect(promo.name).toBe("promocoes");
    expect(promo.permission_overwrites).toEqual([
      { id: "777", type: 0, deny: "2048" },
      { id: "999", type: 1, allow: "3072" },
    ]);
    expect(chamadas[1].body.permission_overwrites).toEqual([]);
    expect(chamadas[0].auth).toBe("Bot tok");
    expect(msg).toContain("<#101>");
  });
  it("rodar de novo não duplica canais que ainda existem", async () => {
    const { db, gravados } = fakeDb({ canal_alertas: "1", canal_desejos: "2" });
    const chamadas: any[] = [];
    const f = fakeFetch((m) => ({ status: m === "GET" ? 200 : 201, json: { id: "x", guild_id: "7" } }), chamadas);
    const msg = await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7");
    expect(chamadas.every((c) => c.method === "GET")).toBe(true);
    expect(gravados).toEqual({});
    expect(msg).toContain("já existe");
  });
  it("recria o canal que foi apagado", async () => {
    const { db, gravados } = fakeDb({ canal_alertas: "1", canal_desejos: "2" });
    const f = fakeFetch((m, url) => (m === "GET" && url.endsWith("/1") ? { status: 404 } : m === "GET" ? { status: 200, json: { guild_id: "7" } } : { status: 201, json: { id: "55" } }));
    await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7");
    expect(gravados).toEqual({ canal_alertas: "55" });
  });
  it("canal configurado em outro servidor é recriado neste", async () => {
    const { db, gravados } = fakeDb({ canal_alertas: "1", canal_desejos: "2" });
    const f = fakeFetch((m) => (m === "GET" ? { status: 200, json: { guild_id: "OUTRO" } } : { status: 201, json: { id: "88" } }));
    await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7");
    expect(gravados).toEqual({ canal_alertas: "88", canal_desejos: "88" });
  });
  it("sem permissão avisa o que fazer", async () => {
    const { db } = fakeDb();
    const f = fakeFetch(() => ({ status: 403 }));
    expect(await configurarCanais(db, { botToken: "t", botId: "9", fetch: f }, "7")).toContain("Gerenciar Canais");
  });
  it("getConfig devolve null quando não há valor", async () => {
    expect(await getConfig(fakeDb().db, "canal_desejos")).toBeNull();
  });
});
