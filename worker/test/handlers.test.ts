import { describe, expect, it } from "vitest";
import { acompanhar, lista, lojas, remover, type Db } from "../src/handlers";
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
  it("respeita o limite", async () => {
    const { db, calls } = fakeDb({ "FROM games": jogo, "COUNT(*)": [{ c: 25 }] });
    expect(msg(await acompanhar(db, cmd("acompanhar", { jogo: "hollow" })))).toContain("Limite de 25");
    expect(calls.some((c) => c.text.includes("INSERT INTO watches"))).toBe(false);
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
  it("lista só do usuário que chamou", async () => {
    const { db, calls } = fakeDb({ "FROM watches w": [{ nome: "Hades", alvo_centavos: 3000 }, { nome: "Celeste", alvo_centavos: null }] });
    const m = msg(await lista(db, cmd("lista")));
    expect(m).toContain("Hades — alvo R$ 30,00");
    expect(m).toContain("Celeste — qualquer queda");
    expect(calls[0].params).toEqual(["42"]);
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
  it("sem opções mostra a escolha atual ou o padrão", async () => {
    expect(msg(await lojas(fakeDb({ "FROM user_stores": [{ store_id: "epic" }] }).db, cmd("lojas")))).toBe("Suas lojas: Epic Games.");
    expect(msg(await lojas(fakeDb({}).db, cmd("lojas")))).toContain("padrão: todas");
  });
  it("grava só as marcadas como True, usando o id do usuário", async () => {
    const { db, calls } = fakeDb({});
    const r = await lojas(db, bools({ steam: true, epic: false, nuuvem: true }));
    expect(msg(r)).toContain("Nuuvem, Steam");
    const inserts = calls.filter((c) => c.text.includes("INSERT INTO user_stores")).map((c) => c.params);
    expect(inserts).toEqual([["42", "nuuvem"], ["42", "steam"]]);
    expect(calls.some((c) => c.text.includes("DELETE FROM user_stores"))).toBe(true);
  });
  it("recusa nenhuma loja marcada sem apagar a escolha anterior", async () => {
    const { db, calls } = fakeDb({});
    expect(msg(await lojas(db, bools({ steam: false })))).toContain("pelo menos uma");
    expect(calls).toHaveLength(0);
  });
});
