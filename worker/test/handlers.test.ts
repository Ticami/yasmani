import { describe, expect, it } from "vitest";
import { acompanhar, autocomplete, lista, lojas, remover, removerSelecao, type Db } from "../src/handlers";
import { parseBRL } from "../src/logic";

const cmd = (name: string, opts: Record<string, string> = {}) => ({
  type: 2,
  member: { user: { id: "42" } },
  data: { name, options: Object.entries(opts).map(([name, value]) => ({ name, value })) },
});

/** Db falso: responde por trecho do SQL e registra as chamadas. */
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
const msg = (r: any) => r.data.content as string;

describe("parseBRL", () => {
  it("converte para centavos", () => {
    expect(parseBRL("R$ 1.299,90")).toBe(129990);
    expect(parseBRL("20")).toBe(2000);
    expect(parseBRL("20,5")).toBe(2050);
    expect(parseBRL("19.9")).toBe(1990);
    expect(() => parseBRL("abc")).toThrow();
    expect(() => parseBRL("-5")).toThrow();
  });
});

describe("autocomplete", () => {
  const foco = (name: string, value: string) => ({
    type: 4,
    member: { user: { id: "42" } },
    data: { name, options: [{ name: "jogo", value, type: 3, focused: true }] },
  });
  it("sugere jogos do catálogo, normalizando o que foi digitado", async () => {
    const { db, calls } = fakeDb({ "FROM games": [{ nome: "Hollow Knight" }, { nome: "Hollow Knight: Silksong" }] });
    const r = await autocomplete(db, foco("acompanhar", "HÓLLOW"));
    expect(r.type).toBe(8);
    expect(r.data.choices).toEqual([
      { name: "Hollow Knight", value: "Hollow Knight" },
      { name: "Hollow Knight: Silksong", value: "Hollow Knight: Silksong" },
    ]);
    expect(calls[0].params).toEqual(["%hollow%"]);
  });
  it("/remover sugere só o que o usuário acompanha", async () => {
    const { db, calls } = fakeDb({ "FROM watches": [{ nome: "Celeste" }] });
    const r = await autocomplete(db, foco("remover", "cel"));
    expect(r.data.choices).toEqual([{ name: "Celeste", value: "Celeste" }]);
    expect(calls[0].params).toEqual(["42", "%cel%"]);
  });
});

describe("/acompanhar", () => {
  const jogo = [{ id: 7, nome: "Hollow Knight" }];
  it("grava a watch com alvo em centavos e mostra o preço atual", async () => {
    const { db, calls } = fakeDb({ "FROM games": jogo, "FROM prices": [{ preco_centavos: 2349 }], "COUNT(*)": [{ c: 0 }] });
    const r = await acompanhar(db, cmd("acompanhar", { jogo: "hollow", preco: "20" }));
    expect(msg(r)).toContain("preço ≤ R$ 20,00");
    expect(msg(r)).toContain("R$ 23,49");
    expect(calls.find((c) => c.text.includes("INSERT INTO watches"))!.params).toEqual(["42", 7, 2000]);
  });
  it("sem preço = qualquer queda (alvo nulo)", async () => {
    const { db, calls } = fakeDb({ "FROM games": jogo, "COUNT(*)": [{ c: 0 }] });
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "hollow" })))).toContain("qualquer queda");
    expect(calls.find((c) => c.text.includes("INSERT INTO watches"))!.params[2]).toBeNull();
  });
  it("'qualquer' no preço vale como qualquer queda", async () => {
    const { db, calls } = fakeDb({ "FROM games": jogo, "COUNT(*)": [{ c: 0 }] });
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "hollow", preco: "Qualquer" })))).toContain("qualquer queda");
    expect(calls.find((c) => c.text.includes("INSERT INTO watches"))!.params[2]).toBeNull();
  });
  it("respeita o limite", async () => {
    const { db, calls } = fakeDb({ "FROM games": jogo, "COUNT(*)": [{ c: 25 }] });
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "hollow" })))).toContain("Limite de 10");
    expect(calls.some((c) => c.text.includes("INSERT INTO watches"))).toBe(false);
  });
  it("respeita o limite de jogos do bot, mas deixa entrar em jogo que já é acompanhado", async () => {
    const cheio = { "FROM games": jogo, "COUNT(*)": [{ c: 0 }], "COUNT(DISTINCT": [{ n: 100 }] };
    const novo = fakeDb(cheio);
    expect(msg(await acompanhar(novo.db, cmd("acompanhar", { jogo: "hollow" })))).toContain("máximo de 100");
    expect(novo.calls.some((c) => c.text.includes("INSERT INTO watches"))).toBe(false);
    const comum = fakeDb({ ...cheio, "SELECT 1 FROM watches": [{ "?column?": 1 }] });
    expect(msg(await acompanhar(comum.db, cmd("acompanhar", { jogo: "hollow" })))).toContain("Acompanhando");
  });
  it("atualizar jogo existente não conta no limite", async () => {
    const { db } = fakeDb({ "FROM games": jogo, "FROM watches WHERE": [{ id: 1 }], "COUNT(*)": [{ c: 25 }] });
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "hollow", preco: "10" })))).toContain("Acompanhando");
  });
  it("preço inválido, zero, nenhum jogo, ambíguo e nome exato", async () => {
    const { db } = fakeDb({});
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "x", preco: "abc" })))).toContain("inválido");
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "x", preco: "0" })))).toContain("maior que zero");
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "x" })))).toContain("Nenhum jogo");
    const dois = [{ id: 1, nome: "Portal" }, { id: 2, nome: "Portal 2" }];
    const amb = fakeDb({ "FROM games": dois }).db;
    expect(msg(await acompanhar(amb, cmd("acompanhar", { jogo: "port" })))).toContain("Seja mais específico");
    const exato = fakeDb({ "FROM games": dois, "COUNT(*)": [{ c: 0 }] }).db;
    expect(msg(await acompanhar(exato, cmd("acompanhar", { jogo: "portal" })))).toContain("**Portal**");
  });
});

describe("/lista e /remover", () => {
  const desc = (r: any) => r.data.embeds[0].description as string;
  it("lista com preço de agora, alvo e % que falta cair", async () => {
    const { db, calls } = fakeDb({
      "FROM watches w": [{ id: 1, nome: "Hades", alvo_centavos: 3000 }, { id: 2, nome: "Celeste", alvo_centavos: null }, { id: 3, nome: "Balatro", alvo_centavos: 5000 }, { id: 4, nome: "Novo", alvo_centavos: 1000 }],
      "FROM prices": [
        { game_id: 1, store_id: "steam", preco_centavos: 6000 },
        { game_id: 1, store_id: "epic", preco_centavos: 7000 },
        { game_id: 2, store_id: "steam", preco_centavos: 2000 },
        { game_id: 3, store_id: "steam", preco_centavos: 4499 },
      ],
    });
    const r: any = await lista(db, cmd("lista"));
    const d = desc(r);
    expect(r.data.embeds[0].title).toBe("📋 Seus jogos acompanhados (4/10)");
    expect(d).toContain("**Hades**");
    expect(d).toContain("alvo **R$ 30,00** · precisa cair **50%** · agora Steam R$ 60,00");
    expect(d).toContain("qualquer queda · agora Steam R$ 20,00");
    expect(d).toContain("✅ já está no alvo · Steam R$ 44,99");
    expect(d).toContain("sem preço ainda");
    expect(calls[0].params).toEqual(["42"]);
  });
  it("coloca o link da loja onde o preço está mais barato", async () => {
    const { db } = fakeDb({
      "FROM watches w": [{ id: 1, nome: "Hades", steam_app_id: 1145360, alvo_centavos: 3000 }, { id: 2, nome: "Lies of P", steam_app_id: 5, alvo_centavos: 12495 }],
      "FROM prices": [
        { game_id: 1, store_id: "steam", preco_centavos: 2000 },
        { game_id: 2, store_id: "steam", preco_centavos: 20000 },
        { game_id: 2, store_id: "nuuvem", preco_centavos: 9990 },
      ],
      "FROM game_links": [{ game_id: 2, store_id: "nuuvem", url: "https://nuuvem.com/lies-of-p" }],
    });
    const d = desc(await lista(db, cmd("lista")));
    expect(d).toContain("[Steam R$ 20,00](https://store.steampowered.com/app/1145360)");
    expect(d).toContain("[Nuuvem R$ 99,90](https://nuuvem.com/lies-of-p)");
  });
  it("considera só as lojas escolhidas pelo usuário", async () => {
    const { db } = fakeDb({
      "FROM watches w": [{ id: 1, nome: "Hades", alvo_centavos: 3000 }],
      "FROM prices": [{ game_id: 1, store_id: "steam", preco_centavos: 5000 }, { game_id: 1, store_id: "epic", preco_centavos: 4000 }],
      "FROM user_stores": [{ store_id: "steam" }],
    });
    expect(desc(await lista(db, cmd("lista")))).toContain("agora Steam R$ 50,00");
  });
  it("lista vazia", async () => {
    expect(msg(await lista(fakeDb({}).db, cmd("lista")))).toContain("nenhum jogo");
  });
  it("remove e avisa quando não acompanhava", async () => {
    const jogos = { "FROM games": [{ id: 7, nome: "Hades" }] };
    expect(msg(await remover(fakeDb({ ...jogos, "DELETE FROM watches": [{ id: 1 }] }).db, cmd("remover", { jogo: "hades" })))).toContain("removido");
    expect(msg(await remover(fakeDb(jogos).db, cmd("remover", { jogo: "hades" })))).toContain("não acompanhava");
  });
});

describe("/lojas", () => {
  const bools = (o: Record<string, boolean>) => cmd("lojas", o as any);
  it("sem opções mostra o estado de cada loja", async () => {
    const r = msg(await lojas(fakeDb({ "FROM user_stores": [{ store_id: "epic" }] }).db, cmd("lojas")));
    expect(r).toContain("✅ Epic Games");
    expect(r).toContain("❌ Steam");
    expect(msg(await lojas(fakeDb({}).db, cmd("lojas")))).toContain("padrão: todas");
  });
  it("muda só a loja citada e mantém as outras", async () => {
    const { db, calls } = fakeDb({ "FROM user_stores": [{ store_id: "epic" }] });
    const r = msg(await lojas(db, bools({ steam: true })));
    expect(r).toContain("✅ Steam");
    expect(r).toContain("✅ Epic Games");
    expect(r).toContain("❌ Nuuvem");
    const inserts = calls.filter((c) => c.text.includes("INSERT INTO user_stores")).map((c) => c.params);
    expect(inserts).toEqual([["42", "epic"], ["42", "steam"]]);
  });
  it("sem escolha anterior, desligar uma loja parte de todas ligadas", async () => {
    const { db, calls } = fakeDb({});
    expect(msg(await lojas(db, bools({ epic: false })))).toContain("❌ Epic Games");
    const inserts = calls.filter((c) => c.text.includes("INSERT INTO user_stores")).map((c) => c.params);
    expect(inserts).toEqual([["42", "nuuvem"], ["42", "steam"]]);
  });
  it("recusa ficar sem nenhuma loja e não mexe na escolha anterior", async () => {
    const { db, calls } = fakeDb({ "FROM user_stores": [{ store_id: "steam" }] });
    expect(msg(await lojas(db, bools({ steam: false })))).toContain("pelo menos uma");
    expect(calls.some((c) => c.text.includes("DELETE") || c.text.includes("INSERT"))).toBe(false);
  });
});

describe("/remover em lote", () => {
  it("sem nome mostra lista para marcar vários", async () => {
    const { db } = fakeDb({ "JOIN games": [{ id: 1, nome: "Celeste" }, { id: 2, nome: "Hades" }] });
    const r: any = await remover(db, cmd("remover"));
    const menu = r.data.components[0].components[0];
    expect(menu.max_values).toBe(2);
    expect(menu.options).toEqual([{ label: "Celeste", value: "1" }, { label: "Hades", value: "2" }]);
    expect(r.data.flags).toBe(64);
  });
  it("sem nada acompanhado avisa", async () => {
    const { db } = fakeDb({});
    expect(msg(await remover(db, cmd("remover")))).toContain("não está acompanhando");
  });
  it("apaga só do usuário que clicou e ignora valores inválidos", async () => {
    const { db, calls } = fakeDb({ "DELETE FROM watches": [{ nome: "Celeste" }, { nome: "Hades" }] });
    const r: any = await removerSelecao(db, { type: 3, member: { user: { id: "42" } }, data: { custom_id: "remover_sel", values: ["1", "2", "x", "-3"] } });
    expect(calls[0].params).toEqual(["42", [1, 2]]);
    expect(r.type).toBe(7);
    expect(r.data.content).toContain("Celeste");
    expect(r.data.components).toEqual([]);
  });
});
