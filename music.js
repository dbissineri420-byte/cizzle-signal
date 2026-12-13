const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');
const { LavalinkManager } = require('lavalink-client');

const C = { gold: 0xF5C542, green: 0x3BA55D, red: 0xED4245, blue: 0x5865F2 };
const BAR = '━━━━━━━━━━━━━━━━━━';
const err = t => new EmbedBuilder().setColor(C.red).setTitle(`✖  ${t}`);
const ok = t => new EmbedBuilder().setColor(C.green).setTitle(`✔  ${t}`);

const MINE = new Set(['play', 'skip', 'stop', 'pause', 'resume', 'queue', 'nowplaying']);

const HOST = (process.env.LAVALINK_HOST || 'lavalink-v4.triniumhost.com').trim();
const PORT = Number((process.env.LAVALINK_PORT || '443').trim());
const PASS = (process.env.LAVALINK_PASSWORD || 'free').trim();
const SECURE = String(process.env.LAVALINK_SECURE ?? 'true').trim() === 'true';

let manager = null;

process.on('uncaughtException', e => console.error('UNCAUGHT:', e && e.message));
process.on('unhandledRejection', e => console.error('UNHANDLED:', e && e.message));

async function probe() {
  const url = `${SECURE ? 'https' : 'http'}://${HOST}:${PORT}/v4/info`;
  try {
    const r = await fetch(url, { headers: { Authorization: PASS } });
    const body = await r.text();
    console.log('node probe:', url, '->', r.status, body.slice(0, 200));
  } catch (e) {
    console.log('node probe FAILED:', url, e && e.message);
  }
}

function attach(client) {
  if (manager) return;
  manager = new LavalinkManager({
    nodes: [{
      id: 'main',
      host: HOST,
      port: PORT,
      password: PASS,
      authorization: PASS,
      secure: SECURE,
      retryAmount: 5,
      retryDelay: 30000,
    }],
    sendToShard: (guildId, payload) =>
      client.guilds.cache.get(guildId)?.shard?.send(payload),
    client: { id: client.user.id, username: client.user.username },
    autoSkip: true,
    playerOptions: {
      defaultSearchPlatform: 'spotify',
      onEmptyQueue: { destroyAfterMs: 120000 },
    },
  });

  client.on('raw', d => manager.sendRawData(d));

  manager.nodeManager.on('connect', n => console.log('NODE CONNECTED:', n.id));
  manager.nodeManager.on('error', (n, e) => console.error('node error:', e && e.message));
  manager.nodeManager.on('disconnect', (n, r) => console.error('node disconnect:', r && (r.message || r)));
  manager.on('error', e => console.error('manager error:', e && e.message));

  probe();
  manager.init({ ...client.user });
  console.log('Lavalink init:', HOST, PORT, 'secure=' + SECURE, 'passLen=' + PASS.length);
}

async function playerFor(it) {
  const ch = it.member?.voice?.channel;
  if (!ch) return { error: 'Join a voice channel first.' };
  let p = manager.getPlayer(it.guildId);
  if (p && p.voiceChannelId !== ch.id) { await p.move(ch.id); return { p }; }
  if (!p) {
    p = manager.createPlayer({
      guildId: it.guildId,
      voiceChannelId: ch.id,
      textChannelId: it.channelId,
      selfDeaf: true,
      volume: 80,
    });
    await p.connect();
  }
  return { p };
}

const cmds = [
  new SlashCommandBuilder().setName('play').setDescription('Play a Spotify, YouTube or Apple Music link, or search')
    .addStringOption(o => o.setName('query').setDescription('Link or search').setRequired(true)),
  new SlashCommandBuilder().setName('skip').setDescription('Skip the current track'),
  new SlashCommandBuilder().setName('stop').setDescription('Stop and clear the queue'),
  new SlashCommandBuilder().setName('pause').setDescription('Pause'),
  new SlashCommandBuilder().setName('resume').setDescription('Resume'),
  new SlashCommandBuilder().setName('queue').setDescription('Show the queue'),
  new SlashCommandBuilder().setName('nowplaying').setDescription('Current track'),
];

async function run(it) {
  if (!MINE.has(it.commandName)) return false;
  if (!manager) { await it.reply({ embeds: [err('Audio engine not ready yet.')], ephemeral: true }); return true; }
  const p = manager.getPlayer(it.guildId);

  switch (it.commandName) {

    case 'play': {
      await it.deferReply();
      const { p: player, error } = await playerFor(it);
      if (error) return it.editReply({ embeds: [err(error)] });

      let res;
      try {
        res = await player.search({ query: it.options.getString('query') }, it.user);
      } catch (e) {
        return it.editReply({ embeds: [err((e && e.message || 'search failed').slice(0, 160))] });
      }
      if (!res || !res.tracks || !res.tracks.length) return it.editReply({ embeds: [err('Nothing found.')] });

      player.queue.add(res.tracks);
      if (!player.playing && !player.paused) player.play();

      const many = res.tracks.length > 1;
      return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
        .setTitle(many ? '▸  QUEUED PLAYLIST' : '▸  QUEUED')
        .setDescription(`${BAR}\n${many ? `**${res.tracks.length} tracks**` : `**${res.tracks[0].info.title}**`}\n${BAR}`)] });
    }

    case 'skip': {
      await it.deferReply();
      if (!p || !p.queue.current) return it.editReply({ embeds: [err('Nothing playing.')] });
      await p.skip();
      return it.editReply({ embeds: [ok('Skipped.')] });
    }

    case 'stop': {
      await it.deferReply();
      if (!p) return it.editReply({ embeds: [err('Not connected.')] });
      await p.destroy();
      return it.editReply({ embeds: [ok('Stopped.')] });
    }

    case 'pause': {
      await it.deferReply();
      if (!p || !p.queue.current) return it.editReply({ embeds: [err('Nothing playing.')] });
      await p.pause(true);
      return it.editReply({ embeds: [ok('Paused.')] });
    }

    case 'resume': {
      await it.deferReply();
      if (!p) return it.editReply({ embeds: [err('Nothing playing.')] });
      await p.resume();
      return it.editReply({ embeds: [ok('Resumed.')] });
    }

    case 'nowplaying': {
      await it.deferReply();
      const cur = p && p.queue.current;
      if (!cur) return it.editReply({ embeds: [err('Nothing playing.')] });
      return it.editReply({ embeds: [new EmbedBuilder().setColor(C.blue).setTitle('▸  NOW PLAYING')
        .setDescription(`${BAR}\n**${cur.info.title}**\n*${cur.info.author}*\n${BAR}`)] });
    }

    case 'queue': {
      await it.deferReply();
      const list = p ? p.queue.tracks : [];
      if (!list.length) return it.editReply({ embeds: [err('Queue empty.')] });
      const body = list.slice(0, 10).map((t, i) => `\`${i + 1}\` ${t.info.title.slice(0, 70)}`).join('\n');
      return it.editReply({ embeds: [new EmbedBuilder().setColor(C.blue).setTitle('▸  QUEUE')
        .setDescription(`${BAR}\n${body}\n${BAR}`)
        .setFooter({ text: `${list.length} queued` })] });
    }
  }
  return true;
}

module.exports = { cmds, run, attach, get manager() { return manager; } };
