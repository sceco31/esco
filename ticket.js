// keepalive ve dotenv
require('./keepalive.js');
require('dotenv').config();
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder,
} = require('discord.js');
const fs = require('fs').promises;
const moment = require('moment-timezone');
moment.locale('tr');

const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;
const TOKEN = process.env.BOT_TOKEN;
const SUPPORT_ROLE_ID = process.env.SUPPORT_ROLE_ID;
const PANEL_CHANNEL_ID = process.env.PANEL_CHANNEL_ID;
const BUY_CATEGORY_ID = process.env.BUY_CATEGORY_ID;
const SUPPORT_CATEGORY_ID = process.env.SUPPORT_CATEGORY_ID;
const TRANSCRIPT_LOG_CHANNEL_ID = process.env.TRANSCRIPT_LOG_CHANNEL_ID;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
  ],
});

const commands = [
  new SlashCommandBuilder()
    .setName('sendpanel')
    .setDescription('Destek paneli gönderir.'),
  new SlashCommandBuilder()
    .setName('add')
    .setDescription('Bir kullanıcıyı ticketa ekler.')
    .addUserOption(option =>
      option.setName('user').setDescription('Eklemek istediğiniz kullanıcı.').setRequired(true)
    ),
];

const rest = new REST({ version: '10' }).setToken(TOKEN);
(async () => {
  try {
    console.log('Komutlar kaydediliyor...');
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), {
      body: commands.map(cmd => cmd.toJSON()),
    });
    console.log('Komutlar başarıyla yüklendi!');
  } catch (error) {
    console.error(error);
  }
})();

let ticketCounters = {};
let usersWithOpenTickets = new Map();
let ticketTimeouts = new Map();

async function loadCounters() {
  try {
    const data = await fs.readFile('ticketCounters.json', 'utf8');
    ticketCounters = JSON.parse(data);
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.log('Sayaç dosyası yok, yenisi oluşturuluyor...');
      await fs.writeFile('ticketCounters.json', '{}');
    } else {
      console.error('Sayaç okunurken hata:', error);
    }
  }
}

async function saveCounters() {
  try {
    await fs.writeFile('ticketCounters.json', JSON.stringify(ticketCounters, null, 2));
  } catch (error) {
    console.error('Sayaç kaydedilirken hata:', error);
  }
}

client.once('ready', async () => {
  await loadCounters();
  console.log(`Bot giriş yaptı: ${client.user.tag}`);

  try {
    const channel = await client.channels.fetch(PANEL_CHANNEL_ID);
    const embed = new EmbedBuilder()
      .setColor('#00AEEF')
      .setTitle('📥 **FLEXWARE Tickets** 🎟️')
      .setDescription(
        `Hello! You can choose the ticket type that suits your needs from the menu below.\n\n\n` +
        `🔹 Purchase: If you want to buy something, select Purchase Ticket.\n\n` +
        `🔹 Support: Select Support Ticket to get support, ask questions or submit an application.\n\n` +
        `🔹 HWID Reset: Select HWID Reset Ticket if you need to reset your hardware ID.\n\n` +
        `🔹 Reseller / Rebrands: Select Reseller Ticket to apply as a reseller or discuss rebranding options.`
      )
      .setFooter({
        text: 'FLEXWARE 7/24 Support Team',
        iconURL: 'https://cdn.discordapp.com/attachments/1373088819989188620/1374238174963830814/faxc231221_1.gif',
      })
      .setThumbnail('https://cdn.discordapp.com/attachments/1373088819989188620/1374238174963830814/faxc231221_1.gif')
      .setImage('https://cdn.discordapp.com/attachments/1373009493973270569/1374208087212425276/standard.gif');

    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId('select_ticket_type')
      .setPlaceholder('Select a Category!')
      .addOptions([
        { label: 'BUY', value: 'buy', description: 'For purchase requests.' },
        { label: 'Support', value: 'sup', description: 'For support requests.' },
        { label: 'HWID Reset', value: 'hwid', description: 'To reset your hardware ID.' },
        { label: 'Reseller / Rebrands', value: 'reseller', description: 'For reseller applications or rebranding.' },
      ]);

    const row = new ActionRowBuilder().addComponents(selectMenu);
    await channel.send({ embeds: [embed], components: [row] });
    console.log('Panel gönderildi!');
  } catch (err) {
    console.error('Panel gönderilemedi:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (interaction.isChatInputCommand()) return;

  if (interaction.isStringSelectMenu() && interaction.customId === 'select_ticket_type') {
    if (usersWithOpenTickets.has(interaction.user.id)) {
      return interaction.reply({
        content: `Zaten açık bir ticket'ınız var: **${usersWithOpenTickets.get(interaction.user.id)}**. Lütfen önce onu kapatın.`,
        ephemeral: true,
      });
    }

    const ticketType = interaction.values[0];
    await createTicket(interaction, ticketType);
  }

  if (interaction.isButton() && interaction.customId === 'close_ticket') {
    const channel = interaction.channel;
    const member = interaction.member;

    if (!member.roles.cache.has(SUPPORT_ROLE_ID)) {
      return interaction.reply({
        content: 'Bu işlemi sadece yetkililer yapabilir!',
        ephemeral: true,
      });
    }

    const ticketOwner = channel.permissionOverwrites.cache.find(
      (o) => o.allow.has(PermissionFlagsBits.ViewChannel) && o.id !== SUPPORT_ROLE_ID && o.id !== interaction.guild.id
    );

    if (ticketOwner) usersWithOpenTickets.delete(ticketOwner.id);
    clearTimeout(ticketTimeouts.get(channel.id));
    ticketTimeouts.delete(channel.id);

    await interaction.reply({ content: 'Ticket kapatılıyor, transcript hazırlanıyor...', ephemeral: true });

    const messages = await channel.messages.fetch({ limit: 100 });
    const sorted = messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);

    const htmlContent = `
    <html><head><meta charset="utf-8"><style>
      body { font-family: sans-serif; background: #111; color: #eee; padding: 20px; }
      .msg { border-bottom: 1px solid #444; padding: 10px 0; }
      .msg img { width: 32px; height: 32px; border-radius: 50%; vertical-align: middle; margin-right: 8px; }
      .timestamp { color: #888; font-size: 0.9em; }
    </style></head><body>
    <h2>Transcript for #${channel.name}</h2>
    ${sorted.map(msg => `
      <div class="msg">
        <img src="${msg.author.displayAvatarURL()}">
        <strong>${msg.author.tag}</strong> <span class="timestamp">[${moment(msg.createdAt).tz('Europe/Istanbul').format('DD.MM.YYYY HH:mm')}]</span><br>
        <span>${msg.content || '[Embed / Attachment / Interaction]'}</span>
      </div>
    `).join('')}
    </body></html>
    `;

    const filePath = `./${channel.name}.html`;
    await fs.writeFile(filePath, htmlContent);
    const attachment = new AttachmentBuilder(filePath);

    const logChannel = await interaction.guild.channels.fetch(TRANSCRIPT_LOG_CHANNEL_ID);
    await logChannel.send({ content: `Transcript for ${channel.name}`, files: [attachment] });

    try {
      const user = await interaction.guild.members.fetch(ticketOwner.id);
      const dmEmbed = new EmbedBuilder()
        .setTitle('📁 Ticket Closed')
        .setColor('#00AEEF')
        .addFields(
          { name: ':id: Ticket ID', value: channel.name, inline: true },
          { name: ':love_letter: Opened By', value: `<@${ticketOwner.id}>`, inline: true },
          { name: ':x: Closed By', value: `<@${interaction.user.id}>`, inline: true },
          { name: ':clock2: Open Time', value: moment(channel.createdAt).tz('Europe/Istanbul').format('LLL'), inline: true }
        )
        .setTimestamp();

      await user.send({ embeds: [dmEmbed], files: [attachment] });
    } catch (err) {
      console.warn(`DM gönderilemedi: ${err.message}`);
    }

    await fs.unlink(filePath);
    setTimeout(() => channel.delete(), 3000);
  }
});

async function createTicket(interaction, ticketType) {
  try {
    await interaction.deferReply({ ephemeral: true });

    ticketCounters[ticketType] = (ticketCounters[ticketType] || 0) + 1;
    await saveCounters();

    const channelName = `${ticketType}-${ticketCounters[ticketType]}`;
    const categoryId = ticketType === 'buy' ? BUY_CATEGORY_ID : SUPPORT_CATEGORY_ID;

    const channel = await interaction.guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: categoryId,
      permissionOverwrites: [
        {
          id: interaction.user.id,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
        },
        {
          id: SUPPORT_ROLE_ID,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
        },
        {
          id: interaction.guild.id,
          deny: [PermissionFlagsBits.ViewChannel],
        },
      ],
    });

    usersWithOpenTickets.set(interaction.user.id, channelName);

    const closeButton = new ButtonBuilder()
      .setCustomId('close_ticket')
      .setLabel('Close')
      .setStyle(ButtonStyle.Danger);

    const row = new ActionRowBuilder().addComponents(closeButton);
    const embed = new EmbedBuilder()
      .setTitle('Ticket created')
      .setDescription(`Hello ${interaction.user}, the support team will assist you shortly.`)
      .setColor('#00AEEF');

    await channel.send({
      content: `<@${interaction.user.id}>`,
      embeds: [embed],
      components: [row],
    });

    await interaction.editReply({ content: `Ticket oluşturuldu: ${channel}`, ephemeral: true });
  } catch (error) {
    console.error('Ticket oluşturulurken hata:', error);
    await interaction.editReply({ content: '❌ Ticket oluşturulurken hata oluştu.', ephemeral: true });
  }
}

client.login(TOKEN);
