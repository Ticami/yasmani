// Registra os comandos slash no servidor do Mateus. Uso: DISCORD_BOT_TOKEN, DISCORD_APP_ID, DISCORD_GUILD_ID no ambiente.
const { DISCORD_BOT_TOKEN, DISCORD_APP_ID, DISCORD_GUILD_ID } = process.env;
if (!DISCORD_BOT_TOKEN || !DISCORD_APP_ID || !DISCORD_GUILD_ID) throw new Error("defina as variáveis de ambiente");

const commands = [
  {
    name: "buscar",
    description: "Preço atual e menor preço histórico de um jogo",
    options: [{ type: 3, name: "nome", description: "Nome do jogo", required: true, max_length: 100 }],
  },
];

const r = await fetch(`https://discord.com/api/v10/applications/${DISCORD_APP_ID}/guilds/${DISCORD_GUILD_ID}/commands`, {
  method: "PUT",
  headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, "content-type": "application/json" },
  body: JSON.stringify(commands),
});
console.log(r.status, r.ok ? "comandos registrados" : await r.text());
