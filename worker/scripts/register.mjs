// Registra os comandos slash. Variáveis: DISCORD_BOT_TOKEN, DISCORD_APP_ID e, opcionalmente, DISCORD_GUILD_ID.
// Com DISCORD_GUILD_ID: só nesse servidor (aparece na hora). Sem ele: global, para todo servidor onde o bot entrar
// (pode levar alguns minutos para aparecer).
const { DISCORD_BOT_TOKEN, DISCORD_APP_ID, DISCORD_GUILD_ID } = process.env;
if (!DISCORD_BOT_TOKEN || !DISCORD_APP_ID) throw new Error("defina DISCORD_BOT_TOKEN e DISCORD_APP_ID");

const commands = [
  {
    name: "buscar",
    description: "Preço atual e menor preço histórico de um jogo",
    options: [{ type: 3, name: "nome", description: "Nome do jogo", required: true, max_length: 100, autocomplete: true }],
  },
  {
    name: "acompanhar",
    description: "Avisa quando o jogo chegar ao preço desejado",
    options: [
      { type: 3, name: "jogo", description: "Nome do jogo", required: true, max_length: 100, autocomplete: true },
      { type: 3, name: "preco", description: "Preço-alvo em R$ (veja o preço atual nas sugestões)", required: false, max_length: 12, autocomplete: true },
    ],
  },
  { name: "lista", description: "Mostra os jogos que você acompanha" },
  {
    name: "configurar",
    description: "(Admin) cria os canais de promoções e de desejos",
    default_member_permissions: "8", // só administradores veem o comando
    dm_permission: false,
  },
  {
    name: "lojas",
    description: "Escolhe de quais lojas receber alertas (sem opções, mostra a atual)",
    options: [
      { type: 5, name: "steam", description: "Steam", required: false },
      { type: 5, name: "epic", description: "Epic Games", required: false },
      { type: 5, name: "nuuvem", description: "Nuuvem", required: false },
    ],
  },
  {
    name: "remover",
    description: "Para de acompanhar jogos (sem nome, abre uma lista para marcar vários)",
    options: [{ type: 3, name: "jogo", description: "Nome do jogo (deixe vazio para escolher vários)", required: false, max_length: 100, autocomplete: true }],
  },
];

const base = `https://discord.com/api/v10/applications/${DISCORD_APP_ID}`;
const url = DISCORD_GUILD_ID ? `${base}/guilds/${DISCORD_GUILD_ID}/commands` : `${base}/commands`;
const r = await fetch(url, {
  method: "PUT",
  headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, "content-type": "application/json" },
  body: JSON.stringify(commands),
});
console.log(r.status, r.ok ? "comandos registrados" : await r.text());
