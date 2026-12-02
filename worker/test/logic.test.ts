import { describe, expect, it } from "vitest";
import { formatBRL, likePattern, mensagemBusca, verifyDiscord } from "../src/logic";

describe("logic", () => {
  it("formata centavos em BRL", () => {
    expect(formatBRL(129990)).toBe("R$ 1.299,90");
    expect(formatBRL(5)).toBe("R$ 0,05");
  });
  it("normaliza acento e escapa curingas", () => {
    expect(likePattern("Pokémon")).toBe("%pokemon%");
    expect(likePattern("100%_")).toBe("%100\\%\\_%");
  });
  it("monta a mensagem", () => {
    expect(mensagemBusca("x", [])).toContain("Nenhum jogo");
    const m = mensagemBusca("h", [
      { nome: "Hollow Knight", menor: 2000, precos: [{ loja: "steam", centavos: 2349, desconto: 50 }, { loja: "epic", centavos: 2500, desconto: 0 }] },
    ]);
    expect(m).toContain("Steam: R$ 23,49 (-50%) · Epic: R$ 25,00");
    expect(m).toContain("menor já visto: R$ 20,00");
  });
  it("valida assinatura Ed25519 real e rejeita adulterada", async () => {
    const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
    const pub = hex(await crypto.subtle.exportKey("raw", kp.publicKey));
    const sig = hex(await crypto.subtle.sign("Ed25519", kp.privateKey, new TextEncoder().encode("123" + '{"type":1}')));
    expect(await verifyDiscord(pub, sig, "123", '{"type":1}')).toBe(true);
    expect(await verifyDiscord(pub, sig, "123", '{"type":2}')).toBe(false);
    expect(await verifyDiscord(pub, "zz", "123", "{}")).toBe(false);
  });
});
