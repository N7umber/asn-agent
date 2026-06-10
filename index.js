require('dotenv').config();

const fs = require('fs');
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  PermissionFlagsBits
} = require('discord.js');
const OpenAI = require('openai');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const DATA_FILE = './tickets-data.json';

function loadData() {
  if (!fs.existsSync(DATA_FILE)) {
    return {
      tickets: {},
      blacklist: [],
      knowledge: []
    };
  }
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

const data = loadData();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

function isTicketChannel(channel) {
  return channel && channel.name && channel.name.startsWith('ticket-');
}

function getTicket(channelId) {
  if (!data.tickets[channelId]) {
    data.tickets[channelId] = {
      ia: true,
      escalated: false,
      messages: [],
      lastMessages: {}
    };
  }
  return data.tickets[channelId];
}

function isStaff(member) {
  return member.roles.cache.has(process.env.STAFF_ROLE_ID);
}

client.once('clientReady', async () => {
  console.log(`Bot connecté : ${client.user.tag}`);

  const guild = await client.guilds.fetch(process.env.GUILD_ID);

  await guild.commands.set([
    new SlashCommandBuilder()
      .setName('ia_on')
      .setDescription("Active l'IA dans ce ticket")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
      .setName('ia_off')
      .setDescription("Désactive l'IA dans ce ticket")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
      .setName('resume_ticket')
      .setDescription('Fait un résumé du ticket')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
      .setName('blacklist_add')
      .setDescription("Empêche un utilisateur d'utiliser l'IA")
      .addUserOption(option =>
        option.setName('user')
          .setDescription('Utilisateur à blacklist')
          .setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
      .setName('blacklist_remove')
      .setDescription("Retire un utilisateur de la blacklist IA")
      .addUserOption(option =>
        option.setName('user')
          .setDescription('Utilisateur à retirer')
          .setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
      .setName('learn')
      .setDescription('Ajoute une information à la mémoire Asuna Network')
      .addStringOption(option =>
        option.setName('info')
          .setDescription('Information à apprendre')
          .setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  ]);

  console.log('Commandes slash enregistrées.');
});

client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand()) return;

  if (!interaction.member || !isStaff(interaction.member)) {
    return interaction.reply({
      content: "Tu n'as pas la permission.",
      ephemeral: true
    });
  }

  const command = interaction.commandName;
  const ticket = getTicket(interaction.channel.id);

  if (command === 'ia_on') {
    ticket.ia = true;
    ticket.escalated = false;
    saveData(data);
    return interaction.reply('IA activée dans ce ticket ✅');
  }

  if (command === 'ia_off') {
    ticket.ia = false;
    saveData(data);
    return interaction.reply('IA désactivée dans ce ticket ❌');
  }

  if (command === 'resume_ticket') {
    await interaction.deferReply({ ephemeral: true });

    const conversation = ticket.messages
      .slice(-40)
      .map(m => `${m.author}: ${m.content}`)
      .join('\n');

    const summary = await openai.responses.create({
      model: 'gpt-4.1-mini',
      instructions: 'Résume ce ticket Discord pour le staff en français. Donne : problème, actions déjà faites, état actuel, prochaine action conseillée.',
      input: conversation || 'Aucun message enregistré.'
    });

    return interaction.editReply(summary.output_text);
  }

  if (command === 'blacklist_add') {
    const user = interaction.options.getUser('user');

    if (!data.blacklist.includes(user.id)) {
      data.blacklist.push(user.id);
      saveData(data);
    }

    return interaction.reply(`${user.username} est blacklist IA ✅`);
  }

  if (command === 'blacklist_remove') {
    const user = interaction.options.getUser('user');

    data.blacklist = data.blacklist.filter(id => id !== user.id);
    saveData(data);

    return interaction.reply(`${user.username} n'est plus blacklist IA ✅`);
  }

  if (command === 'learn') {
    const info = interaction.options.getString('info');

    data.knowledge.push(info);
    saveData(data);

    return interaction.reply('Information ajoutée à la mémoire Asuna Network ✅');
  }
});

client.on('messageCreate', async message => {
  if (message.author.bot) return;
  if (!isTicketChannel(message.channel)) return;

  const ticket = getTicket(message.channel.id);

  ticket.messages.push({
    author: message.author.username,
    userId: message.author.id,
    content: message.content,
    date: new Date().toISOString()
  });

  if (ticket.messages.length > 100) {
    ticket.messages = ticket.messages.slice(-100);
  }

  saveData(data);

  if (!ticket.ia) return;
  if (ticket.escalated) return;
  if (data.blacklist.includes(message.author.id)) return;

  const now = Date.now();
  const userSpam = ticket.lastMessages[message.author.id] || [];
  const recentMessages = userSpam.filter(time => now - time < 15000);

  recentMessages.push(now);
  ticket.lastMessages[message.author.id] = recentMessages;

  if (recentMessages.length >= 5) {
    ticket.ia = false;
    ticket.escalated = true;
    saveData(data);

    return message.channel.send(
      `<@&${process.env.STAFF_ROLE_ID}> Anti-spam déclenché. IA désactivée pour ce ticket.`
    );
  }

  const lastContext = ticket.messages
    .slice(-12)
    .map(m => `${m.author}: ${m.content}`)
    .join('\n');

  const knowledge = data.knowledge.length
    ? data.knowledge.map(k => `- ${k}`).join('\n')
    : 'Aucune information spéciale enregistrée.';

  try {
    await message.channel.sendTyping();

    const response = await openai.responses.create({
      model: 'gpt-4.1-mini',
      instructions: `
Tu es PN-Agent, l'agent support IA officiel du serveur Discord Asuna Network.

Style :
- Réponds en français.
- Sois humain, naturel, calme et professionnel.
- Réponds comme un vrai support Discord, pas comme un robot.
- Fais des réponses courtes mais utiles.
- Pose une question si tu as besoin d'une précision.
- Si le problème nécessite un admin, transfère au staff.

Règles importantes :
- Ne promets jamais de remboursement.
- Ne promets jamais de sanction.
- Ne promets jamais de whitelist.
- Ne dis jamais que tu as accès aux logs serveur si ce n'est pas fourni.
- Si la demande concerne un paiement, un ban, une plainte staff, un bug critique ou une décision admin, réponds que le staff va prendre le relais.

Mémoire Asuna Network :
${knowledge}
`,
      input: `
Contexte récent du ticket :
${lastContext}

Dernier message utilisateur :
${message.content}
`
    });

    const text = response.output_text;

    const needsStaff =
      text.toLowerCase().includes('staff va prendre le relais') ||
      message.content.toLowerCase().includes('remboursement') ||
      message.content.toLowerCase().includes('ban') ||
      message.content.toLowerCase().includes('plainte') ||
      message.content.toLowerCase().includes('admin');

    await message.reply(text);

    if (needsStaff) {
      ticket.ia = false;
      ticket.escalated = true;
      saveData(data);

      await message.channel.send(
        `<@&${process.env.STAFF_ROLE_ID}> Ticket transféré au staff. IA désactivée automatiquement.`
      );
    }

  } catch (error) {
    console.error(error);
    await message.reply("Erreur IA. Un membre du staff va prendre le relais.");
  }
});

client.login(process.env.DISCORD_TOKEN);