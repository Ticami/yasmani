export function normalize(texto: string): string {
  return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

/** Escapa curingas do LIKE (usar com ESCAPE '\'). */
export function likePattern(termo: string): string {
  return "%" + normalize(termo).replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}

export function formatBRL(centavos: number): string {
  const reais = Math.floor(centavos / 100);
  const cts = String(centavos % 100).padStart(2, "0");
  return `R$ ${reais.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${cts}`;
}

export interface Linha {
  nome: string;
  atual: number | null;
  menor: number | null;
  desconto: number | null;
}

export function mensagemBusca(termo: string, linhas: Linha[]): string {
  if (linhas.length === 0) return `Nenhum jogo encontrado para "${termo}".`;
  const corpo = linhas.map((l) => {
    const atual = l.atual === null ? "sem preço" : formatBRL(l.atual) + (l.desconto ? ` (-${l.desconto}%)` : "");
    const menor = l.menor === null ? "-" : formatBRL(l.menor);
    return `**${l.nome}** — Steam: ${atual} · menor já visto: ${menor}`;
  });
  return corpo.join("\n") + "\n-# Fonte: Steam Store";
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^([0-9a-f]{2})+$/i.test(hex)) throw new Error("hex inválido");
  return new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
}

/** Verifica a assinatura Ed25519 que o Discord envia em cada interação. */
export async function verifyDiscord(publicKeyHex: string, signatureHex: string, timestamp: string, body: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKeyHex), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, hexToBytes(signatureHex), new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

/** "R$ 1.299,90" / "20" / "20,5" -> centavos (inteiro). Lança Error se inválido. */
export function parseBRL(texto: string): number {
  let t = texto.replace(/R\$|\s/g, "");
  if (!t) throw new Error("valor vazio");
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new Error("valor inválido");
  const [reais, cts = ""] = t.split(".");
  return Number(reais) * 100 + Number(cts.padEnd(2, "0"));
}
