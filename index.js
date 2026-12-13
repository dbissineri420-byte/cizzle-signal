require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder,
        ButtonBuilder, ButtonStyle, REST, Routes, SlashCommandBuilder } = require('discord.js');

/* ---------- tiers & generator ---------- */
const TIERS = {
  STATIC:  { w: 5000, color: '#9aa4b2', value: 8,    str: [5, 18],    cla: [1, 20]  },
  ECHO:    { w: 2600, color: '#4ade80', value: 30,   str: [15, 35],   cla: [15, 40] },
  CARRIER: { w: 1400, color: '#3ddcff', value: 90,   str: [30, 60],   cla: [30, 60] },
  SURGE:   { w: 700,  color: '#ff4fa3', value: 260,  str: [55, 95],   cla: [50, 80] },
  GHOST:   { w: 250,  color: '#b45bff', value: 700,  str: [90, 140],  cla: [70, 99] },
  SUPREME: { w: 50,   color: '#f0d879', value: 2500, str: [190, 230], cla: [95, 99] },
};
const ADJ = ['HOLLOW','SALT','RUST','PALE','DEAD','GLASS','LOW','IRON','DIM','TORN','COLD','BLIND','NEON','ASH','VELVET','HUSHED','SPLIT','BURIED','WET','FLAT'];
const NOUN = ['CARRIER','ORACLE','RELAY','BEACON','WARDEN','CHOIR','ENGINE','VERSE','ANCHOR','LEDGER','SWITCH','HERALD','VESSEL','PILOT','SIREN','KEEPER','MAST','HOUND','PRIEST','LAMP'];
const FLAVOR = {
  STATIC: ['A dead relay still repeating its last order. Nobody came.','Low, flat, endless. Same three words for years.','Nothing on this band but carrier tone and dust.'],
  ECHO: ['An echo of something that used to matter.','It answers half a second late, every time.','A weather report for a decommissioned city.'],
  CARRIER: ['It holds a tone without effort. Others gather to rest.','Clean, patient, indifferent to being found.','The kind of broadcast that used to run the band.'],
  SURGE: ['It spikes when you get close, then drops.','An old emergency loop, still primed.','The signal bends everything near it out of shape.'],
  GHOST: ['Broadcasts tomorrow weather four days late. Always correct.','No origin. No power source.','Recorded on every receiver at once.'],
  SUPREME: ['The carrier everything else is a shadow of.','Every signal on the band is tuned to this one and does not know it.'],
};
const FIVE = [
  { n: 'CIZZLE CHAMP', s: '001', f: 0.0, str: 220, cla: 99 },
  { n: 'CIZZLE CINDER', s: '002', f: 66.6, str: 200, cla: 96 },
  { n: 'CIZZLE TIDE', s: '003', f: 311.4, str: 210, cla: 98 },
  { n: 'CIZZLE BASTION', s: '004', f: 808.0, str: 230, cla: 95 },
  { n: 'CIZZLE SQUALL', s: '005', f: 942.7, str: 190, cla: 99 },
];
const BANDS = {
  open:   { cost: 0,    cd: 20000, mult: {} },
  narrow: { cost: 250,  cd: 8000,  mult: { GHOST: 2, SUPREME: 2 } },
  deep:   { cost: 1200, cd: 8000,  mult: { SURGE: 1.6, GHOST: 3, SUPREME: 4 } },
  dead:   { cost: 5000, cd: 8000,  mult: { GHOST: 5, SUPREME: 8 }, risk: 0.15 },
};
const ri = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pk = a => a[Math.floor(Math.random() * a.length)];

function pickTier(mult = {}) {
  const w = {};
  for (const k in TIERS) w[k] = TIERS[k].w * (mult[k] || 1);
  let r = Math.random() * Object.values(w).reduce((a, b) => a + b, 0);
  for (const k in w) { r -= w[k]; if (r <= 0) return k; }
  return 'STATIC';
}
function makeSignal(mult) {
  const tier = pickTier(mult);
  if (tier === 'SUPREME') {
    const s = pk(FIVE);
    return { tier, name: s.n, serial: s.s, freq: s.f, strength: s.str + ri(0, 10), clarity: s.cla };
  }
  const pad = (tier === 'GHOST' || tier === 'SURGE') ? 3 : 4;
  return { tier, name: `${pk(ADJ)} ${pk(NOUN)}`, serial: String(ri(1, 10 ** pad - 1)).padStart(pad, '0'),
           freq: Number((Math.random() * 999).toFixed(1)), strength: ri(...TIERS[tier].str), clarity: ri(...TIERS[tier].cla) };
}

/* ---------- db ---------- */
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, coins BIGINT DEFAULT 500,
      last_daily BIGINT DEFAULT 0, last_work BIGINT DEFAULT 0, last_scan BIGINT DEFAULT 0);
    CREATE TABLE IF NOT EXISTS signals (id SERIAL PRIMARY KEY, owner_id TEXT NOT NULL, tier TEXT NOT NULL,
      name TEXT NOT NULL, serial TEXT NOT NULL, freq NUMERIC NOT NULL, strength INT NOT NULL,
      clarity INT NOT NULL, created BIGINT NOT NULL);
    CREATE TABLE IF NOT EXISTS trades (id SERIAL PRIMARY KEY, from_id TEXT, to_id TEXT,
      signal_id INT, status TEXT DEFAULT 'open');`);
}
const ensure = id => pool.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
async function getUser(id) { await ensure(id); return (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0]; }
async function addCoins(id, n) { await ensure(id); return Number((await pool.query('UPDATE users SET coins=coins+$1 WHERE id=$2 RETURNING coins', [n, id])).rows[0].coins); }
async function takeCoins(id, n) { const u = await getUser(id); if (Number(u.coins) < n) return false; await pool.query('UPDATE users SET coins=coins-$1 WHERE id=$2', [n, id]); return true; }

async function sigEmbed(row, footer) {
  const t = TIERS[row.tier];
  const dupes = Number((await pool.query('SELECT COUNT(*) FROM signals WHERE name=$1 AND serial=$2', [row.name, row.serial])).rows[0].count);
  return new EmbedBuilder().setColor(t.color).setTitle(`${row.name}-${row.serial}`)
    .setDescription(pk(FLAVOR[row.tier]))
    .addFields({ name: 'TIER', value: `**${row.tier}**`, inline: true }, { name: 'FREQ', value: Number(row.freq).toFixed(1), inline: true },
      { name: 'STRENGTH', value: String(row.strength), inline: true }, { name: 'CLARITY', value: String(row.clarity), inline: true },
      { name: 'VALUE', value: `🪙 ${t.value}`, inline: true })
    .setFooter({ text: footer || `${dupes} logged on this exact signal` });
}

/* ---------- web ---------- */
const app = express();
app.get('/', (_, r) => r.send('Cizzle Signal is online.'));
app.get('/health', (_, r) => r.send('ok'));
app.get('/register', async (_, r) => {
  if (!process.env.DISCORD_TOKEN || !process.env.APP_ID) return r.send('Add DISCORD_TOKEN and APP_ID first.');
  const cmds = [
    new SlashCommandBuilder().setName('scan').setDescription('Sweep a band').addStringOption(o => o.setName('band').setDescription('Band').addChoices(
      { name: 'open (free)', value: 'open' }, { name: 'narrow (250)', value: 'narrow' },
      { name: 'deep (1200)', value: 'deep' }, { name: 'dead (5000, risky)', value: 'dead' })),
    new SlashCommandBuilder().setName('log').setDescription('Your signals').addIntegerOption(o => o.setName('page').setDescription('Page')),
    new SlashCommandBuilder().setName('signal').setDescription('Inspect').addIntegerOption(o => o.setName('id').setDescription('id').setRequired(true)),
    new SlashCommandBuilder().setName('sell').setDescription('Sell').addIntegerOption(o => o.setName('id').setDescription('id').setRequired(true)),
    new SlashCommandBuilder().setName('trade').setDescription('Offer a signal').addUserOption(o => o.setName('user').setDescription('who').setRequired(true)).addIntegerOption(o => o.setName('signal').setDescription('id').setRequired(true)),
    new SlashCommandBuilder().setName('battle').setDescription('Battle').addUserOption(o => o.setName('user').setDescription('who').setRequired(true)).addIntegerOption(o => o.setName('signal').setDescription('id').setRequired(true)),
    new SlashCommandBuilder().setName('balance').setDescription('Wallet'),
    new SlashCommandBuilder().setName('daily').setDescription('+250'),
    new SlashCommandBuilder().setName('work').setDescription('+30-99'),
    new SlashCommandBuilder().setName('leaderboard').setDescription('Top logs'),
  ].map(c => c.toJSON());
  try {
    const d = await new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN).put(Routes.applicationCommands(process.env.APP_ID), { body: cmds });
    r.send(`Registered ${d.length} commands.`);
  } catch (e) { r.send('Failed: ' + e.message); }
});

/* ---------- bot ---------- */
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const money = n => `🪙 ${Number(n).toLocaleString()}`;
client.once('ready', () => console.log('Cizzle Signal online'));

client.on('interactionCreate', async it => {
  if (!it.isChatInputCommand()) return;
  const u = it.user.id;
  try {
    if (it.commandName === 'scan') {
      await it.deferReply();
      const cfg = BANDS[it.options.getString('band') || 'open'];
      const user = await getUser(u);
      const wait = cfg.cd - (Date.now() - Number(user.last_scan));
      if (wait > 0) return it.editReply(`Receiver cooling — ${Math.ceil(wait / 1000)}s.`);
      if (cfg.cost && !(await takeCoins(u, cfg.cost))) return it.editReply(`That band costs ${money(cfg.cost)}.`);
      await pool.query('UPDATE users SET last_scan=$1 WHERE id=$2', [Date.now(), u]);
      if (cfg.risk && Math.random() < cfg.risk) return it.editReply({ embeds: [new EmbedBuilder().setColor('#3a3d44')
        .setTitle('DEAD BAND').setDescription('Flat band. Eight minutes of carrier tone and nothing.').setFooter({ text: `−${money(cfg.cost)}` })] });
      const s = makeSignal(cfg.mult);
      const ins = await pool.query('INSERT INTO signals (owner_id,tier,name,serial,freq,strength,clarity,created) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        [u, s.tier, s.name, s.serial, s.freq, s.strength, s.clarity, Date.now()]);
      const e = await sigEmbed(ins.rows[0]);
      if (s.tier === 'SUPREME') e.setAuthor({ text: '◈ SUPREME SIGNAL ◈' });
      return it.editReply({ embeds: [e] });
    }
    if (it.commandName === 'log') {
      await it.deferReply();
      const page = Math.max(1, it.options.getInteger('page') || 1);
      const total = Number((await pool.query('SELECT COUNT(*) FROM signals WHERE owner_id=$1', [u])).rows[0].count);
      if (!total) return it.editReply('Empty log. `/scan` starts it.');
      const rows = (await pool.query('SELECT * FROM signals WHERE owner_id=$1 ORDER BY id LIMIT 10 OFFSET $2', [u, (page - 1) * 10])).rows;
      return it.editReply({ embeds: [new EmbedBuilder().setColor('#7c4dff').setTitle('Your Log')
        .setDescription(rows.map(r => `\`${r.id}\` **${r.name}-${r.serial}** · ${r.tier}`).join('\n'))
        .setFooter({ text: `Page ${page} · ${total} signals` })] });
    }
    if (it.commandName === 'signal') {
      await it.deferReply();
      const r = (await pool.query('SELECT * FROM signals WHERE id=$1', [it.options.getInteger('id')])).rows[0];
      if (!r) return it.editReply('No such signal.');
      return it.editReply({ embeds: [await sigEmbed(r, r.owner_id === u ? 'Yours' : `Owner ${r.owner_id}`)] });
    }
    if (it.commandName === 'sell') {
      await it.deferReply();
      const r = (await pool.query('SELECT * FROM signals WHERE id=$1 AND owner_id=$2', [it.options.getInteger('id'), u])).rows[0];
      if (!r) return it.editReply('Not yours.');
      await pool.query('DELETE FROM signals WHERE id=$1', [r.id]);
      return it.editReply(`Sold **${r.name}-${r.serial}** for ${money(TIERS[r.tier].value)}. Balance ${money(await addCoins(u, TIERS[r.tier].value))}.`);
    }
    if (it.commandName === 'trade') {
      await it.deferReply();
      const target = it.options.getUser('user');
      const r = (await pool.query('SELECT * FROM signals WHERE id=$1 AND owner_id=$2', [it.options.getInteger('signal'), u])).rows[0];
      if (!r) return it.editReply('Not yours.');
      const t = await pool.query('INSERT INTO trades (from_id,to_id,signal_id) VALUES ($1,$2,$3) RETURNING id', [u, target.id, r.id]);
      return it.editReply({ content: `<@${target.id}> — <@${u}> offers **${r.name}-${r.serial}** (${r.tier}).`,
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`tr:${t.rows[0].id}:yes`).setLabel('Accept').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`tr:${t.rows[0].id}:no`).setLabel('Decline').setStyle(ButtonStyle.Danger))] });
    }
    if (it.commandName === 'battle') {
      await it.deferReply();
      const target = it.options.getUser('user');
      const mine = (await pool.query('SELECT * FROM signals WHERE id=$1 AND owner_id=$2', [it.options.getInteger('signal'), u])).rows[0];
      if (!mine) return it.editReply('Not yours.');
      const theirs = (await pool.query('SELECT * FROM signals WHERE owner_id=$1 ORDER BY strength DESC LIMIT 1', [target.id])).rows[0];
      if (!theirs) return it.editReply(`${target.username} has no signals.`);
      const sc = s => s.strength + s.clarity * 0.8 + Math.random() * 45;
      const won = sc(mine) > sc(theirs);
      await addCoins(won ? u : target.id, 150);
      await addCoins(won ? target.id : u, 40);
      return it.editReply({ embeds: [new EmbedBuilder().setColor(won ? '#4ade80' : '#ff5c5c')
        .setTitle(`${mine.name}-${mine.serial} vs ${theirs.name}-${theirs.serial}`)
        .setDescription(`**${mine.name}** STR ${mine.strength}\n**${theirs.name}** STR ${theirs.strength}`)
        .addFields({ name: 'RESULT', value: won ? `<@${u}> holds the band. +150` : `<@${target.id}> holds the band. +150` })] });
    }
    if (it.commandName === 'balance') {
      await it.deferReply();
      const user = await getUser(u);
      const n = Number((await pool.query('SELECT COUNT(*) FROM signals WHERE owner_id=$1', [u])).rows[0].count);
      return it.editReply({ embeds: [new EmbedBuilder().setColor('#3ddcff')
        .addFields({ name: 'Coins', value: money(user.coins), inline: true }, { name: 'Signals', value: String(n), inline: true })] });
    }
    if (it.commandName === 'daily') {
      await it.deferReply();
      const user = await getUser(u);
      const wait = 86400000 - (Date.now() - Number(user.last_daily));
      if (wait > 0) return it.editReply(`Already claimed — ${Math.ceil(wait / 60000)} min.`);
      await pool.query('UPDATE users SET last_daily=$1 WHERE id=$2', [Date.now(), u]);
      return it.editReply(`+250. Balance ${money(await addCoins(u, 250))}.`);
    }
    if (it.commandName === 'work') {
      await it.deferReply();
      const user = await getUser(u);
      const wait = 3600000 - (Date.now() - Number(user.last_work));
      if (wait > 0) return it.editReply(`Rest — ${Math.ceil(wait / 60000)} min.`);
      await pool.query('UPDATE users SET last_work=$1 WHERE id=$2', [Date.now(), u]);
      const pay = 30 + Math.floor(Math.random() * 70);
      return it.editReply(`+${pay}. Balance ${money(await addCoins(u, pay))}.`);
    }
    if (it.commandName === 'leaderboard') {
      await it.deferReply();
      const rows = (await pool.query(`SELECT owner_id, COUNT(*) n, SUM(CASE tier WHEN 'STATIC' THEN 8 WHEN 'ECHO' THEN 30
        WHEN 'CARRIER' THEN 90 WHEN 'SURGE' THEN 260 WHEN 'GHOST' THEN 700 ELSE 2500 END) v
        FROM signals GROUP BY owner_id ORDER BY v DESC LIMIT 10`)).rows;
      if (!rows.length) return it.editReply('Nobody has scanned yet.');
      return it.editReply({ embeds: [new EmbedBuilder().setColor('#f0d879').setTitle('Deepest Logs')
        .setDescription(rows.map((r, i) => `**${i + 1}.** <@${r.owner_id}> — ${r.n} signals`).join('\n'))] });
    }
  } catch (e) { console.error(e); if (it.deferred) it.editReply('Receiver error.'); }
});

client.on('interactionCreate', async it => {
  if (!it.isButton() || !it.customId.startsWith('tr:')) return;
  const [, id, action] = it.customId.split(':');
  const t = (await pool.query('SELECT * FROM trades WHERE id=$1', [id])).rows[0];
  if (!t || t.status !== 'open') return it.reply({ content: 'Trade closed.', ephemeral: true });
  if (it.user.id !== t.to_id) return it.reply({ content: 'Not your trade.', ephemeral: true });
  if (action === 'no') { await pool.query('UPDATE trades SET status=$1 WHERE id=$2', ['declined', id]); return it.update({ content: 'Declined.', components: [] }); }
  const sig = (await pool.query('SELECT * FROM signals WHERE id=$1 AND owner_id=$2', [t.signal_id, t.from_id])).rows[0];
  if (!sig) return it.update({ content: 'Gone.', components: [] });
  await pool.query('UPDATE signals SET owner_id=$1 WHERE id=$2', [t.to_id, t.signal_id]);
  await pool.query('UPDATE trades SET status=$1 WHERE id=$2', ['done', id]);
  return it.update({ content: `Accepted — **${sig.name}-${sig.serial}** is yours.`, components: [] });
});

(async () => {
  try { await init(); } catch (e) { console.error('DB:', e.message); }
  app.listen(process.env.PORT || 3000, () => console.log('HTTP up'));
  if (process.env.DISCORD_TOKEN) client.login(process.env.DISCORD_TOKEN).catch(e => console.error('Login:', e.message));
  else console.log('No token yet — HTTP only.');
})();
