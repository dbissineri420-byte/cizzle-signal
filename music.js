const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus,
        VoiceConnectionStatus, entersState, StreamType } = require('@discordjs/voice');
const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');
const playdl = require('play-dl');
process.env.FFMPEG_PATH = require('ffmpeg-static');

const C = { gold: 0xF5C542, green: 0x3BA55D, red: 0xED4245, blue: 0x5865F2 };
const BAR = '━━━━━━━━━━━━━━━━━━';
const err = t => new EmbedBuilder().setColor(C.red).setTitle(`✖  ${t}`);
const ok = t => new EmbedBuilder().setColor(C.green).setTitle(`✔  ${t}`);
const Q = new Map();
const MAX = 50;
let spReady = false;

const MINE = new Set(['play', 'skip', 'stop', 'pause', 'resume', 'queue', 'nowplaying']);

async function initSpotify() {
  const id = process.env.SPOTIFY_CLIENT_ID;
  const sec = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !sec) { console.log('No Spotify keys — YouTube only.'); return; }
  try {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: 'Basic ' + Buffer.from(`${id.trim()}:${sec.trim()}`).toString('base64'),
      },
      body: 'grant_type=client_credentials',
    });
    if (!res.ok) throw new Error(`token endpoint said ${res.status}`);
    const j = await res.json();
    await playdl.setToken({
      spotify: {
        client_id: id.trim(),
        client_secret: sec.trim(),
        refresh_token: '',
        access_token: j.access_token,
        expires_in: j.expires_in,
        token_type: 'Bearer',
      },
    });
    spReady = true;
    console.log('Spotify ready');
  } catch (e) { console.error('Spotify init failed:', e.message); }
}

async function resolve(q) {
  const out = [];
  let isSp = false;
  try { isSp = playdl.sp_validate(q); } catch { isSp = false; }

  if (isSp) {
    if (!spReady) throw new Error('Spotify is not connected — check the host logs.');
    const sp = await playdl.spotify(q);
    const line = o => `${o.name} ${(o.artists || []).map(a => a.name).join(' ')}`;
    if (sp.type === 'track') out.push({ title: `${sp.name} — ${(sp.artists || []).map(a => a.name).join(', ')}`, search: line(sp) });
    else for (const t of sp.tracks.slice(0, MAX)) out.push({ title: `${t.name} — ${(t.artists || []).map(a => a.name).join(', ')}`, search: line(t) });
    return out;
  }

  const kind = playdl.yt_validate(q);
  if (kind === 'video') {
    const d = (await playdl.video_info(q)).video_details;
    return [{ title: d.title, url: d.url, dur: d.durationInSec }];
  }
  if (kind === 'playlist') {
    const pl = await playdl.playlist_info(q, { incomplete: true });
    const vids = await pl.all_videos();
    for (const v of vids.slice(0, MAX)) out.push({ title: v.title, url: v.url, dur: v.durationInSec });
    return out;
  }
  const res = await playdl.search(q, { limit: 1, source: { youtube: 'video' } });
  if (!res.length) return out;
  return [{ title: res[0].title, url: res[0].url, dur: res[0].durationInSec }];
}

async function connect(it) {
  const ch = it.member?.voice?.channel;
  if (!ch) return null;
  let q = Q.get(it.guildId);
  if (q?.conn && q.conn.joinConfig.channelId === ch.id) return q;
  if (q?.conn) { try { q.conn.destroy(); } catch {} }
  const conn = joinVoiceChannel({ channelId: ch.id, guildId: it.guildId,
    adapterCreator: it.guild.voiceAdapterCreator, selfDeaf: true });
  conn.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(conn, VoiceConnectionStatus.Signalling, 5000),
        entersState(conn, VoiceConnectionStatus.Connecting, 5000)]);
    } catch { try { conn.reconnect(); } catch { conn.destroy(); Q.delete(it.guildId); } }
  });
  const player = createAudioPlayer();
  conn.subscribe(player);
  q = { conn, player, tracks: [], current: null, busy: false, stopped: false };
  Q.set(it.guildId, q);
  player.on(AudioPlayerStatus.Idle, () => { if (!q.busy) next(it.guildId); });
  player.on('error', () => { if (!q.busy) next(it.guildId); });
  return q;
}

async function next(gid) {
  const q = Q.get(gid);
  if (!q) return;
  q.busy = true;
  if (q.stopped) { q.stopped = false; q.busy = false; return; }
  const t = q.tracks.shift();
  if (!t) { q.current = null; q.busy = false; return; }
  try {
    let url = t.url;
    if (!url) {
      const s = await playdl.search(t.search, { limit: 1, source: { youtube: 'video' } });
      if (!s.length) { q.busy = false; return next(gid); }
      url = s[0].url;
    }
    const stream = await playdl.stream(url, { quality: 2 });
    q.current = t.title;
    q.player.play(createAudioResource(stream.stream, { inputType: StreamType.Arbitrary, inlineVolume: true }));
  } catch { q.busy = false; return next(gid); }
  q.busy = false;
}

const cmds = [
  new SlashCommandBuilder().setName('play').setDescription('Play a link or search')
    .addStringOption(o => o.setName('query').setDescription('URL or search').setRequired(true)),
  new SlashCommandBuilder().setName('skip').setDescription('Skip the current track'),
  new SlashCommandBuilder().setName('stop').setDescription('Stop and clear the queue'),
  new SlashCommandBuilder().setName('pause').setDescription('Pause'),
  new SlashCommandBuilder().setName('resume').setDescription('Resume'),
  new SlashCommandBuilder().setName('queue').setDescription('Show the queue'),
  new SlashCommandBuilder().setName('nowplaying').setDescription('Current track'),
];

async function run(it) {
  if (!MINE.has(it.commandName)) return false;
  const gid = it.guildId;
  const q = Q.get(gid);
  switch (it.commandName) {

    case 'play': {
      await it.deferReply();
      if (!it.member?.voice?.channel) return it.editReply({ embeds: [err('Join a voice channel first.')] });
      const query = it.options.getString('query');
      let tracks;
      try { tracks = await resolve(query); }
      catch (e) { return it.editReply({ embeds: [err(e.message.slice(0, 150))] }); }
      if (!tracks.length) return it.editReply({ embeds: [err('Nothing found.')] });
      const queue = await connect(it);
      if (!queue) return it.editReply({ embeds: [err('Could not join voice.')] });
      const room = MAX - queue.tracks.length;
      queue.tracks.push(...tracks.slice(0, Math.max(room, 0)));
      if (!queue.current) next(gid);
      const head = tracks[0].title;
      return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
        .setTitle(tracks.length > 1 ? '▸  QUEUED PLAYLIST' : '▸  QUEUED')
        .setDescription(`${BAR}\n${tracks.length > 1 ? `**${tracks.length} tracks**\nStarting with **${head}**` : `**${head}**`}\n${BAR}`)] });
    }

    case 'skip': {
      await it.deferReply();
      if (!q?.current) return it.editReply({ embeds: [err('Nothing playing.')] });
      q.stopped = true;
      q.player.stop();
      return it.editReply({ embeds: [ok('Skipped.')] });
    }

    case 'stop': {
      await it.deferReply();
      if (!q) return it.editReply({ embeds: [err('Not connected.')] });
      q.tracks = []; q.current = null; q.stopped = true;
      q.player.stop();
      return it.editReply({ embeds: [ok('Stopped.')] });
    }

    case 'pause': {
      await it.deferReply();
      if (!q?.current) return it.editReply({ embeds: [err('Nothing playing.')] });
      q.player.pause();
      return it.editReply({ embeds: [ok('Paused.')] });
    }

    case 'resume': {
      await it.deferReply();
      if (!q) return it.editReply({ embeds: [err('Nothing playing.')] });
      q.player.unpause();
      return it.editReply({ embeds: [ok('Resumed.')] });
    }

    case 'nowplaying': {
      await it.deferReply();
      if (!q?.current) return it.editReply({ embeds: [err('Nothing playing.')] });
      return it.editReply({ embeds: [new EmbedBuilder().setColor(C.blue).setTitle('▸  NOW PLAYING')
        .setDescription(`${BAR}\n**${q.current}**\n${BAR}`)] });
    }

    case 'queue': {
      await it.deferReply();
      if (!q?.tracks.length) return it.editReply({ embeds: [err('Queue empty.')] });
      const list = q.tracks.slice(0, 10).map((t, i) => `\`${i + 1}\` ${t.title.slice(0, 70)}`).join('\n');
      return it.editReply({ embeds: [new EmbedBuilder().setColor(C.blue).setTitle('▸  QUEUE')
        .setDescription(`${BAR}\n${list}\n${BAR}`)
        .setFooter({ text: `${q.tracks.length} queued` })] });
    }
  }
  return true;
}

initSpotify();

module.exports = { cmds, run, Q };
