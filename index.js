require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder,
        ButtonBuilder, ButtonStyle, REST, Routes, SlashCommandBuilder } = require('discord.js');

const ADMIN_ID = '899275599607136328';
const C = { gold: 0xF5C542, green: 0x3BA55D, red: 0xED4245, blue: 0x5865F2,
            purple: 0x9B59B6, cyan: 0x00D9FF, dark: 0x23252B, vip: 0xFFD700 };
const BAR = '━━━━━━━━━━━━━━━━━━';
const money = n => `🪙 **${Number(n).toLocaleString()}**`;
const ri = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pk = a => a[Math.floor(Math.random() * a.length)];
const sheet = (t, c) => new EmbedBuilder().setColor(c).setTitle(t);
const err = t => sheet(`✖  ${t}`, C.red);
const ok = t => sheet(`✔  ${t}`, C.green);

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
      ends_at BIGINT NOT NULL, status TEXT DEFAULT 'open');`);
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

/* ---------------- web ---------------- */
const app = express();
app.get('/', (_, r) => r.send('Cizzle is online.'));
app.get('/health', (_, r) => r.send('ok'));

app.get('/register', async (_, r) => {
  if (!process.env.DISCORD_TOKEN || !process.env.APP_ID) return r.send('Missing token or app id.');
  const bet = (c, d) => c.addIntegerOption(o => o.setName('amount').setDescription(d).setRequired(true).setMinValue(10));
  const cmds = [
    new SlashCommandBuilder().setName('casino').setDescription('The floor'),
    new SlashCommandBuilder().setName('guide').setDescription('How everything works'),
    new SlashCommandBuilder().setName('balance').setDescription('Wallet, bank and net worth'),
    new SlashCommandBuilder().setName('bank').setDescription('Move funds')
      .addStringOption(o => o.setName('action').setDescription('Deposit or withdraw').setRequired(true)
        .addChoices({ name: 'deposit', value: 'dep' }, { name: 'withdraw', value: 'wd' }))
      .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(1)),
    new SlashCommandBuilder().setName('daily').setDescription('Daily stipend'),
    new SlashCommandBuilder().setName('weekly').setDescription('Weekly payout'),
    new SlashCommandBuilder().setName('monthly').setDescription('Monthly payout (VIP)'),
    new SlashCommandBuilder().setName('work').setDescription('Hourly shift'),
    new SlashCommandBuilder().setName('vip').setDescription('Check VIP status'),
    new SlashCommandBuilder().setName('steal').setDescription('Rob someone')
      .addUserOption(o => o.setName('user').setDescription('Target').setRequired(true)),
    new SlashCommandBuilder().setName('leaderboard').setDescription('Richest players'),
    bet(new SlashCommandBuilder().setName('slots').setDescription('Spin the reels'), 'Stake'),
    bet(new SlashCommandBuilder().setName('blackjack').setDescription('Beat the dealer'), 'Stake'),
    bet(new SlashCommandBuilder().setName('poker').setDescription('Five card poker'), 'Stake'),
    bet(new SlashCommandBuilder().setName('lottery').setDescription('Pick a number 1-100'), 'Stake')
      .addIntegerOption(o => o.setName('number').setDescription('1-100').setRequired(true).setMinValue(1).setMaxValue(100)),
    bet(new SlashCommandBuilder().setName('russianroulette').setDescription('One in six'), 'Stake'),
    new SlashCommandBuilder().setName('giveaway').setDescription('Fund a giveaway')
      .addStringOption(o => o.setName('duration').setDescription('e.g. 5m, 90s, 1h').setRequired(true))
      .addStringOption(o => o.setName('winners').setDescription('e.g. 3w (max 5)').setRequired(true))
      .addStringOption(o => o.setName('amount').setDescription('e.g. 2k (max 100k)').setRequired(true)),
    new SlashCommandBuilder().setName('admin').setDescription('Admin only')
      .addSubcommand(s => s.setName('give').setDescription('Grant coins')
        .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true))
        .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true)))
      .addSubcommand(s => s.setName('take').setDescription('Remove coins')
        .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true))
        .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true)))
      .addSubcommand(s => s.setName('set').setDescription('Set wallet')
        .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true))
        .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true)))
      .addSubcommand(s => s.setName('reset').setDescription('Reset player')
        .addUserOption(o => o.setName('user').setDescription('Who').setRequired(true))),
  ].map(c => c.toJSON());
  try {
    const d = await new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN)
      .put(Routes.applicationCommands(process.env.APP_ID), { body: cmds });
    r.send(`Registered ${d.length} commands.`);
  } catch (e) { r.send('Failed: ' + e.message); }
});

/* ---------------- helpers ---------------- */
function parseDur(s) {
  const m = /^(\d+)\s*(s|m|h)$/i.exec(s.trim());
  if (!m) return null;
  return Number(m[1]) * { s: 1000, m: 60000, h: 3600000 }[m[2].toLowerCase()];
}
function parseAmt(s) {
  const t = s.trim().toLowerCase().replace(/,/g, '');
  const k = /^(\d+(?:\.\d+)?)k$/.exec(t);
  if (k) return Math.floor(parseFloat(k[1]) * 1000);
  return /^\d+$/.test(t) ? Number(t) : null;
}
const fmtDur = ms => ms >= 3600000 ? `${(ms / 3600000).toFixed(1)}h`
  : ms >= 60000 ? `${Math.ceil(ms / 60000)}m` : `${Math.ceil(ms / 1000)}s`;

/* ---------------- client ---------------- */
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
client.once('ready', async () => {
  console.log('Cizzle online as ' + client.user.tag);
  for (const g of (await pool.query("SELECT * FROM giveaways WHERE status='open'")).rows) armGiveaway(g);
});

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
    if (flush && straight) return 8;
    if (c[0] === 4) return 7;
    if (c[0] === 3 && c[1] === 2) return 6;
    if (flush) return 5;
    if (straight) return 4;
    if (c[0] === 3) return 3;
    if (c[0] === 2 && c[1] === 2) return 2;
    if (c[0] === 2) return 1;
    return 0;
  };
  const NAME = ['HIGH CARD','PAIR','TWO PAIR','THREE OF A KIND','STRAIGHT','FLUSH','FULL HOUSE','FOUR OF A KIND','STRAIGHT FLUSH'];
  const p = hand(), d = hand();
  const pr = rank(p), dr = rank(d);
  const won = pr > dr;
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
  const roll = ri(1, 100);
  const won = roll === number;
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
    .setDescription(`${BAR}\n\n${survive ? 'The hammer falls on an empty chamber.' : 'The hammer falls on the round.'}\n\n` +
      `${survive ? `+${money(a * 5)}` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
}

async function gBlackjack(it, uid, a) {
  if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
  await logBet(uid, a);
  const draw = () => { const n = ri(1, 13); return n === 1 ? 11 : n > 10 ? 10 : n; };
  const tot = h => { let t = h.reduce((x, y) => x + y, 0); while (t > 21 && h.includes(11)) { h[h.indexOf(11)] = 1; t = h.reduce((x, y) => x + y, 0); } return t; };
  const st = { uid, bet: a, p: [draw(), draw()], d: [draw(), draw()], over: false };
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
      if (tot(st.p) > 21) {
        col.stop();
        return b.update({ embeds: [view(false).setColor(C.red)
          .setDescription(view(false).data.description + `\n**BUST**  −${money(a)}`)], components: [] });
      }
      return b.update({ embeds: [view(true)] });
    }
    col.stop();
    while (tot(st.d) < 17) st.d.push(draw());
    const p = tot(st.p), d = tot(st.d);
    let col2 = C.red, line = `**DEALER WINS**  −${money(a)}`;
    if (d > 21 || p > d) { await addWallet(uid, a * 2); await logWin(uid); col2 = C.green; line = `**YOU WIN**  +${money(a)}`; }
    else if (p === d) { await addWallet(uid, a); col2 = C.dark; line = '**PUSH**  stake returned'; }
    return b.update({ embeds: [view(false).setColor(col2)
      .setDescription(view(false).data.description + '\n' + line)], components: [] });
  });
}

/* ---------------- commands ---------------- */
client.on('interactionCreate', async it => {
  if (it.isButton() && it.customId.startsWith('cs:')) {
    const g = it.customId.slice(3);
    const STAKE = 100;
    await it.deferReply();
    const uid = it.user.id;
    if (g === 'slots') return gSlots(it, uid, STAKE);
    if (g === 'blackjack') return gBlackjack(it, uid, STAKE);
    if (g === 'poker') return gPoker(it, uid, STAKE);
    if (g === 'rr') return gRoulette(it, uid, STAKE);
    if (g === 'lottery') return gLottery(it, uid, STAKE, ri(1, 100));
    return;
  }

  if (!it.isChatInputCommand()) return;
  const uid = it.user.id;
  const a = it.options.getInteger('amount');
  try {
    switch (it.commandName) {

      case 'guide': return it.reply({ embeds: [new EmbedBuilder().setColor(C.blue)
        .setTitle('▸  GUIDE')
        .setDescription(`${BAR}\n**MONEY**\n\`/balance\` \`/bank\` \`/daily\` \`/weekly\` \`/monthly\` \`/work\`\n\n` +
          `**GAMES**\n\`/slots\` \`/blackjack\` \`/poker\` \`/lottery\` \`/russianroulette\`\n\n` +
          `**OTHER**\n\`/steal\` \`/giveaway\` \`/leaderboard\` \`/vip\` \`/casino\`\n${BAR}\n` +
          `Bank is safe from games and theft.\nSteal works 20% of the time, up to 15% of a wallet.\nVIP gets 4× daily and \`/monthly\`.`)
        .setFooter({ text: 'Min bet 10' })] });

      case 'casino': {
        await it.deferReply();
        const u = await getUser(uid);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
          .setAuthor({ name: it.user.username, iconURL: it.user.displayAvatarURL() })
          .setTitle('▸  THE FLOOR')
          .setDescription(`${BAR}\n**WALLET**  ${money(u.wallet)}\n**BANK**  ${money(u.bank)}\n\n` +
            `🎰  **Slots**  \`/slots\`\n🃏  **Blackjack**  \`/blackjack\`\n` +
            `♠️  **Poker**  \`/poker\`\n🔢  **Lottery**  \`/lottery\`\n` +
            `🔫  **Russian Roulette**  \`/russianroulette\`\n${BAR}\n` +
            `Buttons below stake **100**.`)
          .setFooter({ text: 'House edge is real. Bank it while you are ahead.' })],
          components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('cs:slots').setLabel('SLOTS').setEmoji('🎰').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:blackjack').setLabel('BLACKJACK').setEmoji('🃏').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:poker').setLabel('POKER').setEmoji('♠️').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:lottery').setLabel('LOTTERY').setEmoji('🔢').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('cs:rr').setLabel('ROULETTE').setEmoji('🔫').setStyle(ButtonStyle.Danger))] });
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
        const w = 86400000 - (Date.now() - Number(u.last_daily));
        if (w > 0) return it.editReply({ embeds: [err(`Already claimed. ${fmtDur(w)} left.`)] });
        const vip = await isVip(it.member);
        const amt = vip ? 4000 : 1000;
        await pool.query('UPDATE players SET last_daily=$1 WHERE id=$2', [Date.now(), uid]);
        await addWallet(uid, amt);
        return it.editReply({ embeds: [ok(vip ? 'Daily claimed — VIP ×4.' : 'Daily claimed.').setDescription(`+${money(amt)}`)] });
      }

      case 'weekly': {
        await it.deferReply();
        const u = await getUser(uid);
        const w = 604800000 - (Date.now() - Number(u.last_weekly));
        if (w > 0) return it.editReply({ embeds: [err(`Already claimed. ${fmtDur(w)} left.`)] });
        await pool.query('UPDATE players SET last_weekly=$1 WHERE id=$2', [Date.now(), uid]);
        await addWallet(uid, 7500);
        return it.editReply({ embeds: [ok('Weekly claimed.').setDescription(`+${money(7500)}`)] });
      }

      case 'monthly': {
        await it.deferReply();
        if (!(await isVip(it.member))) return it.editReply({ embeds: [err('VIP only.')] });
        const u = await getUser(uid);
        const w = 2592000000 - (Date.now() - Number(u.last_monthly));
        if (w > 0) return it.editReply({ embeds: [err(`Already claimed. ${fmtDur(w)} left.`)] });
        await pool.query('UPDATE players SET last_monthly=$1 WHERE id=$2', [Date.now(), uid]);
        await addWallet(uid, 30000);
        return it.editReply({ embeds: [ok('Monthly claimed.').setDescription(`+${money(30000)}`)] });
      }

      case 'work': {
        await it.deferReply();
        const u = await getUser(uid);
        const w = 3600000 - (Date.now() - Number(u.last_work));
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
          .setDescription(vip
            ? `${BAR}\n4× daily bonus\nAccess to \`/monthly\`\n${BAR}`
            : `${BAR}\nNo VIP role found.\nAsk an admin for the VIP role.\n${BAR}`)] });
      }

      case 'steal': {
        await it.deferReply();
        const target = it.options.getUser('user');
        if (target.id === uid) return it.editReply({ embeds: [err('You cannot rob yourself.')] });
        if (target.bot) return it.editReply({ embeds: [err('Bots have no pockets.')] });
        const me = await getUser(uid);
        const w = 900000 - (Date.now() - Number(me.last_steal));
        if (w > 0) return it.editReply({ embeds: [err(`Still hiding. ${fmtDur(w)} left.`)] });
        const t = await getUser(target.id);
        if (Number(t.wallet) < 100) return it.editReply({ embeds: [err(`${target.username} is broke.`)] });
        await pool.query('UPDATE players SET last_steal=$1 WHERE id=$2', [Date.now(), uid]);

        if (Math.random() > 0.2) {
          return it.editReply({ embeds: [new EmbedBuilder().setColor(C.red).setTitle('✖  CAUGHT')
            .setDescription(`${BAR}\n${target.username} caught you.\n\nWallet ${money(me.wallet)}\n${BAR}`)] });
        }
        const cut = Math.max(1, Math.floor(Number(t.wallet) * (Math.random() * 0.15)));
        await pool.query('UPDATE players SET wallet=GREATEST(wallet-$1,0) WHERE id=$2', [cut, target.id]);
        await addWallet(uid, cut);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.green).setTitle('✔  CLEAN GETAWAY')
          .setDescription(`${BAR}\nTook ${money(cut)} from ${target.username}\n\nWallet ${money(await getUser(uid).then(x => x.wallet))}\n${BAR}`)] });
      }

      case 'leaderboard': {
        await it.deferReply();
        const rows = (await pool.query('SELECT id, wallet+bank AS net FROM players ORDER BY net DESC LIMIT 10')).rows;
        const m = ['🥇', '🥈', '🥉'];
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold).setTitle('▸  RICHEST')
          .setDescription(`${BAR}\n\n${rows.map((r, i) => `${m[i] || `**${i + 1}.**`}  <@${r.id}> — ${money(r.net)}`).join('\n')}\n\n${BAR}`)] });
      }

      case 'slots': await it.deferReply(); return gSlots(it, uid, a);
      case 'blackjack': await it.deferReply(); return gBlackjack(it, uid, a);
      case 'poker': await it.deferReply(); return gPoker(it, uid, a);
      case 'russianroulette': await it.deferReply(); return gRoulette(it, uid, a);
      case 'lottery': await it.deferReply(); return gLottery(it, uid, a, it.options.getInteger('number'));

      case 'giveaway': {
        await it.deferReply();
        const dur = parseDur(it.options.getString('duration'));
        const winners = parseInt(it.options.getString('winners').toLowerCase().replace('w', ''), 10);
        const amt = parseAmt(it.options.getString('amount'));
        if (!dur) return it.editReply({ embeds: [err('Bad duration. Use 30s, 5m or 1h.')] });
        if (!winners || winners < 1 || winners > 5) return it.editReply({ embeds: [err('Winners 1-5 (e.g. 3w).')] });
        if (!amt || amt > 100000) return it.editReply({ embeds: [err('Amount 1-100k (e.g. 2k).')] });
        if (dur > 3600000) return it.editReply({ embeds: [err('Max 1h.')] });
        const total = amt * winners;
        const u = await getUser(uid);
        const w = 86400000 - (Date.now() - Number(u.last_gw));
        if (w > 0) return it.editReply({ embeds: [err(`One per day. ${fmtDur(w)} left.`)] });
        if (!(await takeWallet(uid, total))) return it.editReply({ embeds: [err(`Need ${money(total)}.`)] });
        await pool.query('UPDATE players SET last_gw=$1 WHERE id=$2', [Date.now(), uid]);
        const ends = Date.now() + dur;
        const g = (await pool.query('INSERT INTO giveaways (host_id,channel_id,amount,winners,ends_at) VALUES ($1,$2,$3,$4,$5) RETURNING *',
          [uid, it.channelId, amt, winners, ends])).rows[0];
        await it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold).setTitle('🎉  GIVEAWAY')
          .setDescription(`${BAR}\n\n**PRIZE**\n${money(amt)} × ${winners}\n\n**ENDS**\nin ${fmtDur(dur)}\n\nRandom member, no entry.\n${BAR}`)
          .setFooter({ text: `Hosted by ${it.user.username}` })] });
        return armGiveaway({ ...g, ends_at: ends });
      }

      case 'admin': {
        if (uid !== ADMIN_ID) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const sub = it.options.getSubcommand();
        const t = it.options.getUser('user');
        if (sub === 'give') { const w = await addWallet(t.id, a); return it.editReply({ embeds: [ok(`Gave ${money(a)}. Now ${money(w)}.`)] }); }
        if (sub === 'take') { await pool.query('UPDATE players SET wallet=GREATEST(wallet-$1,0) WHERE id=$2', [a, t.id]); return it.editReply({ embeds: [ok(`Took ${money(a)}.`)] }); }
        if (sub === 'set') { await ensure(t.id); await pool.query('UPDATE players SET wallet=$1 WHERE id=$2', [a, t.id]); return it.editReply({ embeds: [ok(`Set to ${money(a)}.`)] }); }
        if (sub === 'reset') { await ensure(t.id); await pool.query('UPDATE players SET wallet=1000,bank=0,wagered=0,wins=0 WHERE id=$1', [t.id]); return it.editReply({ embeds: [ok('Reset.')] }); }
        return;
      }
    }
  } catch (e) { console.error(e); if (it.deferred) it.editReply({ embeds: [err('Error.')] }); }
});

/* ---------------- boot ---------------- */
(async () => {
  try { await init(); } catch (e) { console.error('DB:', e.message); }
  app.listen(process.env.PORT || 3000, () => console.log('HTTP up'));
  if (process.env.DISCORD_TOKEN) client.login(process.env.DISCORD_TOKEN).catch(e => console.error('Login:', e.message));
})();
