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

const FLAGS = { quiet: true, noWarnings: true, noPlaylist: true };

let spToken = null, spExp = 0;

async function token() {
  if (spToken && Date.now() < spExp - 60000) return spToken;
  const id = process.env.SPOTIFY_CLIENT_ID.trim(), sec = process.env.SPOTIFY_CLIENT_SECRET.trim();
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${id}:${sec}`).toString('base64'),
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`Spotify auth ${res.status}`);
  const j = await res.json();
  spToken = j.access_token;
  spExp = Date.now() + j.expires_in * 1000;
  return spToken;
}

async function api(path) {
  const t = await token();
  const r = await fetch(`https://api.spotify.com/v1${path}`, { headers: { Authorization: `Bearer ${t}` } });
  if (!r.ok) throw new Error(`Spotify ${r.status} on ${path.split('?')[0]}`);
  return r.json();
}

/* ---------- soundcloud ---------- */
async function scFindList(query) {
  const r = await youtubedl(`scsearch5:${query}`, { ...FLAGS, dumpSingleJson: true, flatPlaylist: true });
  const arr = r && r.entries ? r.entries : [r];
  return arr.filter(Boolean)
    .map(o => ({ title: o.title || query, url: o.webpage_url || o.url }))
    .filter(x => x.url);
}

/* ---------- resolve ---------- */
async function resolve(q) {
  const out = [];

  if (/open\.spotify\.com\/track\//.test(q)) {
    const id = (q.match(/track\/([A-Za-z0-9]+)/) || [])[1];
    const t = await api(`/tracks/${id}`);
    out.push({ title: `${t.name} — ${t.artists.map(a => a.name).join(', ')}`, search: `${t.name} ${t.artists.map(a => a.name).join(' ')}` });
    return out;
  }

  if (/open\.spotify\.com\/(playlist|album)\//.test(q)) {
    const kind = q.includes('/playlist/') ? 'playlist' : 'album';
    const pid = (q.match(/(playlist|album)\/([A-Za-z0-9]+)/) || [])[2];
    const d = kind === 'playlist' ? await api(`/playlists/${pid}`) : await api(`/albums/${pid}`);
    const items = ((d.tracks && d.tracks.items) || []).slice(0, MAX);
    for (const i of items) {
      const t = i.track || i;
      if (!t || !t.name) continue;
      out.push({ title: `${t.name} — ${(t.artists || []).map(a => a.name).join(', ')}`, search: `${t.name} ${(t.artists || []).map(a => a.name).join(' ')}` });
    }
    return out;
  }

  const s = await api(`/search?q=${encodeURIComponent(q)}&type=track&limit=1`);
  const hit = s.tracks && s.tracks.items && s.tracks.items[0];
  if (hit) out.push({ title: `${hit.name} — ${hit.artists.map(a => a.name).join(', ')}`, search: `${hit.name} ${hit.artists.map(a => a.name).join(' ')}` });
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

  let proc = null;
  try {
    const hits = await scFindList(t.search);
    for (const h of hits) {
      try {
        const info = await youtubedl(h.url, { ...FLAGS, dumpSingleJson: true });
        if (!info || (info.formats && info.formats.length === 0)) continue;
        proc = youtubedl.exec(h.url, { ...FLAGS, format: 'bestaudio/best', output: '-' },
          { stdio: ['ignore', 'pipe', 'ignore'] });
        break;
      } catch (e) {
        console.log('skip:', h.title, (e.message || '').split('\n').pop());
      }
    }
  } catch (e) {
    console.log('search failed:', t.title, e && e.message);
  }

  if (!proc) {
    console.log('no playable match:', t.title);
    q.busy = false; return next(gid);
  }
  q.proc = proc;
  q.current = t.title;
  q.player.play(createAudioResource(proc.stdout, { inputType: StreamType.Arbitrary }));
  q.busy = false;
}

const cmds = [
  new SlashCommandBuilder().setName('play').setDescription('Play a Spotify link or search')
    .addStringOption(o => o.setName('query').setDescription('Spotify link or search').setRequired(true)),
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
