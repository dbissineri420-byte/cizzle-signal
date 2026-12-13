const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus,
        VoiceConnectionStatus, entersState, StreamType } = require('@discordjs/voice');
const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');
const youtubedl = require('youtube-dl-exec');
process.env.FFMPEG_PATH = require('ffmpeg-static');

const C = { gold: 0xF5C542, green: 0x3BA55D, red: 0xED4245, blue: 0x5865F2 };
const BAR = '━━━━━━━━━━━━━━━━━━';
const err = t => new EmbedBuilder().setColor(C.red).setTitle(`✖  ${t}`);
const ok = t => new EmbedBuilder().setColor(C.green).setTitle(`✔  ${t}`);
const Q = new Map();
const MAX = 50;

const MINE = new Set(['play', 'skip', 'stop', 'pause', 'resume', 'queue', 'nowplaying']);

const FLAGS = {
  noPlaylist: true,
  quiet: true,
  noWarnings: true,
  extractorArgs: 'youtube:player_client=android_vr,tv,web',
};

/* ---------- spotify ---------- */
let spToken = null, spExp = 0;
async function spAuth() {
  if (spToken && Date.now() < spExp - 60000) return spToken;
  const id = process.env.SPOTIFY_CLIENT_ID, sec = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !sec) throw new Error('Spotify keys missing on the host.');
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${id.trim()}:${sec.trim()}`).toString('base64'),
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`Spotify auth ${res.status}`);
  const j = await res.json();
  spToken = j.access_token;
  spExp = Date.now() + j.expires_in * 1000;
  return spToken;
}

const spId = u => (u.match(/(track|playlist|album)\/([A-Za-z0-9]+)/) || [])[2];
const spKind = u => (u.match(/(track|playlist|album)\//) || [])[1];

async function spGet(path) {
  const t = await spAuth();
  const r = await fetch(`https://api.spotify.com/v1${path}`, { headers: { Authorization: `Bearer ${t}` } });
  if (!r.ok) throw new Error(`Spotify API ${r.status} on ${path.split('?')[0]}`);
  return r.json();
}

/* ---------- youtube ---------- */
function ytFrom(obj) {
  if (!obj) return null;
  if (obj.entries) obj = obj.entries[0];
  if (!obj || !obj.id) return null;
  return { title: obj.title, url: `https://www.youtube.com/watch?v=${obj.id}`, dur: obj.duration };
}

async function ytInfo(url) {
  const r = await youtubedl(url, { ...FLAGS, dumpSingleJson: true });
  return ytFrom(r);
}

async function ytSearch(q) {
  const r = await youtubedl(`ytsearch1:${q}`, { ...FLAGS, dumpSingleJson: true });
  return ytFrom(r);
}

/* ---------- resolve ---------- */
async function resolve(q) {
  const out = [];
  let kind = null, id = null;
  if (/open\.spotify\.com/.test(q)) { kind = spKind(q); id = spId(q); }

  if (kind === 'track') {
    const t = await spGet(`/tracks/${id}`);
    out.push({ title: `${t.name} — ${t.artists.map(a => a.name).join(', ')}`, search: `${t.name} ${t.artists.map(a => a.name).join(' ')}` });
    return out;
  }
  if (kind === 'playlist' || kind === 'album') {
    const d = kind === 'playlist' ? await spGet(`/playlists/${id}`) : await spGet(`/albums/${id}`);
    const items = ((d.tracks && d.tracks.items) || []).slice(0, MAX);
    for (const i of items) {
      const t = i.track || i;
      if (!t || !t.name) continue;
      out.push({ title: `${t.name} — ${(t.artists || []).map(a => a.name).join(', ')}`, search: `${t.name} ${(t.artists || []).map(a => a.name).join(' ')}` });
    }
    return out;
  }

  if (/youtu\.be|youtube\.com/.test(q)) {
    if (/[?&]list=/.test(q) && !/[?&]v=/.test(q)) {
      const r = await youtubedl(q, { ...FLAGS, noPlaylist: false, dumpSingleJson: true, flatPlaylist: true });
      for (const e of (r.entries || []).slice(0, MAX)) out.push({ title: e.title, url: `https://www.youtube.com/watch?v=${e.id}` });
      return out;
    }
    const v = await ytInfo(q);
    if (v) out.push(v);
    return out;
  }

  const s = await ytSearch(q);
  if (s) out.push(s);
  return out;
}

/* ---------- voice ---------- */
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
  q = { conn, player, tracks: [], current: null, busy: false, stopped: false, proc: null };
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
      const s = await ytSearch(t.search);
      if (!s) { q.busy = false; return next(gid); }
      url = s.url;
    }
    const proc = youtubedl.exec(url, { ...FLAGS, format: 'bestaudio/best', output: '-' },
      { stdio: ['ignore', 'pipe', 'ignore'] });
    q.proc = proc;
    q.current = t.title;
    q.player.play(createAudioResource(proc.stdout, { inputType: StreamType.Arbitrary, inlineVolume: true }));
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
      let tracks;
      try { tracks = await resolve(it.options.getString('query')); }
      catch (e) { return it.editReply({ embeds: [err(e.message.slice(0, 150))] }); }
      if (!tracks.length) return it.editReply({ embeds: [err('Nothing found.')] });
      const queue = await connect(it);
      if (!queue) return it.editReply({ embeds: [err('Could not join voice.')] });
      const room = MAX - queue.tracks.length;
      queue.tracks.push(...tracks.slice(0, Math.max(room, 0)));
      if (!queue.current) next(gid);
      return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
        .setTitle(tracks.length > 1 ? '▸  QUEUED PLAYLIST' : '▸  QUEUED')
        .setDescription(`${BAR}\n${tracks.length > 1 ? `**${tracks.length} tracks**` : `**${tracks[0].title}**`}\n${BAR}`)] });
    }

    case 'skip': {
      await it.deferReply();
      if (!q?.current) return it.editReply({ embeds: [err('Nothing playing.')] });
      q.stopped = true;
      try { q.proc?.kill(); } catch {}
      q.player.stop();
      return it.editReply({ embeds: [ok('Skipped.')] });
    }

    case 'stop': {
      await it.deferReply();
      if (!q) return it.editReply({ embeds: [err('Not connected.')] });
      q.tracks = []; q.current = null; q.stopped = true;
      try { q.proc?.kill(); } catch {}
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

module.exports = { cmds, run, Q };
