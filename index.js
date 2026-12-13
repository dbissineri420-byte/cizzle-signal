require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder,
        ButtonBuilder, ButtonStyle, REST, Routes, SlashCommandBuilder,
        PermissionFlagsBits } = require('discord.js');

const ADMIN_ID = '899275599607136328';
const C = { gold: 0xF5C542, green: 0x3BA55D, red: 0xED4245, blue: 0x5865F2,
            purple: 0x9B59B6, cyan: 0x00D9FF, dark: 0x23252B };
const BAR = '━━━━━━━━━━━━━━━━━━';
const money = n => `🪙 **${Number(n).toLocaleString()}**`;
const ri = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pk = a => a[Math.floor(Math.random() * a.length)];

const sheet = (title, color) => new EmbedBuilder().setColor(color).setTitle(title);
const err = t => sheet(`✖  ${t}`, C.red);
const ok = t => sheet(`✔  ${t}`, C.green);

/* ---------------- db ---------------- */
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
async function init() {
  await pool.query(`
    DROP TABLE IF EXISTS signals; DROP TABLE IF EXISTS trades; DROP TABLE IF EXISTS users;
    DROP TABLE IF EXISTS giveaways;
    CREATE TABLE users (id TEXT PRIMARY KEY, wallet BIGINT DEFAULT 1000, bank BIGINT DEFAULT 0,
      last_daily BIGINT DEFAULT 0, last_work BIGINT DEFAULT 0, last_gw BIGINT DEFAULT 0,
      wagered BIGINT DEFAULT 0, wins INT DEFAULT 0);
    CREATE TABLE giveaways (id SERIAL PRIMARY KEY, host_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      amount BIGINT NOT NULL, winners INT NOT NULL, ends_at BIGINT NOT NULL, status TEXT DEFAULT 'open');`);
}
const ensure = id => pool.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
async function getUser(id) { await ensure(id); return (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0]; }
async function addWallet(id, n) { await ensure(id); return Number((await pool.query('UPDATE users SET wallet=wallet+$1 WHERE id=$2 RETURNING wallet', [n, id])).rows[0].wallet); }
async function takeWallet(id, n) {
  const u = await getUser(id);
  if (Number(u.wallet) < n) return false;
  await pool.query('UPDATE users SET wallet=wallet-$1 WHERE id=$2', [n, id]);
  return true;
}
const logBet = (id, n) => pool.query('UPDATE users SET wagered=wagered+$1 WHERE id=$2', [n, id]);
const logWin = id => pool.query('UPDATE users SET wins=wins+1 WHERE id=$1', [id]);

/* ---------------- web ---------------- */
const app = express();
app.get('/', (_, r) => r.send('Cizzle is online.'));
app.get('/health', (_, r) => r.send('ok'));

app.get('/register', async (_, r) => {
  if (!process.env.DISCORD_TOKEN || !process.env.APP_ID) return r.send('Missing token or app id.');
  const bet = (c, d) => c.addIntegerOption(o => o.setName('amount').setDescription(d).setRequired(true).setMinValue(10));
  const cmds = [
    new SlashCommandBuilder().setName('help').setDescription('Command list'),
    new SlashCommandBuilder().setName('balance').setDescription('Your wallet and bank'),
    new SlashCommandBuilder().setName('leaderboard').setDescription('Richest players'),
    new SlashCommandBuilder().setName('daily').setDescription('Daily stipend'),
    new SlashCommandBuilder().setName('work').setDescription('Hourly shift'),
    new SlashCommandBuilder().setName('bank').setDescription('Move funds')
      .addStringOption(o => o.setName('action').setDescription('Deposit or withdraw').setRequired(true)
        .addChoices({ name: 'deposit', value: 'dep' }, { name: 'withdraw', value: 'wd' }))
      .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(1)),
    bet(new SlashCommandBuilder().setName('coinflip').setDescription('Double or nothing'), 'Stake')
      .addStringOption(o => o.setName('side').setDescription('Your call').setRequired(true)
        .addChoices({ name: 'heads', value: 'h' }, { name: 'tails', value: 't' })),
    bet(new SlashCommandBuilder().setName('dice').setDescription('Roll over or under'), 'Stake')
      .addIntegerOption(o => o.setName('target').setDescription('1-99').setRequired(true).setMinValue(1).setMaxValue(99))
      .addStringOption(o => o.setName('dir').setDescription('Direction').setRequired(true)
        .addChoices({ name: 'over', value: 'o' }, { name: 'under', value: 'u' })),
    bet(new SlashCommandBuilder().setName('slots').setDescription('Spin the reels'), 'Stake'),
    bet(new SlashCommandBuilder().setName('roulette').setDescription('Spin the wheel'), 'Stake')
      .addStringOption(o => o.setName('bet').setDescription('red, black, green or a number').setRequired(true)),
    bet(new SlashCommandBuilder().setName('blackjack').setDescription('Beat the dealer'), 'Stake'),
    bet(new SlashCommandBuilder().setName('mines').setDescription('Cash out before a mine'), 'Stake'),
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
      .addSubcommand(s => s.setName('reset').setDescription('Reset to starting balance')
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
  const mm = /^(\d+(?:\.\d+)?)m$/.exec(t);
  if (mm) return Math.floor(parseFloat(mm[1]) * 1e6);
  return /^\d+$/.test(t) ? Number(t) : null;
}
const fmtDur = ms => ms >= 3600000 ? `${ms / 3600000}h` : ms >= 60000 ? `${ms / 60000}m` : `${ms / 1000}s`;

/* ---------------- client ---------------- */
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
client.once('ready', async () => {
  console.log('Cizzle online as ' + client.user.tag);
  const rows = (await pool.query("SELECT * FROM giveaways WHERE status='open'")).rows;
  for (const g of rows) armGiveaway(g);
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
  const pool_ = members.filter(m => !m.user.bot).map(m => m);
  if (!pool_.length) return chan.send('Giveaway ended — no eligible members.');
  const picked = [];
  const copy = [...pool_];
  for (let i = 0; i < Math.min(g.winners, copy.length); i++) {
    picked.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
  }
  for (const p of picked) await addWallet(p.id, Number(g.amount));
  chan.send({ embeds: [new EmbedBuilder().setColor(C.gold)
    .setTitle('🎉  GIVEAWAY CLOSED')
    .setDescription(`${BAR}\n\n${picked.map(p => `<@${p.id}>`).join('  ·  ')}\n\n${money(g.amount)} each\n${BAR}`)
    .setFooter({ text: `Hosted by ${g.host_id}` })] });
}

/* ---------------- commands ---------------- */
client.on('interactionCreate', async it => {
  if (!it.isChatInputCommand()) return;
  const uid = it.user.id;
  const a = it.options.getInteger('amount');
  try {
    switch (it.commandName) {

      case 'help': return it.reply({ embeds: [new EmbedBuilder().setColor(C.blue)
        .setTitle('▸  CIZZLE')
        .setDescription(`${BAR}\n**ECONOMY**\n\`/balance\` \`/bank\` \`/daily\` \`/work\`\n\n` +
          `**CASINO**\n\`/coinflip\` \`/dice\` \`/slots\`\n\`/roulette\` \`/blackjack\` \`/mines\`\n\n` +
          `**SOCIAL**\n\`/giveaway\` \`/leaderboard\`\n${BAR}`)
        .setFooter({ text: 'Bank is safe from bets · min bet 10' })] });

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
          await pool.query('UPDATE users SET bank=bank+$1 WHERE id=$2', [a, uid]);
          return it.editReply({ embeds: [ok(`Deposited ${money(a)}.`)] });
        }
        if (Number(u.bank) < a) return it.editReply({ embeds: [err('Not enough in bank.')] });
        await pool.query('UPDATE users SET bank=bank-$1 WHERE id=$2', [a, uid]);
        await addWallet(uid, a);
        return it.editReply({ embeds: [ok(`Withdrew ${money(a)}.`)] });
      }

      case 'daily': {
        await it.deferReply();
        const u = await getUser(uid);
        const w = 86400000 - (Date.now() - Number(u.last_daily));
        if (w > 0) return it.editReply({ embeds: [err(`Already claimed. ${fmtDur(w)} left.`)] });
        await pool.query('UPDATE users SET last_daily=$1 WHERE id=$2', [Date.now(), uid]);
        return it.editReply({ embeds: [ok('Daily claimed.').setDescription(`+${money(1000)}`) ] });
      }

      case 'work': {
        await it.deferReply();
        const u = await getUser(uid);
        const w = 3600000 - (Date.now() - Number(u.last_work));
        if (w > 0) return it.editReply({ embeds: [err(`Shift over. ${fmtDur(w)} left.`)] });
        await pool.query('UPDATE users SET last_work=$1 WHERE id=$2', [Date.now(), uid]);
        const pay = ri(150, 400);
        await addWallet(uid, pay);
        return it.editReply({ embeds: [ok('Shift complete.').setDescription(`+${money(pay)}`)] });
      }

      case 'leaderboard': {
        await it.deferReply();
        const rows = (await pool.query('SELECT id, wallet+bank AS net, wins FROM users ORDER BY net DESC LIMIT 10')).rows;
        const medals = ['🥇', '🥈', '🥉'];
        return it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
          .setTitle('▸  RICHEST')
          .setDescription(BAR + '\n\n' + rows.map((r, i) =>
            `${medals[i] || `**${i + 1}.**`}  <@${r.id}> — ${money(r.net)}`).join('\n') + `\n\n${BAR}`)] });
      }

      case 'coinflip': {
        await it.deferReply();
        if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
        await logBet(uid, a);
        const res = Math.random() < 0.5 ? 'h' : 't';
        const won = res === it.options.getString('side');
        if (won) { await addWallet(uid, a * 2); await logWin(uid); }
        const u = await getUser(uid);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(won ? C.green : C.red)
          .setTitle(won ? '✔  WIN' : '✖  LOSS')
          .setDescription(`${BAR}\nLanded **${res === 'h' ? 'heads' : 'tails'}**\n` +
            `${won ? `+${money(a)}` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
      }

      case 'dice': {
        await it.deferReply();
        const target = it.options.getInteger('target');
        const dir = it.options.getString('dir');
        if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
        await logBet(uid, a);
        const roll = ri(1, 100);
        const won = dir === 'o' ? roll > target : roll < target;
        if (won) { await addWallet(uid, a * 2); await logWin(uid); }
        const u = await getUser(uid);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(won ? C.green : C.red)
          .setTitle(won ? '✔  WIN' : '✖  LOSS')
          .setDescription(`${BAR}\nRolled **${roll}** — needed ${dir === 'o' ? 'over' : 'under'} ${target}\n` +
            `${won ? `+${money(a)}` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
      }

      case 'slots': {
        await it.deferReply();
        if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
        await logBet(uid, a);
        const sym = [['🍒', 40], ['🍋', 28], ['🔔', 18], ['💎', 10], ['7️⃣', 4]];
        const spin = () => { let r = Math.random() * 100; for (const [s, w] of sym) { r -= w; if (r <= 0) return s; } return '🍒'; };
        const reels = [spin(), spin(), spin()];
        let mult = 0;
        if (reels[0] === reels[1] && reels[1] === reels[2]) {
          mult = { '🍒': 3, '🍋': 4, '🔔': 8, '💎': 20, '7️⃣': 50 }[reels[0]];
        } else if (reels.filter(r => r === '🍒').length === 2) mult = 1.5;
        const payout = Math.floor(a * mult);
        if (payout) { await addWallet(uid, payout); if (mult >= 3) await logWin(uid); }
        const u = await getUser(uid);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(payout ? C.green : C.red)
          .setTitle(payout ? '✔  WIN' : '✖  LOSS')
          .setDescription(`${BAR}\n\n## ${reels.join('  ')}\n\n` +
            `${payout ? `+${money(payout)}  (×${mult})` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
      }

      case 'roulette': {
        await it.deferReply();
        const bet = it.options.getString('bet').toLowerCase();
        const valid = ['red', 'black', 'green'].includes(bet) || (/^\d+$/.test(bet) && +bet <= 36);
        if (!valid) return it.editReply({ embeds: [err('Bet red, black, green or 0-36.')] });
        if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
        await logBet(uid, a);
        const n = ri(0, 36);
        const color = n === 0 ? 'green' : n % 2 === 0 ? 'black' : 'red';
        let mult = 0;
        if (bet === color) mult = color === 'green' ? 14 : 2;
        else if (/^\d+$/.test(bet) && Number(bet) === n) mult = 36;
        const payout = Math.floor(a * mult);
        if (payout) { await addWallet(uid, payout); await logWin(uid); }
        const u = await getUser(uid);
        return it.editReply({ embeds: [new EmbedBuilder().setColor(payout ? C.green : C.red)
          .setTitle(payout ? '✔  WIN' : '✖  LOSS')
          .setDescription(`${BAR}\nBall landed **${n} ${color === 'green' ? '🟢' : color === 'red' ? '🔴' : '⚫'}**\n` +
            `${payout ? `+${money(payout)}  (×${mult})` : `−${money(a)}`}\n\nWallet ${money(u.wallet)}\n${BAR}`)] });
      }

      case 'blackjack': return startBJ(it, a);

      case 'mines': {
        await it.deferReply();
        if (!(await takeWallet(uid, a))) return it.editReply({ embeds: [err('Not enough coins.')] });
        await logBet(uid, a);
        const mines = new Set();
        while (mines.size < 4) mines.add(ri(0, 11));
        const st = { bet: a, mines: [...mines], safe: [], over: false, uid };
        const grid = () => {
          const rows = [];
          for (let r = 0; r < 3; r++) rows.push(new ActionRowBuilder().addComponents(
            ...[0, 1, 2, 3].map(c => {
              const i = r * 4 + c;
              if (st.over) return new ButtonBuilder().setCustomId(`m${i}`).setLabel(st.mines.includes(i) ? '💥' : '💎')
                .setStyle(st.mines.includes(i) ? ButtonStyle.Danger : ButtonStyle.Secondary).setDisabled(true);
              if (st.safe.includes(i)) return new ButtonBuilder().setCustomId(`m${i}`).setLabel('💎').setStyle(ButtonStyle.Success).setDisabled(true);
              return new ButtonBuilder().setCustomId(`m${i}`).setLabel('▢').setStyle(ButtonStyle.Secondary);
            })));
          rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('cash')
            .setLabel(`CASH OUT ${Math.floor(st.bet * Math.pow(1.4, st.safe.length)).toLocaleString()}`)
            .setStyle(ButtonStyle.Primary).setDisabled(st.over)));
          return rows;
        };
        await it.editReply({ embeds: [new EmbedBuilder().setColor(C.purple)
          .setTitle('▸  MINES').setDescription(`${BAR}\n4 mines. Pick tiles.\n${BAR}`)], components: grid() });
        const msg = await it.fetchReply();
        const col = msg.createMessageComponentCollector({ time: 90000 });
        col.on('collect', async b => {
          if (b.user.id !== uid) return b.reply({ content: 'Not your game.', ephemeral: true });
          if (b.customId === 'cash') {
            const p = Math.floor(st.bet * Math.pow(1.4, st.safe.length));
            st.over = true; col.stop(); await addWallet(uid, p);
            return b.update({ embeds: [new EmbedBuilder().setColor(C.green).setTitle('✔  CASHED OUT')
              .setDescription(`${BAR}\n+${money(p)}\n${BAR}`)], components: grid() });
          }
          const i = Number(b.customId.slice(1));
          if (st.mines.includes(i)) {
            st.over = true; col.stop();
            return b.update({ embeds: [new EmbedBuilder().setColor(C.red).setTitle('✖  MINE')
              .setDescription(`${BAR}\n−${money(st.bet)}\n${BAR}`)], components: grid() });
          }
          st.safe.push(i);
          if (st.safe.length === 8) {
            st.over = true; col.stop();
            const p = Math.floor(st.bet * Math.pow(1.4, 8));
            await addWallet(uid, p);
            return b.update({ embeds: [new EmbedBuilder().setColor(C.green).setTitle('✔  PERFECT')
              .setDescription(`${BAR}\n+${money(p)}\n${BAR}`)], components: grid() });
          }
          await b.update({ components: grid() });
        });
        return;
      }

      case 'giveaway': {
        await it.deferReply();
        const dur = parseDur(it.options.getString('duration'));
        const winRaw = it.options.getString('winners').toLowerCase().replace('w', '');
        const amt = parseAmt(it.options.getString('amount'));
        const winners = parseInt(winRaw, 10);
        if (!dur) return it.editReply({ embeds: [err('Bad duration. Use 30s, 5m or 1h.')] });
        if (!winners || winners < 1 || winners > 5) return it.editReply({ embeds: [err('Winners must be 1-5 (e.g. 3w).')] });
        if (!amt || amt < 1) return it.editReply({ embeds: [err('Bad amount. Use 2k or 500.')] });
        if (amt > 100000) return it.editReply({ embeds: [err('Max 100k per winner.')] });
        if (dur > 3600000) return it.editReply({ embeds: [err('Max duration 1h.')] });
        const total = amt * winners;
        const u = await getUser(uid);
        const wait = 86400000 - (Date.now() - Number(u.last_gw));
        if (wait > 0) return it.editReply({ embeds: [err(`One giveaway per day. ${fmtDur(wait)} left.`)] });
        if (!(await takeWallet(uid, total))) return it.editReply({ embeds: [err(`Need ${money(total)} for ${winners}× ${money(amt)}.`)] });
        await pool.query('UPDATE users SET last_gw=$1 WHERE id=$2', [Date.now(), uid]);
        const ends = Date.now() + dur;
        const g = (await pool.query('INSERT INTO giveaways (host_id,channel_id,amount,winners,ends_at) VALUES ($1,$2,$3,$4,$5) RETURNING *',
          [uid, it.channelId, amt, winners, ends])).rows[0];
        const msg = await it.editReply({ embeds: [new EmbedBuilder().setColor(C.gold)
          .setTitle('🎉  GIVEAWAY')
          .setDescription(`${BAR}\n\n**PRIZE**\n${money(amt)} × ${winners}\n\n**ENDS**\n<#${it.channelId}> in ${fmtDur(dur)}\n\n` +
            `Random member. No entry needed.\n${BAR}`)
          .setFooter({ text: `Hosted by ${it.user.username}` })] });
        armGiveaway({ ...g, ends_at: ends });
        return;
      }

      case 'admin': {
        if (uid !== ADMIN_ID) return it.reply({ embeds: [err('Admin only.')], ephemeral: true });
        await it.deferReply({ ephemeral: true });
        const sub = it.options.getSubcommand();
        const target = it.options.getUser('user');
        if (sub === 'give') { const w = await addWallet(target.id, a); return it.editReply({ embeds: [ok(`Gave ${money(a)}. Wallet ${money(w)}.`)] }); }
        if (sub === 'take') { await pool.query('UPDATE users SET wallet=GREATEST(wallet-$1,0) WHERE id=$2', [a, target.id]); return it.editReply({ embeds: [ok(`Took ${money(a)}.`)] }); }
        if (sub === 'set') { await ensure(target.id); await pool.query('UPDATE users SET wallet=$1 WHERE id=$2', [a, target.id]); return it.editReply({ embeds: [ok(`Set to ${money(a)}.`)] }); }
        if (sub === 'reset') { await ensure(target.id); await pool.query('UPDATE users SET wallet=1000, bank=0, wagered=0, wins=0 WHERE id=$1', [target.id]); return it.editReply({ embeds: [ok('Reset.')] }); }
        return;
      }
    }
  } catch (e) { console.error(e); if (it.deferred) it.editReply({ embeds: [err('Error.')] }); }
});

/* ---------------- blackjack ---------------- */
const BJS = new Map();
const draw = () => { const n = ri(1, 13); return n === 1 ? 11 : n > 10 ? 10 : n; };
const tot = h => { let t = h.reduce((a, b) => a + b, 0); while (t > 21 && h.includes(11)) { h[h.indexOf(11)] = 1; t = h.reduce((a, b) => a + b, 0); } return t; };

async function startBJ(it, bet) {
  await it.deferReply();
  const uid = it.user.id;
  if (!(await takeWallet(uid, bet))) return it.editReply({ embeds: [err('Not enough coins.')] });
  await logBet(uid, bet);
  const st = { uid, bet, p: [draw(), draw()], d: [draw(), draw()], over: false };
  BJS.set(uid, st);
  const view = (hide) => new EmbedBuilder().setColor(C.purple).setTitle('▸  BLACKJACK')
    .setDescription(`${BAR}\n**DEALER**  ${hide ? `${st.d[0]} ▢` : st.d.join(' ')}  (${hide ? '?' : tot(st.d)})\n\n` +
      `**YOU**  ${st.p.join(' ')}  (${tot(st.p)})\n\nStake ${money(bet)}\n${BAR}`);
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
      if (tot(st.p) > 21) { st.over = true; col.stop(); return b.update({ embeds: [view(false).setColor(C.red)
        .setDescription(view(false).data.description + '\n**BUST**')], components: [] }); }
      return b.update({ embeds: [view(true)] });
    }
    col.stop(); st.over = true;
    while (tot(st.d) < 17) st.d.push(draw());
    const p = tot(st.p), d = tot(st.d);
    let out;
    if (d > 21 || p > d) { await addWallet(uid, bet * 2); await logWin(uid); out = [C.green, '✔  YOU WIN', `+${money(bet)}`]; }
    else if (p === d) { await addWallet(uid, bet); out = [C.dark, '—  PUSH', 'Stake returned']; }
    else out = [C.red, '✖  DEALER WINS', `−${money(bet)}`];
    return b.update({ embeds: [view(false).setColor(out[0]).setDescription(view(false).data.description + `\n**${out[1]}**  ${out[2]}`)], components: [] });
  });
}

/* ---------------- boot ---------------- */
(async () => {
  try { await init(); } catch (e) { console.error('DB:', e.message); }
  app.listen(process.env.PORT || 3000, () => console.log('HTTP up'));
  if (process.env.DISCORD_TOKEN) client.login(process.env.DISCORD_TOKEN).catch(e => console.error('Login:', e.message));
})();
