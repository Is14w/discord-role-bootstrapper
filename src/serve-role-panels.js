require("dotenv").config({ quiet: true });

const { Client, Events, GatewayIntentBits, SlashCommandBuilder } = require("discord.js");
const { panels } = require("./role-panels");
const {
  getRoleNamesForScope,
  panelCustomId,
  validatePanels
} = require("./role-panel-utils");

const token = process.env.BOT_TOKEN ?? process.env.bot_token;
const guildId = process.argv[2];
const mcWakeUrl = process.env.MC_WAKE_URL?.trim().replace(/\/+$/, "");
const mcWakeKey = process.env.MC_WAKE_KEY?.trim();

if (!token) {
  throw new Error("Missing BOT_TOKEN. Add it to .env before running this command.");
}

if (!/^\d{17,20}$/.test(guildId ?? "")) {
  throw new Error(
    "Usage: npm run serve-role-panels -- <server-id> (the server ID must be 17-20 digits)"
  );
}

validatePanels(panels);

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

function getPanelByCustomId(customId) {
  return panels.find((panel) => panelCustomId(panel.id) === customId);
}

async function handleRoleSelection(interaction) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "\u8fd9\u4e2a\u8eab\u4efd\u7ec4\u9762\u677f\u672a\u5728\u5f53\u524d\u670d\u52a1\u5668\u542f\u7528\u3002",
      ephemeral: true
    });
    return;
  }

  const panel = getPanelByCustomId(interaction.customId);
  if (!panel) {
    return;
  }

  const selectedOption = panel.options.find(
    (option) => option.id === interaction.values[0]
  );
  if (!selectedOption) {
    await interaction.reply({
      content: "\u8fd9\u4e2a\u8eab\u4efd\u7ec4\u9009\u9879\u5df2\u4e0d\u53ef\u7528\u3002",
      ephemeral: true
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  try {
    const guild = await client.guilds.fetch(guildId);
    await guild.roles.fetch();
    const member = await guild.members.fetch(interaction.user.id);
    const scopedRoleNames = getRoleNamesForScope(panels, panel.exclusiveScope);
    const rolesToRemove = member.roles.cache.filter(
      (role) =>
        scopedRoleNames.includes(role.name) && role.name !== selectedOption.roleName
    );

    if (rolesToRemove.size > 0) {
      await member.roles.remove(rolesToRemove, "Character role selection changed");
    }

    if (!selectedOption.roleName) {
      await interaction.editReply("\u5df2\u6e05\u9664\u4f60\u7684\u89d2\u8272\u989c\u8272\u8eab\u4efd\u7ec4\u3002");
      return;
    }

    const role = guild.roles.cache.find(
      (candidate) => candidate.name === selectedOption.roleName
    );
    if (!role) {
      throw new Error(`Configured role not found: ${selectedOption.roleName}`);
    }
    if (!role.editable) {
      throw new Error(
        `The bot cannot assign ${role.name}. Move the bot's highest role above it.`
      );
    }

    if (!member.roles.cache.has(role.id)) {
      await member.roles.add(role, "Character role selected from role panel");
    }

    await interaction.editReply(`\u5df2\u4e3a\u4f60\u8bbe\u7f6e\u89d2\u8272\u8eab\u4efd\u7ec4\uff1a${selectedOption.label}`);
  } catch (error) {
    console.error("Could not update a member's character role:", error);
    await interaction.editReply(
      "\u65e0\u6cd5\u66f4\u65b0\u8eab\u4efd\u7ec4\u3002\u8bf7\u8054\u7cfb\u7ba1\u7406\u5458\u68c0\u67e5 Bot \u7684\u6743\u9650\u548c\u8eab\u4efd\u7ec4\u6392\u5e8f\u3002"
    );
  }
}

async function handleMcCommand(interaction) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({ content: "这个 MC 指令未在当前服务器启用。", ephemeral: true });
    return;
  }

  if (!mcWakeUrl || !mcWakeKey) {
    await interaction.reply({ content: "未配置 MC_WAKE_URL 或 MC_WAKE_KEY。", ephemeral: true });
    return;
  }

  const sub = interaction.options.getSubcommand();
  if (sub !== "start" && sub !== "status" && sub !== "restart") {
    await interaction.reply({ content: "不支持这个 MC 子指令。", ephemeral: true });
    return;
  }

  await interaction.deferReply();

  let reply;
  try {
    const url = new URL(sub, mcWakeUrl.endsWith("/") ? mcWakeUrl : `${mcWakeUrl}/`);
    url.searchParams.set("key", mcWakeKey);
    const response = await fetch(url, { signal: AbortSignal.timeout(sub === "restart" ? 150000 : 15000) });

    if (!response.ok) {
      console.error(sub, response.status);
      reply = `MC 请求失败（HTTP ${response.status}）。`;
    } else {
      const body = (await response.text()).trim();
      reply = sub === "restart"
        ? body || "已触发安全重启。"
        : sub === "start" ? body || "已发送开机请求。" : body || "MC 唤醒服务未返回状态。";
      if (sub === "status") {
        let data;
        try {
          data = JSON.parse(body);
        } catch {
          // Keep the response as plain text.
        }
        if (data?.status !== undefined) {
          const lines = [
            `状态：${data.status}`,
            `地址：${data.domain || "is14w.duckdns.org"}`
          ];
          if (data.ip) {
            lines.push(`当前 IP：${data.ip}`);
          }
          reply = lines.join("\n");
        }
      }
    }
  } catch {
    console.error(`MC ${sub} request failed.`);
    reply = "请求 MC 唤醒服务失败，请稍后重试。";
  }
  await interaction.editReply(reply);
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(
    `Role-panel listener started as ${readyClient.user.tag} for server ${guildId}.`
  );

  if (!mcWakeUrl || !mcWakeKey) {
    console.warn("Skipping /mc registration because MC_WAKE_URL or MC_WAKE_KEY is missing.");
    return;
  }

  try {
    const command = new SlashCommandBuilder()
      .setName("mc")
      .setDescription("管理 Minecraft 服务器")
      .addSubcommand((sub) => sub.setName("start").setDescription("启动 Minecraft 服务器"))
      .addSubcommand((sub) => sub.setName("status").setDescription("查看 Minecraft 服务器状态"))
      .addSubcommand((sub) => sub.setName("restart").setDescription("安全存盘并重启 Minecraft 服务器"));
    const guild = await readyClient.guilds.fetch(guildId);
    const commands = await guild.commands.fetch();
    const existing = commands.find((candidate) => candidate.name === "mc" && candidate.type === 1);
    if (existing) {
      await existing.edit(command.toJSON());
    } else {
      await guild.commands.create(command.toJSON());
    }
  } catch {
    console.error("Could not register /mc for server", guildId);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isChatInputCommand() && interaction.commandName === "mc") {
    try {
      await handleMcCommand(interaction);
    } catch {
      console.error("Could not respond to /mc interaction.");
    }
    return;
  }

  if (!interaction.isStringSelectMenu()) {
    return;
  }

  if (!getPanelByCustomId(interaction.customId)) {
    return;
  }

  await handleRoleSelection(interaction);
});

client.login(token).catch((error) => {
  console.error("Discord login failed. Check the token and bot configuration.", error);
  process.exitCode = 1;
});
