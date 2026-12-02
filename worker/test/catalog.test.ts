import { describe, expect, it } from "vitest";
import { CatalogError, ensureGame, itadSearch, parseAppDetails, type Ctx } from "../src/catalog";
import { autocomplete, type Db } from "../src/handlers";

const ID = "018d937f-1ae9-734c-ba44-2b2d0b6d1f2e";

/** Respostas de exemplo escritas à mão seguindo o openapi.json do ITAD e o formato do appdetails (não são capturas reais). */
const steamOk = {
  "271590": { success: true, data: { type: "game", name: "Grand Theft Auto V", header_image: "https://x/h.jpg",
    price_overview: { currency: "BRL", final: 5990, discount_percent: 50 } } },
};

function fakeFetch(rotas: Record<string, unknown>, chamadas: { url: string; init?: any }[] = []): typeof fetch {
  return (async (url: any, init?: any) => {
    chamadas.push({ url: String(url), init });
    const k = Object.keys(rotas).find((k) => String(url).includes(k));
    if (!k) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(rotas[k]), { status: 200 });
  }) as typeof fetch;
}

function fakeDb(respostas: Record<string, any[]>) {
  const calls: { text: string; params: unknown[] }[] = [];
  const db: Db = {
    async query(text, params) {
      calls.push({ text, params });
      const k = Object.keys(respostas).find((k) => text.includes(k));
      return k ? respostas[k] : [];
    },
  };
  return { db, calls };
}

describe("parseAppDetails", () => {
  it("lê nome e preço em centavos", () => {
    expect(parseAppDetails(271590, steamOk)).toMatchObject({ nome: "Grand Theft Auto V", centavos: 5990, desconto: 50 });
  });
  it("recusa moeda diferente de BRL e DLC", () => {
    const usd = { "1": { success: true, data: { type: "game", name: "x", price_overview: { currency: "USD", final: 10 } } } };
    expect(() => parseAppDetails(1, usd)).toThrow(CatalogError);
    expect(() => parseAppDetails(1, { "1": { success: true, data: { type: "dlc", name: "x" } } })).toThrow(CatalogError);
    expect(() => parseAppDetails(1, { "1": { success: false } })).toThrow(CatalogError);
  });
});

describe("itadSearch", () => {
  it("envia a chave no cabeçalho (nunca na URL) e filtra só jogos", async () => {
    const chamadas: any[] = [];
    const f = fakeFetch({ "/games/search/v1": [{ id: ID, title: "GTA V", type: "game" }, { id: "b", title: "GTA V DLC", type: "dlc" }] }, chamadas);
    const r = await itadSearch({ itadKey: "segredo", fetch: f }, "gta");
    expect(r).toEqual([{ id: ID, title: "GTA V" }]);
    expect(chamadas[0].url).not.toContain("segredo");
    expect(chamadas[0].init.headers["ITAD-API-Key"]).toBe("segredo");
  });
  it("sem chave ou com erro devolve lista vazia", async () => {
    expect(await itadSearch({}, "gta")).toEqual([]);
    expect(await itadSearch({ itadKey: "k", fetch: fakeFetch({}) }, "gta")).toEqual([]);
  });
});

describe("ensureGame", () => {
  const ctx = (rotas: Record<string, unknown>): Ctx => ({ itadKey: "k", fetch: fakeFetch(rotas) });
  it("cadastra o jogo com o nome da Steam e grava o primeiro preço", async () => {
    const { db, calls } = fakeDb({ "INSERT INTO games": [{ id: 9, nome: "Grand Theft Auto V" }] });
    const g = await ensureGame(db, ctx({ "/lookup/shop/61/id/v1": { [ID]: ["sub/1", "app/271590"] }, appdetails: steamOk }), ID);
    expect(g).toEqual({ id: 9, nome: "Grand Theft Auto V" });
    expect(calls.find((c) => c.text.includes("INSERT INTO games"))!.params.slice(0, 4)).toEqual(["Grand Theft Auto V", "grand theft auto v", 271590, ID]);
    expect(calls.find((c) => c.text.includes("INSERT INTO prices"))!.params.slice(0, 3)).toEqual([9, 5990, 50]);
  });
  it("reaproveita jogo já conhecido sem chamar a rede", async () => {
    const { db } = fakeDb({ "WHERE itad_id": [{ id: 3, nome: "Celeste" }] });
    expect(await ensureGame(db, { itadKey: "k", fetch: fakeFetch({}) }, ID)).toEqual({ id: 3, nome: "Celeste" });
  });
  it("jogo fora da Steam é cadastrado pelo ITAD, sem preço até a próxima coleta", async () => {
    const { db, calls } = fakeDb({ "INSERT INTO games": [{ id: 4, nome: "Exclusivo Epic" }] });
    const rotas = {
      "/lookup/shop/61/id/v1": { [ID]: null },
      "/games/info/v2": { id: ID, title: "Exclusivo Epic", type: "game", assets: { banner400: "https://x/b.jpg" } },
    };
    expect(await ensureGame(db, ctx(rotas), ID)).toEqual({ id: 4, nome: "Exclusivo Epic" });
    const ins = calls.find((c) => c.text.includes("INSERT INTO games"))!;
    expect(ins.params).toEqual(["Exclusivo Epic", "exclusivo epic", ID, "https://x/b.jpg"]);
    expect(calls.some((c) => c.text.includes("INSERT INTO prices"))).toBe(false);
  });
  it("fora da Steam e não sendo jogo (DLC) é recusado", async () => {
    const { db } = fakeDb({});
    const rotas = { "/lookup/shop/61/id/v1": { [ID]: null }, "/games/info/v2": { id: ID, title: "x", type: "dlc", assets: {} } };
    await expect(ensureGame(db, ctx(rotas), ID)).rejects.toThrow(CatalogError);
  });
});

describe("autocomplete com catálogo", () => {
  const foco = (value: string) => ({ type: 4, member: { user: { id: "42" } }, data: { name: "acompanhar", options: [{ name: "jogo", value, focused: true }] } });
  it("completa com o ITAD sem repetir o que já está no banco", async () => {
    const { db } = fakeDb({ "FROM games": [{ nome: "GTA V" }] });
    const f = fakeFetch({ "/games/search/v1": [{ id: ID, title: "GTA V", type: "game" }, { id: "x1", title: "GTA IV", type: "game" }] });
    const r = await autocomplete(db, foco("gta"), { itadKey: "k", fetch: f });
    expect(r.data.choices).toEqual([{ name: "GTA V", value: "GTA V" }, { name: "GTA IV", value: "itad:x1" }]);
  });
  it("com menos de 3 letras não consulta o catálogo", async () => {
    const { db } = fakeDb({ "FROM games": [] });
    const f = fakeFetch({ "/games/search/v1": [{ id: ID, title: "GTA V", type: "game" }] });
    expect((await autocomplete(db, foco("gt"), { itadKey: "k", fetch: f })).data.choices).toEqual([]);
  });
});

describe("autocomplete do preço", () => {
  const foco = (jogo: string, preco: string) => ({
    type: 4,
    member: { user: { id: "42" } },
    data: { name: "acompanhar", options: [{ name: "jogo", value: jogo }, { name: "preco", value: preco, focused: true }] },
  });
  const agora = new Date().toISOString();
  it("mostra preço atual, menor histórico e sugestões abaixo do preço", async () => {
    const { db } = fakeDb({
      "FROM games": [{ id: 7, itad_id: ID }],
      "FROM prices": [{ preco_centavos: 10000, coletado_em: agora }],
    });
    const f = fakeFetch({ "/games/storelow/v2": [{ id: ID, lows: [{ shop: { id: 61 }, price: { amount: 40, amountInt: 4000, currency: "BRL" } }] }] });
    const r = await autocomplete(db, foco("Hollow Knight", ""), { itadKey: "k", fetch: f });
    const nomes = r.data.choices.map((c: any) => c.name);
    expect(nomes[0]).toBe("Qualquer queda (Steam hoje: R$ 100,00 · menor já visto: R$ 40,00)");
    expect(r.data.choices).toContainEqual({ name: "20% abaixo: R$ 80,00", value: "80,00" });
    expect(r.data.choices).toContainEqual({ name: "Menor preço já registrado: R$ 40,00", value: "40,00" });
  });
  it("sem dados do jogo ainda oferece 'qualquer queda' e o valor digitado", async () => {
    const { db } = fakeDb({});
    const r = await autocomplete(db, foco("", "25"), { itadKey: "k", fetch: fakeFetch({}) });
    expect(r.data.choices).toEqual([
      { name: "Avisar em R$ 25,00", value: "25" },
      { name: "Qualquer queda", value: "qualquer" },
    ]);
  });
});
