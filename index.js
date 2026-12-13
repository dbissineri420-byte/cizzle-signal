require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder,
        ButtonBuilder, ButtonStyle, REST, Routes, SlashCommandBuilder } = require('discord.js');
const { joinVoiceChannel, VoiceConnectionStatus, entersState } = require('@discordjs/voice');
const music = require('./music');

const ADMIN_ID = '899275599607136328';
const C = { gold: 0xF5C542, green: 0x3BA55D, red: 0xED4245, blue: 0x5865F2,
            purple: 0x9B59B6, cyan: 0x00D9FF, dark: 0x23252B, vip: 0xFFD700 };
const BAR = '━━━━━━━━━━━━━━━━━━';
const money = n => `🪙 **${Number(n).toLocaleString()}**`;
const ri = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const sheet = (t, c) => new EmbedBuilder().setColor(c).setTitle(t);
const err = t => sheet(`✖  ${t}`, C.red);
const ok = t => sheet(`✔  ${t}`, C.green);
const isAdmin = id => id === ADMIN_ID;
const VC = new Map();

/* ---------------- db ---------------- */
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
async function init() {
  await pool.query(`DROP TABLE IF EXISTS signals; DROP TABLE IF EXISTS trades;`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, wallet BIGINT DEFAULT 1000, bank BIGINT DEFAULT 0,
      last_daily BIGINT DEFAULT 0, last_work BIGINT DEFAULT 0, last_weekly BIGINT DEFAULT 0,
      last_monthly BIGINT DEFAULT 0, last_steal BIGINT DEFAULT 0, last_gw BIGINT DEFAULT 0,
      wagered BIGINT DEFAULT 0, wins INT DEFAULT 0);
    CREATE TABLE IF NOT EXISTS giveaways (id SERIAL PRIMARY KEY, host_id TEXT NOT NULL,
      channel_id TEXT NOT NULL, amount BIGINT NOT NULL, winners INT NOT NULL,
      ends_at BIGINT NOT NULL, status TEXT DEFAULT 'open');
    CREATE TABLE IF NOT EXISTS logs (id SERIAL PRIMARY KEY, type TEXT NOT NULL, target_id TEXT NOT NULL,
      target_tag TEXT, mod_id TEXT, reason TEXT, duration TEXT, ends_at BIGINT,
      resolved INT DEFAULT 0, created BIGINT NOT NULL);
    CREATE TABLE IF NOT EXISTS reports (id SERIAL PRIMARY KEY, user_id TEXT NOT NULL, tag TEXT,
      body TEXT NOT NULL, status TEXT DEFAULT 'open', created BIGINT NOT NULL);`);
}
const ensure = id => pool.query('INSERT INTO players (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
async function getUser(id) { await ensure(id); return (await pool.query('SELECT * FROM players WHERE id=$1', [id])).rows[0]; }
async function addWallet(id, n) { await ensure(id); return Number((await pool.query('UPDATE players SET wallet=wallet+$1 WHERE id=$2 RETURNING wallet', [n, id])).rows[0].wallet); }
async function takeWallet(id, n) {
  const u = await getUser(id);
  if (Number(u.wallet) < n) return false;
  await pool.query('UPDATE players SET wallet=wallet-$1 WHERE id=$2', [n, id]);
  return true;
}
const logBet = (id, n) => pool.query('UPDATE players SET wagered=wagered+$1 WHERE id=$2', [n, id]);
const logWin = id => pool.query('UPDATE players SET wins=wins+1 WHERE id=$1', [id]);
async function isVip(member) {
  if (!member) return false;
  if (process.env.VIP_ROLE_ID) return member.roles.cache.has(process.env.VIP_ROLE_ID);
  return member.roles.cache.some(r => r.name.toLowerCase() === 'vip');
}

/* ---------------- parsing ---------------- */
function parseDur(s) {
  const m = /^(\d+)\s*(s|m|h|d|w)$/i.exec(String(s || '').trim());
  if (!m) return null;
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[m[2].toLowerCase()];
}
function parseAmt(s) {
  const t = String(s || '').trim().toLowerCase().replace(/,/g, '');
  const k = /^(\d+(?:\.\d+)?)k$/.exec(t);
  if (k) return Math.floor(parseFloat(k[1]) * 1000);
  return /^\d+$/.test(t) ? Number(t) : null;
}
const fmtDur = ms => !ms ? 'permanent'
  : ms >= 864e5 ? `${Math.round(ms / 864e5)}d`
  : ms >= 36e5 ? `${Math.round(ms / 36e5)}h`
  : ms >= 6e4 ? `${Math.round(ms / 6e4)}m` : `${Math.round(ms / 1e3)}s`;

async function writeLog(type, target, modId, reason, ms) {
  const r = await pool.query(
    'INSERT INTO logs (type,target_id,target_tag,mod_id,reason,duration,ends_at,created) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
    [type, target.id, target.tag || target.user?.tag || target.username, modId, reason || '—',
     ms ? fmtDur(ms) : 'permanent', ms ? Date.now() + ms : null, Date.now()]);
  return r.rows[0].id;
}
async function muteRole(guild) {
  let r = guild.roles.cache.find(x => x.name === 'Muted');
  if (r) return r;
  r = await guild.roles.create({ name: 'Muted', color: 0x808080, reason: 'Mute role' });
  for (const ch of guild.channels.cache.values()) {
    if (!ch.isTextBased()) continue;
    await ch.permissionOverwrites.edit(r, {
      SendMessages: false, AddReactions: false, Speak: false }).catch(() => {});
  }
  return r;
}

/* ---------------- web ---------------- */
const app = express();
app.get('/', (_, r) => r.send('Cizzle is online.'));
app.get('/health', (_, r) => r.send('ok'));

app.get('/register', async (_, r) => {
  if (!process.env.DISCORD_TOKEN || !process.env.APP_ID) return r.send('Missing token or app id.');
  const bet = (c, d) => c.addIntegerOption(o => o.setName('amount').setDescription(d).setRequired(true).setMinValue(10));
  const A = () => new SlashCommandBuilder();
  const cmds = [
    /* --- hub / social --- */
    A().setName('casino').setDescription('The floor'),
    A().setName('guide').setDescription('How everything works'),
    A().setName('giveaway').setDescription('Fund a giveaway')
      .addStringOption(o => o.setName('duration').setDescription('e.g. 5m').setRequired(true))
      .addStringOption(o => o.setName('winners').setDescription('e.g. 3w').setRequired(true))
      .addStringOption(o => o.setName('amount').setDescription('e.g. 2k').setRequired(true)),
    A().setName('bug').setDescription('Report a bug')
      .addStringOption(o => o.setName('report').setDescription('What broke').setRequired(true).setMaxLength(900)),

    /* --- economy --- */
    A().setName('balance').setDescription('Wallet, bank and net worth'),
    A().setName('bank').setDescription('Move funds')
      .addStringOption(o => o.setName('action').setDescription('Deposit or withdraw').setRequired(true)
        .addChoices({ name: 'deposit', value: 'dep' }, { name: 'withdraw', value: 'wd' }))
      .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(1)),
    A().setName('daily').setDescription('Daily stipend'),
    A().setName('weekly').setDescription('Weekly payout'),
    A().setName('monthly').setDescription('Monthly payout (VIP)'),
    A().setName('work').setDescription('Hourly shift'),
    A().setName('vip').setDescription('Check VIP status'),
    A().setName('steal').setDescription('Rob someone')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)),
    A().setName('leaderboard').setDescription('Richest players'),

    /* --- casino --- */
    bet(A().setName('casino-slots').setDescription('Spin the reels'), 'Stake'),
    bet(A().setName('casino-blackjack').setDescription('Beat the dealer'), 'Stake'),
    bet(A().setName('casino-poker').setDescription('Five card poker'), 'Stake'),
    bet(A().setName('casino-lottery').setDescription('Pick a number 1-100'), 'Stake')
      .addIntegerOption(o => o.setName('number').setDescription('1-100').setRequired(true).setMinValue(1).setMaxValue(100)),
    bet(A().setName('casino-russianroulette').setDescription('One in six'), 'Stake'),

    /* --- voice --- */
    A().setName('join').setDescription('Join a voice channel')
      .addSubcommand(s => s.setName('vc').setDescription('Join the voice channel you are in')),
    A().setName('leave').setDescription('Leave voice'),

    /* --- music --- */
    ...music.cmds,

    /* --- admin --- */
    A().setName('admin-ban').setDescription('Ban a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('duration').setDescription('e.g. 7d — blank = permanent'))
      .addStringOption(o => o.setName('reason').setDescription('Reason')),
    A().setName('admin-kick').setDescription('Kick a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason')),
    A().setName('admin-mute').setDescription('Mute a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true))
      .addStringOption(o => o.setName('duration').setDescription('e.g. 3d — blank = permanent'))
      .addStringOption(o => o.setName('reason').setDescription('Reason')),
    A().setName('admin-unmute').setDescription('Unmute a user')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)),
    A().setName('admin-clear').setDescription('Delete messages')
      .addIntegerOption(o => o.setName('count').setDescription('1-100').setRequired(true).setMinValue(1).setMaxValue(100)),
    A().setName('admin-logs').setDescription('Moderation log')
      .addIntegerOption(o => o.setName('id').setDescription('Jump to a log id'))
      .addIntegerOption(o => o.setName('page').setDescription('Page')),
    A().setName('admin-announcement').setDescription('Post an announcement')
      .addChannelOption(o => o.setName('channel').setDescription('Where').setRequired(true))
      .addStringOption(o => o.setName('text').setDescription('Message').setRequired(true).setMaxLength(1800)),
    A().setName('admin-giveaway').setDescription('Giveaway with no limits')
      .addStringOption(o => o.setName('duration').setDescription('e.g. 5m').setRequired(true))
      .addStringOption(o => o.setName('winners').setDescription('e.g. 3w').setRequired(true))
      .addStringOption(o => o.setName('amount').setDescription('e.g. 2k').setRequired(true)),
    A().setName('admin-userlookup').setDescription('User dossier + alt check')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)),
    A().setName('admin-dm').setDescription('DM a user or everyone')
      .addStringOption(o => o.setName('text').setDescription('Message').setRequired(true).setMaxLength(1500))
      .addUserOption(o => o.setName('user').setDescription('Target — leave blank for everyone')),
    A().setName('admin-reports').setDescription('View bug reports')
      .addIntegerOption(o => o.setName('page').setDescription('Page')),
    A().setName('admin-give').setDescription('Grant coins')
      .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true))
      .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true)),
    A().setName('admin-take').setDescription('Remove coins')
      .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true))
      .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true)),
    A().setName('admin-set').setDescription('Set wallet')
      .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true))
      .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true)),
    A().setName('admin-reset').setDescription('Reset player')
      .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true)),
  ].map(c => c.toJSON());
  try {
    const d = await new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN)
      .put(Routes.applicationCommands(process.env.APP_ID), { body: cmds });
    r.send(`Registered ${d.length} commands.`);
  } catch (e) { r.send('Failed: ' + e.message); }
});

/* ---------------- client ---------------- */
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers,
                                      GatewayIntentBits.GuildVoiceStates] });
client.once('ready', async () => {
  console.log('Cizzle online as ' + client.user.tag);
  music.attach(client);
  for (const g of (await pool.query("SELECT * FROM giveaways WHERE status='open'")).rows) armGiveaway(g);
  for (const l of (await pool.query("SELECT * FROM logs WHERE ends_at IS NOT NULL AND resolved=0")).rows) armMod(l);
});

async function armMod(l) {
  const left = Number(l.ends_at) - Date.now();
  if (left <= 0) return expireMod(l);
  setTimeout(() => expireMod(l), Math.min(left, 2147483647));
}
async function expireMod(l) {
  await pool.query('UPDATE logs SET resolved=1 WHERE id=$1', [l.id]);
  const guild = client.guilds.cache.first();
  if (!guild) return;
  if (l.type === 'ban') await guild.bans.remove(l.target_id, 'Temp ban expired').catch(() => {});
  if (l.type === 'mute') {
    const m = await guild.members.fetch(l.target_id).catch(() => null);
    if (!m) return;
    await m.timeout(null).catch(() => {});
    const r = guild.roles.cache.find(x => x.name === 'Muted');
    if (r && m.roles.cache.has(r.id)) await m.roles.remove(r).catch(() => {});
  }
}

async function armGiveaway(g) {
  const left = Number(g.ends_at) - Date.now();
  if (left <= 0) return finishGiveaway(g);
  setTimeout(() => finishGiveaway(g), Math.min(left, 2147483647));
}
async function finishGiveaway(g) {
  const chan = await client.channels.fetch(g.channel_id).catch(() => null);
  await pool.query("UPDATE giveaways SET status='done' WHERE id=$1", [g.id]);
  if (!chan) return;
  const members = await chan.guild.members.fetch().catch(() => null);
  if (!members) return chan.send('Giveaway ended — could not read members.');
  const cand = [...members.filter(m => !m.user.bot).values()];
  if (!cand.length) return chan.send('Giveaway ended — nobody eligible.');
  const picked = [];
  for (let i = 0; i < Math.min(g.winners, cand.length); i++) picked.push(cand.splice(ri(0, cand.length - 1), 1)[0]);
  for (const p of picked) await addWallet(p.id, Number(g.amount));
  chan.send({ embeds: [new EmbedBuilder().setColor(C.gold).setTitle('🎉  GIVEAWAY CLOSED')
    .setDescription(`${BAR}\n\n${picked.map(p => `<@${p.id}>`).join('  ·  ')}\n\n${money(g.amount)} each\n${BAR}`)
    .setFooter({ text: `Hosted by ${g.host_id}` })] });
}

/* ---------------- games ---------------- */
async function gSlots(it, uid, a) {
  if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
  await logBet(uid, a);
  const sym = [['🍒', 45], ['🍋', 27], ['🔔', 17], ['💎', 8], ['7️⃣', 3]];
  const spin = () => { let r = Math.random() * 100; for (const [s, w] of sym) { r -= w; if (r <= 0) return s; } return '🍒'; };
  const r = [spin(), spin(), spin()];
  let mult = 0;
  if (r[0] === r[1] && r[1] === r[2]) mult = { '🍒': 3, '🍋': 4, '🔔': 8, '💎': 18, '7️⃣': 45 }[r[0]];
  else if (r.filter(x => x === '🍒').length === 2) mult = 1.4;
  const pay = Math.floor(a * mult);
  if (pay) { await addWallet(uid, pay); if (mult >= 3) await logWin(uid); }
  const u = await getUser(uid);
  return it.editReply({ embeds: [new EmbedBuilder().setColor(pay ? C.green : C.red)
    .setTitle(pay ? '✔  WIN' : '✖  LOSS')
    .setDescription(`${BAR}\n\n## ${r.join('  ')}\n\n${pay ? `+${money(pay)}  ×${mult}` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
}
async function gPoker(it, uid, a) {
  if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
  await logBet(uid, a);
  const S = ['♠', '♥', '♦', '♣'], V = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  const deck = [];
  for (const s of S) for (let i = 0; i < V.length; i++) deck.push({ s, v: i + 2, t: V[i] });
  for (let i = deck.length - 1; i > 0; i--) { const j = ri(0, i); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  const hand = () => deck.splice(0, 5);
  const rank = h => {
    const v = h.map(c => c.v).sort((x, y) => y - x);
    const cnt = {}; v.forEach(x => cnt[x] = (cnt[x] || 0) + 1);
    const c = Object.values(cnt).sort((x, y) => y - x);
    const flush = new Set(h.map(x => x.s)).size === 1;
    const straight = v[0] - v[4] === 4 && new Set(v).size === 5;
    if (flush && straight) return 8; if (c[0] === 4) return 7;
    if (c[0] === 3 && c[1] === 2) return 6; if (flush) return 5;
    if (straight) return 4; if (c[0] === 3) return 3;
    if (c[0] === 2 && c[1] === 2) return 2; if (c[0] === 2) return 1; return 0;
  };
  const NAME = ['HIGH CARD','PAIR','TWO PAIR','THREE OF A KIND','STRAIGHT','FLUSH','FULL HOUSE','FOUR OF A KIND','STRAIGHT FLUSH'];
  const p = hand(), d = hand();
  const pr = rank(p), dr = rank(d), won = pr > dr;
  const pay = won ? Math.floor(a * (pr >= 5 ? 4 : 2)) : 0;
  if (pay) { await addWallet(uid, pay); await logWin(uid); }
  const u = await getUser(uid);
  const fmt = h => h.map(c => `${c.t}${c.s}`).join(' ');
  return it.editReply({ embeds: [new EmbedBuilder().setColor(won ? C.green : C.red)
    .setTitle(won ? '✔  WIN' : '✖  LOSS')
    .setDescription(`${BAR}\n**DEALER**  ${fmt(d)}\n*${NAME[dr]}*\n\n**YOU**  ${fmt(p)}\n*${NAME[pr]}*\n\n` +
      `${won ? `+${money(pay)}` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
}
async function gLottery(it, uid, a, number) {
  if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
  await logBet(uid, a);
  const roll = ri(1, 100), won = roll === number;
  if (won) { await addWallet(uid, a * 85); await logWin(uid); }
  const u = await getUser(uid);
  return it.editReply({ embeds: [new EmbedBuilder().setColor(won ? C.gold : C.red)
    .setTitle(won ? '✔  JACKPOT' : '✖  NO MATCH')
    .setDescription(`${BAR}\nYour number **${number}**\nDrawn **${roll}**\n\n` +
      `${won ? `+${money(a * 85)}` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
}
async function gRoulette(it, uid, a) {
  if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
  await logBet(uid, a);
  const survive = Math.random() > 1 / 6;
  if (survive) { await addWallet(uid, a * 5); await logWin(uid); }
  const u = await getUser(uid);
  return it.editReply({ embeds: [new EmbedBuilder().setColor(survive ? C.green : C.red)
    .setTitle(survive ? '✔  CLICK' : '✖  BANG')
    .setDescription(`${BAR}\n\n${survive ? 'Empty chamber.' : 'Live round.'}\n\n` +
      `${survive ? `+${money(a * 5)}` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
}
async function gBlackjack(it, uid, a) {
  if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
  await logBet(uid, a);
  const draw = () => { const n = ri(1, 13); return n === 1 ? 11 : n > 10 ? 10 : n; };
  const tot = h => { let t = h.reduce((x, y) => x + y, 0); while (t > 21 && h.includes(11)) { h[h.indexOf(11)] = 1; t = h.reduce((x, y) => x + y, 0); } return t; };
  const st = { p: [draw(), draw()], d: [draw(), draw()] };
  const view = hide => new EmbedBuilder().setColor(C.purple).setTitle('▸  BLACKJACK')
    .setDescription(`${BAR}\n**DEALER**  ${hide ? `${st.d[0]} ▢` : `${st.d.join(' ')}  (${tot(st.d)})`}\n\n` +
      `**YOU**  ${st.p.join(' ')}  (${tot(st.p)})\n\nStake ${money(a)}\n${BAR}`);
  const btns = () => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('bj:h').setLabel('HIT').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('bj:s').setLabel('STAND').setStyle(ButtonStyle.Secondary));
  await it.editReply({ embeds: [view(true)], components: [btns()] });
  const msg = await it.fetchReply();
  const col = msg.createMessageComponentCollector({ time: 60000 });
  col.on('collect', async b => {
    if (b.user.id !== uid) return b.reply({ content: 'Not your table.', ephemeral: true });
    if (b.customId === 'bj:h') {
      st.p.push(draw());
      if (tot(st.p) > 21) { col.stop(); return b.update({ embeds: [view(false).setColor(C.red)
        .setDescription(view(false).data.description + `\n**BUST**  −${money(a)}`)], components: [] }); }
      return b.update({ embeds: [view(true)] });
    }
    col.stop();
    while (tot(st.d) < 17) st.d.push(draw());
    const p = tot(st.p), d = tot(st.d);
    let c2 = C.red, line = `**DEALER WINS**  −${money(a)}`;
    if (d > 21 || p > d) { await addWallet(uid, a * 2); await logWin(uid); c2 = C.green; line = `**YOU WIN**  +${money(a)}`; }
    else if (p === d) { await addWallet(uid, a); c2 = C.dark; line = '**PUSH**  stake returned'; }
    return b.update({ embeds: [view(false).setColor(c2).setDescription(view(false).data.description + '\n' + line)], components: [] });
  });
}

/* ---------------- router ---------------- */
client.on('interactionCreate', async it => {
  if (it.isButton() && it.customId.startsWith('cs:')) {
    const g = it.customId.slice(3);
    await it.deferReply();
    const uid = it.user.id, S = 100;
    if (g === 'slots') return gSlots(it, uid, S);
    if (g === 'blackjack') return gBlackjack(it, uid, S);
    if (g === 'poker') return gPoker(it, uid, S);
    if (g === 'rr') return gRoulette(it, uid, S);
    if (g === 'lottery') return gLottery(it, uid, S, ri(1, 100));
    return;
  }
  if (!it.isChatInputCommand()) return;
  const uid = it.user.id;
  const a = it.options.getInteger('amount');
  if (await music.run(it)) return;
  try {
    switch (it.commandName) {

      case 'guide': return it.reply({ embeds: [new EmbedBuilder().setColor(C.blue).setTitle('▸  GUIDE')
        .setDescription(`${BAR}\n**ECONOMY**\n\`/balance\` \`/bank\` \`/daily\` \`/weekly\` \`/monthly\` \`/work\` \`/steal\`\n\n` +
          `**CASINO**\n\`/casino\` and \`/casino-slots\` \`/casino-blackjack\` \`/casino-poker\` \`/casino-lottery\` \`/casino-russianroulette\`\n\n` +
          `**VOICE**\n\`/join vc\` \`/leave\`\n\n` +
          `**MUSIC**\n\`/play\` \`/skip\` \`/stop\` \`/pause\` \`/resume\` \`/queue\` \`/nowplaying\`\n\n` +
          `**SOCIAL**\n\`/giveaway\` \`/leaderboard\` \`/vip\` \`/bug\`\n${BAR}\n` +
          `Bank is safe from games and theft.\nSteal works 20%, up to 15% of a wallet.\nVIP: 4× daily + \`/monthly\`.`)] });

      case 'casino': {
        await it.deferReply();
        const u = await getUser(uid);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
          .setAuthor({ name: it.user.username, iconURL: it.user.displayAvatarURL() })
          .setTitle('▸  THE FLOOR')
          .setDescription(`${BAR}\n**WALLET**  ${money(u.wallet)}\n**BANK**  ${money(u.bank)}\n\n` +
            `🎰  **Slots**  \`/casino-slots\`\n🃏  **Blackjack**  \`/casino-blackjack\`\n♠️  **Poker**  \`/casino-poker\`\n` +
            `🔢  **Lottery**  \`/casino-lottery\`\n🔫  **Russian Roulette**  \`/casino-russianroulette\`\n${BAR}\nButtons stake **100**.`)
          .setFooter({ text: 'Bank it while you are ahead.' })],
          components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('cs:slots').setLabel('SLOTS').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:blackjack').setLabel('BLACKJACK').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:poker').setLabel('POKER').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:lottery').setLabel('LOTTERY').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:rr').setLabel('ROULETTE').setStyle(ButtonStyle.Danger))] });
      }

      case 'balance': {
        await it.deferReply();
        const u = await getUser(uid);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
          .setAuthor({ name: it.user.username, iconURL: it.user.displayAvatarURL() })
          .setDescription(`${BAR}\n\n**WALLET**\n${money(u.wallet)}\n\n**BANK**\n${money(u.bank)}\n\n` +
            `**NET WORTH**\n${money(Number(u.wallet) + Number(u.bank))}\n${BAR}`)
          .setFooter({ text: `Wagered ${Number(u.wagered).toLocaleString()} · ${u.wins} wins` })] });
      }

      case 'bank': {
        await it.deferReply({ ephemeral: true });
        const u = await getUser(uid);
        if (it.options.getString('action') === 'dep') {
          if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough in wallet.')] });
          await pool.query('UPDATE players SET bank=bank+$1 WHERE id=$2', [a, uid]);
          return it.editReply({ embeds: [ok(`Deposited ${money(a)}.`)] });
        }
        if (Number(u.bank) < a) return it.editReply({ embeds: [err('Not enough in bank.')] });
        await pool.query('UPDATE players SET bank=bank-$1 WHERE id=$2', [a, uid]);
        await addWallet(uid, a);
        return it.editReply({ embeds: [ok(`Withdrew ${money(a)}.`)] });
      }

      case 'daily': {
        await it.deferReply();
        const u = await getUser(uid);
        const w = 864e5 - (Date.now() - Number(u.last_daily));
        if (w > 0) return it.editReply({ embeds: [err(`Already claimed. ${fmtDur(w)} left.`)] });
        const vip = await isVip(it.member), amt = vip ? 4000 : 1000;
        await pool.query('UPDATE players SET last_daily=$1 WHERE id=$2', [Date.now(), uid]);
        await addWallet(uid, amt);
        return it.editReply({ embeds: [ok(vip ? 'Daily claimed — VIP ×4.' : 'Daily claimed.').setDescription(`+${money(amt)}`)] });
      }
      case 'weekly': {
        await it.deferReply();
        const u = await getUser(uid);
        const w = 6048e5 - (Date.now() - Number(u.last_weekly));
        if (w > 0) return it.editReply({ embeds: [err(`Already claimed. ${fmtDur(w)} left.`)] });
        await pool.query('UPDATE players SET last_weekly=$1 WHERE id=$2', [Date.now(), uid]);
        await addWallet(uid, 7500);
        return it.editReply({ embeds: [ok('Weekly claimed.').setDescription(`+${money(7500)}`)] });
      }
      case 'monthly': {
        await it.deferReply();
        if (!(await isVip(it.member))) return it.editReply({ embeds: [err('VIP only.')] });
        const u = await getUser(uid);
        const w = 2592e6 - (Date.now() - Number(u.last_monthly));
        if (w > 0) return it.editReply({ embeds: [err(`Already claimed. ${fmtDur(w)} left.`)] });
        await pool.query('UPDATE players SET last_monthly=$1 WHERE id=$2', [Date.now(), uid]);
        await addWallet(uid, 30000);
        return it.editReply({ embeds: [ok('Monthly claimed.').setDescription(`+${money(30000)}`)] });
      }
      case 'work': {
        await it.deferReply();
        const u = await getUser(uid);
        const w = 36e5 - (Date.now() - Number(u.last_work));
        if (w > 0) return it.editReply({ embeds: [err(`Shift over. ${fmtDur(w)} left.`)] });
        await pool.query('UPDATE players SET last_work=$1 WHERE id=$2', [Date.now(), uid]);
        const pay = ri(150, 400);
        await addWallet(uid, pay);
        return it.editReply({ embeds: [ok('Shift complete.').setDescription(`+${money(pay)}`)] });
      }
      case 'vip': {
        await it.deferReply();
        const vip = await isVip(it.member);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(vip ? C.vip : C.dark)
          .setTitle(vip ? '★  VIP' : '☆  NOT VIP')
          .setDescription(vip ? `${BAR}\n4× daily bonus\n\`/monthly\` unlocked\n${BAR}`
            : `${BAR}\nNo VIP role.\n${BAR}`)] });
      }
      case 'steal': {
        await it.deferReply();
        const target = it.options.getUser('user');
        if (target.id === uid) return it.editReply({ embeds: [err('You cannot rob yourself.')] });
        if (target.bot) return it.editReply({ embeds: [err('Bots have no pockets.')] });
        const me = await getUser(uid);
        const w = 9e5 - (Date.now() - Number(me.last_steal));
        if (w > 0) return it.editReply({ embeds: [err(`Still hiding. ${fmtDur(w)} left.`)] });
        const t = await getUser(target.id);
        if (Number(t.wallet) < 100) return it.editReply({ embeds: [err(`${target.username} is broke.`)] });
        await pool.query('UPDATE players SET last_steal=$1 WHERE id=$2', [Date.now(), uid]);
        if (Math.random() > 0.2) return it.editReply({ embeds: [new EmbedBuilder().setColor(C.red)
          .setTitle('✖  CAUGHT').setDescription(`${BAR}\n${target.username} caught you.\n\nWallet ${money(me.wallet)}\n${BAR}`)] });
        const cut = Math.max(1, Math.floor(Number(t.wallet) * Math.random() * 0.15));
        await pool.query('UPDATE players SET wallet=GREATEST(wallet-$1,0) WHERE id=$2', [cut, target.id]);
        await addWallet(uid, cut);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.green).setTitle('✔  CLEAN GETAWAY')
          .setDescription(`${BAR}\nTook ${money(cut)} from ${target.username}\n${BAR}`)] });
      }
      case 'leaderboard': {
        await it.deferReply();
        const rows = (await pool.query('SELECT id, wallet+bank AS net FROM players ORDER BY net DESC LIMIT 10')).rows;
        const m = ['🥇', '🥈', '🥉'];
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold).setTitle('▸  RICHEST')
          .setDescription(`${BAR}\n\n${rows.map((r, i) => `${m[i] || `**${i + 1}.**`}  <@${r.id}> — ${money(r.net)}`).join('\n')}\n\n${BAR}`)] });
      }

      case 'casino-slots': await it.deferReply(); return gSlots(it, uid, a);
      case 'casino-blackjack': await it.deferReply(); return gBlackjack(it, uid, a);
      case 'casino-poker': await it.deferReply(); return gPoker(it, uid, a);
      case 'casino-russianroulette': await it.deferReply(); return gRoulette(it, uid, a);
      case 'casino-lottery': await it.deferReply(); return gLottery(it, uid, a, it.options.getInteger('number'));

      /* ---------------- voice ---------------- */
      case 'join': {
        await it.deferReply();
        const ch = it.member?.voice?.channel;
        if (!ch) return it.editReply({ embeds: [err('Join a voice channel first.')] });
        const old = VC.get(it.guildId);
        if (old) old.destroy();
        const conn = joinVoiceChannel({ channelId: ch.id, guildId: it.guildId,
          adapterCreator: it.guild.voiceAdapterCreator, selfDeaf: true });
        VC.set(it.guildId, conn);
        conn.on(VoiceConnectionStatus.Disconnected, async () => {
          try {
            await Promise.race([
              entersState(conn, VoiceConnectionStatus.Signalling, 5000),
              entersState(conn, VoiceConnectionStatus.Connecting, 5000),
            ]);
          } catch {
            try { conn.reconnect(); } catch { conn.destroy(); VC.delete(it.guildId); }
          }
        });
        return it.editReply({ embeds: [ok(`Joined **${ch.name}**.`).setDescription('Staying until `/leave`.')] });
      }
      case 'leave': {
        await it.deferReply();
        const conn = VC.get(it.guildId);
        if (!conn) return it.editReply({ embeds: [err('Not connected.')] });
        conn.destroy();
        VC.delete(it.guildId);
        return it.editReply({ embeds: [ok('Left voice.')] });
      }

      /* ---------------- social ---------------- */
      case 'giveaway': {
        await it.deferReply();
        const dur = parseDur(it.options.getString('duration'));
        const winners = parseInt(it.options.getString('winners').toLowerCase().replace('w', ''), 10);
        const amt = parseAmt(it.options.getString('amount'));
        if (!dur) return it.editReply({ embeds: [err('Bad duration.')] });
        if (!winners || winners < 1 || winners > 5) return it.editReply({ embeds: [err('Winners 1-5.')] });
        if (!amt || amt > 100000) return it.editReply({ embeds: [err('Amount 1-100k.')] });
        if (dur > 36e5) return it.editReply({ embeds: [err('Max 1h.')] });
        const total = amt * winners;
        const u = await getUser(uid);
        const w = 864e5 - (Date.now() - Number(u.last_gw));
        if (w > 0) return it.editReply({ embeds: [err(`One per day. ${fmtDur(w)} left.`)] });
        if (!(await takeWallet(uid, total))) return it.editReply({ embeds: [err(`Need ${money(total)}.`)] });
        await pool.query('UPDATE players SET last_gw=$1 WHERE id=$2', [Date.now(), uid]);
        return runGiveaway(it, uid, dur, winners, amt);
      }

      case 'bug': {
        await it.deferReply({ ephemeral: true });
        const body = it.options.getString('report');
        const r = await pool.query('INSERT INTO reports (user_id,tag,body,created) VALUES ($1,$2,$3,$4) RETURNING id',
          [uid, it.user.tag, body, Date.now()]);
        return it.editReply({ embeds: [ok(`Bug #${r.rows[0].id} filed.`).setDescription(body)] });
      }

      /* ---------------- admin ---------------- */
      case 'admin-giveaway': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply();
        const dur = parseDur(it.options.getString('duration'));
        const winners = parseInt(it.options.getString('winners').toLowerCase().replace('w', ''), 10);
        const amt = parseAmt(it.options.getString('amount'));
        if (!dur || !winners || !amt) return it.editReply({ embeds: [err('Bad duration, winners or amount.')] });
        return runGiveaway(it, uid, dur, winners, amt);
      }

      case 'admin-reports': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const page = Math.max(1, it.options.getInteger('page') || 1);
        const rows = (await pool.query("SELECT * FROM reports WHERE status='open' ORDER BY id DESC LIMIT 8 OFFSET $1", [(page - 1) * 8])).rows;
        if (!rows.length) return it.editReply({ embeds: [ok('No open reports.')] });
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.cyan).setTitle('▸  OPEN REPORTS')
          .setDescription(rows.map(r => `**#${r.id}** · ${r.tag} · <t:${Math.floor(r.created / 1000)}:R>\n> ${r.body}`).join('\n\n'))
          .setFooter({ text: `Page ${page}` })] });
      }

      case 'admin-ban': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply();
        const target = it.options.getUser('user');
        const reason = it.options.getString('reason') || 'No reason given';
        const ms = parseDur(it.options.getString('duration'));
        await it.guild.bans.create(target.id, { reason: `${it.user.tag}: ${reason}` });
        const id = await writeLog('ban', target, uid, reason, ms);
        if (ms) armMod({ id, type: 'ban', target_id: target.id, ends_at: Date.now() + ms });
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.red).setTitle('▸  BANNED')
          .setDescription(`${BAR}\n**USER**  ${target.tag}\n**DURATION**  ${ms ? fmtDur(ms) : 'permanent'}\n` +
            `**REASON**  ${reason}\n**LOG**  #${id}\n${BAR}`)] });
      }

      case 'admin-kick': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply();
        const target = it.options.getUser('user');
        const reason = it.options.getString('reason') || 'No reason given';
        const m = await it.guild.members.fetch(target.id).catch(() => null);
        if (!m) return it.editReply({ embeds: [err('Not in the server.')] });
        await m.kick(`${it.user.tag}: ${reason}`);
        const id = await writeLog('kick', target, uid, reason, 0);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold).setTitle('▸  KICKED')
          .setDescription(`${BAR}\n**USER**  ${target.tag}\n**REASON**  ${reason}\n**LOG**  #${id}\n${BAR}`)] });
      }

      case 'admin-mute': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply();
        const target = it.options.getUser('user');
        const reason = it.options.getString('reason') || 'No reason given';
        const ms = parseDur(it.options.getString('duration'));
        const m = await it.guild.members.fetch(target.id).catch(() => null);
        if (!m) return it.editReply({ embeds: [err('Not in the server.')] });
        if (ms) await m.timeout(Math.min(ms, 24192e5), reason);
        else await m.roles.add(await muteRole(it.guild), reason);
        const id = await writeLog('mute', target, uid, reason, ms);
        if (ms) armMod({ id, type: 'mute', target_id: target.id, ends_at: Date.now() + ms });
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.purple).setTitle('▸  MUTED')
          .setDescription(`${BAR}\n**USER**  ${target.tag}\n**DURATION**  ${ms ? fmtDur(ms) : 'permanent'}\n` +
            `**REASON**  ${reason}\n**LOG**  #${id}\n${BAR}`)] });
      }

      case 'admin-unmute': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply();
        const target = it.options.getUser('user');
        const m = await it.guild.members.fetch(target.id).catch(() => null);
        if (!m) return it.editReply({ embeds: [err('Not in the server.')] });
        await m.timeout(null).catch(() => {});
        const r = it.guild.roles.cache.find(x => x.name === 'Muted');
        if (r && m.roles.cache.has(r.id)) await m.roles.remove(r).catch(() => {});
        await pool.query("UPDATE logs SET resolved=1 WHERE type='mute' AND target_id=$1 AND resolved=0", [target.id]);
        return it.editReply({ embeds: [ok(`${target.tag} unmuted.`)] });
      }

      case 'admin-clear': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const n = it.options.getInteger('count');
        const del = await it.channel.bulkDelete(n, true).catch(() => null);
        return it.editReply({ embeds: [ok(del ? `Deleted ${del.size}.` : 'Could not delete — messages may be over 14 days old.')] });
      }

      case 'admin-logs': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const one = it.options.getInteger('id');
        if (one) {
          const l = (await pool.query('SELECT * FROM logs WHERE id=$1', [one])).rows[0];
          if (!l) return it.editReply({ embeds: [err('No such log.')] });
          return it.editReply({ embeds: [new EmbedBuilder().setColor(C.blue).setTitle(`▸  LOG #${l.id}`)
            .setDescription(`${BAR}\n**TYPE**  ${l.type.toUpperCase()}\n**USER**  ${l.target_tag} (\`${l.target_id}\`)\n` +
              `**DURATION**  ${l.duration}\n**MOD**  <@${l.mod_id}>\n**REASON**  ${l.reason}\n` +
              `**WHEN**  <t:${Math.floor(l.created / 1000)}:f>\n${BAR}`)] });
        }
        const page = Math.max(1, it.options.getInteger('page') || 1);
        const rows = (await pool.query('SELECT * FROM logs ORDER BY id DESC LIMIT 10 OFFSET $1', [(page - 1) * 10])).rows;
        if (!rows.length) return it.editReply({ embeds: [ok('No logs.')] });
        const tag = { ban: '🔨', kick: '👢', mute: '🔇' };
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.blue).setTitle('▸  MODERATION LOG')
          .setDescription(rows.map(l => `${tag[l.type] || '•'} **#${l.id}** ${l.target_tag} · ${l.duration} · ${l.reason}`).join('\n'))
          .setFooter({ text: `Page ${page} · /admin-logs id:<n> for detail` })] });
      }

      case 'admin-announcement': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const ch = it.options.getChannel('channel');
        await ch.send({ embeds: [new EmbedBuilder().setColor(C.gold).setTitle('▸  ANNOUNCEMENT')
          .setDescription(it.options.getString('text')).setFooter({ text: `— ${it.user.username}` })
          .setTimestamp()] });
        return it.editReply({ embeds: [ok(`Posted in ${ch}.`)] });
      }

      case 'admin-userlookup': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const target = it.options.getUser('user');
        const m = await it.guild.members.fetch(target.id).catch(() => null);
        if (!m) return it.editReply({ embeds: [err('Not in the server.')] });
        const all = await it.guild.members.fetch();
        const cands = [];
        for (const o of all.values()) {
          if (o.id === target.id || o.user.bot) continue;
          let score = 0; const why = [];
          const x = target.username.toLowerCase().slice(0, 4), y = o.user.username.toLowerCase().slice(0, 4);
          if (x.length >= 3 && x === y) { score += 2; why.push('name'); }
          if (Math.abs(o.user.createdTimestamp - target.createdTimestamp) < 3 * 864e5) { score += 2; why.push('created ±3d'); }
          if (Math.abs((o.joinedTimestamp || 0) - (m.joinedTimestamp || 0)) < 12e4) { score += 2; why.push('joined together'); }
          if (o.user.avatar && o.user.avatar === target.avatar) { score += 1; why.push('avatar'); }
          if (score >= 3) cands.push({ o, score, why });
        }
        cands.sort((p, q) => q.score - p.score);
        const logs = Number((await pool.query('SELECT COUNT(*) FROM logs WHERE target_id=$1', [target.id])).rows[0].count);
        const pl = await getUser(target.id);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.cyan).setTitle('▸  USER LOOKUP')
          .setThumbnail(target.displayAvatarURL())
          .setDescription(`${BAR}\n**USER**  ${target.tag}\n**ID**  \`${target.id}\`\n` +
            `**ACCOUNT**  <t:${Math.floor(target.createdTimestamp / 1000)}:R>\n` +
            `**JOINED**  ${m.joinedTimestamp ? `<t:${Math.floor(m.joinedTimestamp / 1000)}:R>` : 'unknown'}\n` +
            `**TOP ROLE**  ${m.roles.highest}\n**MOD ACTIONS**  ${logs}\n` +
            `**WALLET**  ${money(pl.wallet)}\n${BAR}\n` +
            `**SUSPECTED ALTS**\n${cands.length ? cands.slice(0, 5).map(c => `• <@${c.o.id}> — ${c.why.join(', ')}`).join('\n') : 'none'}`)] });
      }

      case 'admin-dm': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const text = it.options.getString('text');
        const target = it.options.getUser('user');
        const body = { embeds: [new EmbedBuilder().setColor(C.blue).setTitle('▸  MESSAGE')
          .setDescription(text).setFooter({ text: 'From the Cizzle team' }).setTimestamp()] };
        if (target) {
          const sent = await target.send(body).then(() => true).catch(() => false);
          return it.editReply({ embeds: [sent ? ok(`Sent to ${target.tag}.`) : err('DMs closed.')] });
        }
        const all = [...(await it.guild.members.fetch()).filter(x => !x.user.bot).values()];
        let good = 0, bad = 0;
        for (const m of all) {
          const s = await m.send(body).then(() => true).catch(() => false);
          s ? good++ : bad++;
          await new Promise(r => setTimeout(r, 300));
        }
        return it.editReply({ embeds: [ok(`Sent ${good}. Failed ${bad}.`)] });
      }

      case 'admin-give': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const w = await addWallet(it.options.getUser('user').id, a);
        return it.editReply({ embeds: [ok(`Gave ${money(a)}. Now ${money(w)}.`)] });
      }
      case 'admin-take': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        await pool.query('UPDATE players SET wallet=GREATEST(wallet-$1,0) WHERE id=$2', [a, it.options.getUser('user').id]);
        return it.editReply({ embeds: [ok(`Took ${money(a)}.`)] });
      }
      case 'admin-set': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const t = it.options.getUser('user');
        await ensure(t.id);
        await pool.query('UPDATE players SET wallet=$1 WHERE id=$2', [a, t.id]);
        return it.editReply({ embeds: [ok(`Set to ${money(a)}.`)] });
      }
      case 'admin-reset': {
        if (!isAdmin(uid)) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const t = it.options.getUser('user');
        await ensure(t.id);
        await pool.query('UPDATE players SET wallet=1000,bank=0,wagered=0,wins=0 WHERE id=$1', [t.id]);
        return it.editReply({ embeds: [ok('Reset.')] });
      }
    }
  } catch (e) {
    console.error(e);
    if (it.deferred) it.editReply({ embeds: [err(e.message.slice(0, 180))] });
  }
});

async function runGiveaway(it, uid, dur, winners, amt) {
  const ends = Date.now() + dur;
  const g = (await pool.query('INSERT INTO giveaways (host_id,channel_id,amount,winners,ends_at) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [uid, it.channelId, amt, winners, ends])).rows[0];
  await it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold).setTitle('🎉  GIVEAWAY')
    .setDescription(`${BAR}\n\n**PRIZE**\n${money(amt)} × ${winners}\n\n**ENDS**\nin ${fmtDur(dur)}\n\nRandom member, no entry.\n${BAR}`)
    .setFooter({ text: `Hosted by ${it.user.username}` })] });
  armGiveaway({ ...g, ends_at: ends });
}

/* ---------------- boot ---------------- */
(async () => {
  try { await init(); } catch (e) { console.error('DB:', e.message); }
  app.listen(process.env.PORT || 3000, () => console.log('HTTP up'));
  if (process.env.DISCORD_TOKEN) client.login(process.env.DISCORD_TOKEN).catch(e => console.error('Login:', e.message));
})();
