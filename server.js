'use strict';

/* ============================================================
   谁是卧底 · 单房间服务端
   仿 IDrawYouDuess：无房间号，填昵称直接进场，单人自动补 3 AI
   ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const BOT_COUNT = 3;
const DEAL_TIME = 30, SPEAK_TIME = 60, VOTE_TIME = 45, RESULT_TIME = 7;
// AI 发言节奏：每个 AI 开口前等待的毫秒区间（测试可用环境变量缩短）
const AI_SAY_MIN = Number(process.env.AI_SAY_MIN || 3500);
const AI_SAY_MAX = Number(process.env.AI_SAY_MAX || 9000);

/* ---------- 静态文件 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};
function serveStatic(req, res, url) {
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(__dirname, url));
  if (file.indexOf(__dirname) !== 0) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('403 Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found: ' + url);
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  let parsed;
  try { parsed = new URL(req.url, 'http://localhost'); } catch (_) { return serveStatic(req, res, '/'); }
  const url = parsed.pathname;

  if (url === '/events') return handleEvents(req, res, parsed);
  if (url.indexOf('/api/') === 0) return handleApi(req, res, url.slice(5));

  serveStatic(req, res, decodeURIComponent(url));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('WhoUndercover running -> http://localhost:' + PORT);
});

/* ---------- 常量 ---------- */
const PAIRS = [
  ['牙刷','梳子'],['橘子','橙子'],['包子','饺子'],['牛奶','豆浆'],
  ['薯条','薯片'],['洗发水','沐浴露'],['面包','蛋糕'],['口红','唇膏'],
  ['雨伞','遮阳伞'],['火锅','麻辣烫'],['可乐','雪碧'],['蝴蝶','蜜蜂'],
  ['电梯','扶梯'],['电话','手机'],['枕头','抱枕'],['眼镜','墨镜'],
  ['篮球','排球'],['吉他','尤克里里'],['酱油','醋'],['围巾','披肩'],
  ['警察','保安'],['医生','护士'],['老师','教授'],['月饼','蛋黄酥'],
  ['摩托车','电动车'],['矿泉水','纯净水'],['果冻','布丁'],['面条','米线'],
  ['防晒霜','隔离霜'],['洗面奶','洁面乳'],['订书机','回形针'],['鼠标','触摸板'],
  ['消防员','救生员'],['剪刀','美工刀'],['图书馆','书店'],['冰淇淋','雪糕'],
  ['马拉松','短跑'],['信用卡','借记卡'],['火车','高铁'],['咖啡','奶茶'],
  ['羽毛球','网球'],['登山','徒步'],['雪人','企鹅'],['日历','台历']
];
const BOT_NAMES = ['小满','阿橘','Kiki','大熊','豆豆','阿布','团子','小鹿','奶油','阿泽'];
const AI_SPEECH = [
  '我这个东西挺常见的，涩涩说不清楚，反正大家平时都见过。',
  '我觉得它偏日常那一类，不是什么稀罕物件。',
  '嗯……用途比较广，形状嘛，说圆不圆说方不方。',
  '这个我不太会形容，就先跟着大家的节奏说吧。',
  '它给我感觉是那种放在家里会用得到的东西。',
  '我倾向于认为它不算特别贵，属于大众消费品。'
];

/* ---------- 状态 ---------- */
const state = {
  phase: 'lobby', round: 0, timer: 0, timerTotal: 0,
  words: { civ: '', spy: '' }, votes: {}, tally: null, winner: null,
  endReason: '', log: [], logSeq: 0,
  aiQueue: [], nextAISayAt: 0
};
const players = new Map();   // key -> player
const conns = new Map();     // key -> SSE response（EventSource 长连接）
const joinOrder = [];        // 真人加入顺序
let hostKey = null;
const OFFLINE_GRACE = Number(process.env.OFFLINE_GRACE || 4000); // 断线宽限，避免刷新时误判离场

/* ---------- 工具 ---------- */
const pick = a => a[Math.floor(Math.random() * a.length)];
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function normalizeName(n) { return String(n || '').replace(/[<>&"'`\\/]/g, '').trim().slice(0, 8); }
function isNameTaken(name, exceptKey) { for (const p of players.values()) if (p.name === name && p.key !== exceptKey) return true; return false; }
function uniqueName(base, exceptKey) {
  let n = normalizeName(base) || '玩家';
  if (!isNameTaken(n, exceptKey)) return n;
  for (let i = 2; i < 99; i++) { const t = (n.slice(0, 6) + i); if (!isNameTaken(t, exceptKey)) return t; }
  return n + Math.random().toString(36).slice(2, 4);
}
function nameOf(key) { const p = players.get(key); return p ? p.name : ''; }
function activePlayers() { return [...players.values()].filter(p => p.online && !p.spectator); }
function onlineHumans() { return activePlayers().filter(p => !p.bot); }
// 所有在线真人（含对局中进来的旁观者）——用于判断"已经有真人陪玩，AI 该退场"
function onlineHumanCount() { return [...players.values()].filter(p => !p.bot && p.online).length; }
function sendEvent(key, event, payload) {
  const res = conns.get(key);
  if (!res) return;
  try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n'); } catch (_) {}
}
function ensureHost() {
  const humans = onlineHumans();
  if (hostKey && humans.some(p => p.key === hostKey)) return;
  hostKey = humans.length ? humans[0].key : null;
}
function log(html) {
  state.logSeq++;
  state.log.unshift({ n: state.logSeq, html: html });
  if (state.log.length > 30) state.log.pop();
}

/* ---------- AI：只有 1 个真人时补 3 个，第二个真人进来就退场 ---------- */
function syncBots() {
  ensureHost();
  const humans = onlineHumanCount();
  const bots = [...players.values()].filter(p => p.bot);

  // 有第二个真人进来（或房间空了）→ 立刻清掉所有 AI，任何时候都生效
  if (humans >= 2 || humans === 0) {
    if (bots.length) {
      bots.forEach(b => players.delete(b.key));
      // 清掉指向已退出 AI 的票
      Object.keys(state.votes).forEach(k => {
        if (!players.has(state.votes[k])) delete state.votes[k];
      });
      log('有真人加入了，AI 陪练自动退出');
    }
    if (humans === 0) hostKey = null;
    // 若正在对局，AI 退出后可能凑不齐人，及时收尾
    if (state.phase !== 'lobby' && state.phase !== 'end') {
      const alive = activePlayers().filter(p => p.alive);
      const spyAlive = alive.filter(p => p.role === 'spy').length;
      const civAlive = alive.filter(p => p.role !== 'spy').length;
      if (spyAlive === 0) endGame('civ', '卧底已随 AI 退出，平民阵营获胜');
      else if (civAlive <= 1) endGame('spy', '卧底撑到了最后，卧底阵营获胜');
      else if (alive.length < 2) endGame(null, '真人加入，本局结束');
    }
    return;
  }

  // 只有 1 个真人：只在大厅/结算阶段补 AI，对局进行中不补
  if (state.phase !== 'lobby' && state.phase !== 'end') return;

  let guard = 0;
  while ([...players.values()].filter(p => p.bot).length < BOT_COUNT && guard++ < 20) {
    const key = 'bot:' + Math.random().toString(36).slice(2, 8);
    const used = new Set([...players.values()].map(p => p.name));
    const name = BOT_NAMES.find(n => !used.has(n)) || ('玩家' + Math.floor(Math.random() * 90 + 10));
    players.set(key, {
      key, name, bot: true, online: true, spectator: false,
      role: null, word: null, alive: true, ready: false, voted: false, say: null
    });
  }
}

/* ---------- 按连接定制视图：只让自己看到自己的词 ---------- */
function viewFor(key) {
  const me = key ? players.get(key) : null;
  const end = state.phase === 'end';
  return {
    you: key || null,
    isHost: !!key && key === hostKey,
    spectator: !!(me && me.spectator),
    room: 'PUBLIC',
    phase: state.phase, round: state.round, timer: state.timer, timerTotal: state.timerTotal,
    players: [...players.values()].filter(p => p.online).map(p => ({
      key: p.key, name: p.name, bot: p.bot, online: p.online, spectator: p.spectator,
      alive: p.alive, ready: p.ready, voted: p.voted, say: p.say, sayAt: p.sayAt || 0,
      isHost: p.key === hostKey,
      role: (end || !p.alive) ? p.role : null,
      word: (end || !p.alive) ? p.word : null
    })),
    youSelf: me ? {
      key: me.key, role: me.role, word: me.word, alive: me.alive,
      ready: me.ready, voted: me.voted, say: me.say, sayAt: me.sayAt || 0, spectator: me.spectator
    } : null,
    words: end ? state.words : null,
    winner: state.winner, endReason: state.endReason,
    tally: state.tally, log: state.log
  };
}
function broadcast() {
  conns.forEach((res, key) => {
    const view = viewFor(key);
    try { res.write('event: state\ndata: ' + JSON.stringify(view) + '\n\n'); } catch (_) {}
  });
}
function toast(key, text) { sendEvent(key, 'toast', { text: String(text) }); }

/* ---------- 阶段流程 ---------- */
function startGame(actorKey) {
  if (state.phase !== 'lobby') return;
  if (actorKey !== hostKey) return;
  const list = activePlayers();
  if (list.length < 3) { return; }
  const pair = pick(PAIRS);
  state.words = { civ: pair[0], spy: pair[1] };
  const pool = shuffle(list.slice());
  pool.forEach((p, i) => {
    p.role = i === 0 ? 'spy' : 'civ';
    p.word = i === 0 ? pair[1] : pair[0];
    p.alive = true; p.ready = false; p.voted = false; p.say = null; p.sayAt = 0;
  });
  state.round = 0; state.votes = {}; state.tally = null; state.winner = null; state.endReason = '';
  log('发牌完成，身份已秘密分配');
  log('房主开始了游戏');
  state.phase = 'deal'; state.timer = DEAL_TIME; state.timerTotal = DEAL_TIME;
  broadcast();
}
function beginSpeak() {
  state.round++;
  state.phase = 'speak'; state.timer = SPEAK_TIME; state.timerTotal = SPEAK_TIME;
  state.tally = null; state.votes = {};
  players.forEach(p => { p.voted = false; p.say = null; p.sayAt = 0; });
  // AI 不一次性说完：排成随机队列，每隔几秒才有一个开口
  state.aiQueue = shuffle(activePlayers().filter(p => p.bot && p.alive).map(p => p.key));
  state.nextAISayAt = Date.now() + AI_SAY_MIN * (0.6 + Math.random() * 0.6);
  log('第 <b>' + state.round + '</b> 轮自由发言开始（60 秒）');
  broadcast();
}
function beginVote() {
  state.phase = 'vote'; state.timer = VOTE_TIME; state.timerTotal = VOTE_TIME;
  state.votes = {}; state.tally = null;
  state.aiQueue = []; state.nextAISayAt = 0;
  players.forEach(p => { p.voted = false; });
  log('第 <b>' + state.round + '</b> 轮投票开始');
  broadcast();
}
function endGame(winner, reason) {
  state.phase = 'end'; state.winner = winner || null;
  state.endReason = reason || ''; state.timer = 0;
  log('本局结束：<b>' + (winner === 'civ' ? '平民阵营获胜' : winner === 'spy' ? '卧底阵营获胜' : '游戏提前结束') + '</b>');
  broadcast();
}
function tally() {
  const alive = activePlayers().filter(p => p.alive);
  const counts = {};
  alive.forEach(p => { counts[p.key] = 0; });
  Object.keys(state.votes).forEach(voter => {
    const t = state.votes[voter];
    if (counts[t] !== undefined) counts[t]++;
  });
  let max = 0, top = [];
  alive.forEach(p => {
    const c = counts[p.key] || 0;
    if (c > max) { max = c; top = [p.key]; }
    else if (c === max && c > 0) top.push(p.key);
  });
  const outKey = (top.length === 1 && max > 0) ? top[0] : null;
  state.tally = { counts, top, outKey, max };
  if (!outKey) {
    log('第 ' + state.round + ' 轮：<b>平票</b>，无人出局');
    state.phase = 'result'; state.timer = RESULT_TIME; state.timerTotal = RESULT_TIME;
    broadcast(); return;
  }
  const out = players.get(outKey);
  out.alive = false;
  log('第 ' + state.round + ' 轮：' + esc(out.name) + ' 以 <b>' + max + ' 票</b> 出局，身份为 ' + (out.role === 'spy' ? '<b>卧底</b>' : '平民'));
  if (out.role === 'spy') { endGame('civ', '卧底 ' + out.name + ' 被成功投出，平民阵营获胜'); return; }
  const spyAlive = activePlayers().filter(p => p.alive && p.role === 'spy').length;
  const civAlive = activePlayers().filter(p => p.alive && p.role !== 'spy').length;
  if (spyAlive === 0) { endGame('civ', '卧底已被投出'); return; }
  if (civAlive <= 1) { endGame('spy', '卧底撑到了最后，卧底阵营获胜'); return; }
  state.phase = 'result'; state.timer = RESULT_TIME; state.timerTotal = RESULT_TIME;
  broadcast();
}
function backToLobby() {
  state.phase = 'lobby'; state.round = 0; state.timer = 0;
  state.aiQueue = []; state.nextAISayAt = 0;
  players.forEach(p => {
    if (p.spectator) p.spectator = false;
    p.role = null; p.word = null; p.alive = true;
    p.ready = false; p.voted = false; p.say = null; p.sayAt = 0;
  });
  state.votes = {}; state.tally = null; state.winner = null; state.endReason = '';
  log('房主重置了牌局，等待开始');
  syncBots();
  broadcast();
}
function allReady() {
  const list = activePlayers();
  return list.length > 0 && list.every(p => p.ready || !p.online);
}
function allVoted() {
  const list = activePlayers().filter(p => p.alive);
  return list.length > 0 && list.every(p => !!state.votes[p.key]);
}
function aiPick(ai) {
  const alive = activePlayers().filter(p => p.alive && p.key !== ai.key);
  if (!alive.length) return null;
  const spies = alive.filter(p => p.role === 'spy');
  const civs = alive.filter(p => p.role !== 'spy');
  if (ai.role === 'spy') return civs.length ? pick(civs) : alive[0];
  if (spies.length && Math.random() < 0.5) return pick(spies);
  return pick(civs.length ? civs : alive);
}

/* ---------- 每秒推进 ---------- */
setInterval(() => {
  if (state.phase === 'lobby' || state.phase === 'end') return;
  const before = state.phase;
  if (state.phase === 'deal') {
    players.forEach(p => {
      if (p.bot && p.alive && p.online && !p.ready) p.ready = true;
    });
    if (allReady()) { beginSpeak(); return; }
  }
  if (state.phase === 'speak' && state.aiQueue.length && Date.now() >= state.nextAISayAt) {
    const key = state.aiQueue.shift();
    const p = players.get(key);
    if (p && p.bot && p.alive && p.online && !p.say) {
      p.say = pick(AI_SPEECH);
      p.sayAt = Date.now();
      // 下一个 AI 的开口时间：形成先后感
      state.nextAISayAt = Date.now() + AI_SAY_MIN + Math.random() * (AI_SAY_MAX - AI_SAY_MIN);
      broadcast();
    }
  }
  if (state.phase === 'vote') {
    players.forEach(p => {
      if (p.bot && p.alive && p.online && !state.votes[p.key]) {
        const t = aiPick(p);
        if (t) { state.votes[p.key] = t.key; p.voted = true; }
      }
    });
    if (allVoted()) { tally(); return; }
  }
  if (state.phase !== before) return;
  state.timer--;
  if (state.timer <= 0) {
    if (state.phase === 'deal') beginSpeak();
    else if (state.phase === 'speak') beginVote();
    else if (state.phase === 'vote') tally();
    else if (state.phase === 'result') beginSpeak();
  } else {
    broadcast();
  }
}, 1000).unref();

/* ============================================================
   传输层：SSE 推送 + POST 动作（零依赖，不依赖 socket.io）
   ============================================================ */

/* ---------- 建立 SSE 长连接：/events?key=&name= ---------- */
function handleEvents(req, res, parsed) {
  const rawKey = String(parsed.searchParams.get('key') || '');
  const key = rawKey.replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 40) || ('p-' + Math.random().toString(36).slice(2, 10));
  const wanted = normalizeName(parsed.searchParams.get('name') || '');

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');

  // 同一玩家重复连接（刷新/重连）→ 关掉旧的
  const old = conns.get(key);
  if (old && old !== res) { try { old.end(); } catch (_) {} }
  conns.set(key, res);

  const inGame = state.phase !== 'lobby' && state.phase !== 'end';
  let p = players.get(key);
  if (!p) {
    p = {
      key, name: uniqueName(wanted || '玩家', key), bot: false, online: true,
      spectator: inGame, role: null, word: null, alive: true,
      ready: false, voted: false, say: null, sayAt: 0
    };
    players.set(key, p);
    joinOrder.push(key);
    log('<b>' + esc(p.name) + '</b> 进入了房间');
  } else {
    p.online = true;
    p.spectator = inGame ? !p.role : false;
    if (wanted && wanted !== p.name) p.name = uniqueName(wanted, key);
  }
  ensureHost();
  syncBots();

  sendEvent(key, 'joined', { key, name: p.name });
  broadcast();

  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (_) { clearInterval(ping); }
  }, 20000);
  ping.unref();

  const cleanup = () => {
    clearInterval(ping);
    if (conns.get(key) === res) conns.delete(key);
    // 宽限期：刷新页面这类短暂断开不算离场
    setTimeout(() => {
      if (conns.has(key)) return;
      const pl = players.get(key);
      if (pl) pl.online = false;
      ensureHost();
      syncBots();
      broadcast();
    }, OFFLINE_GRACE).unref();
  };
  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on('close', cleanup);
}

/* ---------- POST /api/<action> ---------- */
function handleApi(req, res, action) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    return res.end('{"ok":false}');
  }
  let body = '';
  let tooBig = false;
  req.on('data', chunk => {
    body += chunk;
    if (body.length > 8192) { tooBig = true; req.destroy(); }
  });
  req.on('end', () => {
    if (tooBig) return;
    let payload = {};
    try { payload = JSON.parse(body || '{}'); } catch (_) { payload = {}; }
    const rawKey = String(payload.key || '');
    const key = rawKey.replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 40);
    const p = key ? players.get(key) : null;

    handleAction(action, key, p, payload);

    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end('{"ok":true}');
  });
}

function handleAction(action, key, p, payload) {
  switch (action) {
    case 'rename': {
      if (!p || p.bot) return;
      const n = normalizeName(payload.name);
      if (!n) return;
      p.name = uniqueName(n, key);
      broadcast();
      toast(key, '昵称已改成「' + p.name + '」');
      return;
    }
    case 'start':
      startGame(key);
      return;
    case 'ready': {
      if (!p || state.phase !== 'deal' || p.spectator) return;
      p.ready = true;
      broadcast();
      if (allReady()) beginSpeak();
      return;
    }
    case 'say': {
      if (!p || state.phase !== 'speak' || p.spectator || !p.alive || p.bot) return;
      p.say = String(payload.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
      p.sayAt = Date.now();
      broadcast();
      return;
    }
    case 'vote': {
      if (!p || state.phase !== 'vote' || p.spectator || !p.alive) return;
      const target = players.get(String(payload.target || ''));
      if (!target || !target.alive || !target.online || target.spectator) return;
      state.votes[p.key] = target.key;
      p.voted = true;
      broadcast();
      if (allVoted()) tally();
      return;
    }
    case 'skipSpeak':
      if (key && key === hostKey && state.phase === 'speak') beginVote();
      return;
    case 'end':
      if (key && key === hostKey && state.phase !== 'lobby' && state.phase !== 'end') {
        endGame(null, '房主提前结束了游戏');
      }
      return;
    case 'again':
      if (key && key === hostKey && state.phase === 'end') {
        backToLobby();
        startGame(hostKey);
      }
      return;
    case 'back':
      if (key && key === hostKey && state.phase === 'end') backToLobby();
      return;
    case 'addAI': {
      if (key !== hostKey || state.phase !== 'lobby') return;
      if (activePlayers().length >= 12) return;
      const botKey = 'bot:' + Math.random().toString(36).slice(2, 8);
      const used = new Set([...players.values()].map(x => x.name));
      const name = BOT_NAMES.find(n => !used.has(n)) || ('玩家' + Math.floor(Math.random() * 90 + 10));
      players.set(botKey, { key: botKey, name, bot: true, online: true, spectator: false,
        role: null, word: null, alive: true, ready: false, voted: false, say: null, sayAt: 0 });
      broadcast();
      return;
    }
    case 'removeAI':
      if (key !== hostKey || state.phase !== 'lobby') return;
      [...players.values()].filter(x => x.bot).forEach(x => players.delete(x.key));
      broadcast();
      return;
    default:
      return;
  }
}
