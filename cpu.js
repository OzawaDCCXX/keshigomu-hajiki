// CPU対戦（#20）
// 相手はレベル別の小学生キャラ。CPUも人間と同じ手順ではじく（ズルなし）：
//   ① 頭の中で何通りかはじき方を試して（main.js の simulateShot）、ねらう向き・パワー・回転を決める
//   ② 消しゴムを引っぱって向きを決める（ねらいにはレベルに応じたブレが入る）
//   ③ 動いているパワーゲージ・回転ゲージを、ねらった値のところで止める（止める時刻にもブレが入る）
// ゲージを止めた瞬間にゲージが指している値がそのまま使われるので、ブレればパワーも回転もずれる。

(() => {
  'use strict';

  const AI = window.keshigomuAI;
  const DEG = Math.PI / 180;

  // ---- 顔アイコン（オリジナルの子どもキャラ。SVGで描く） ----
  const SKIN = '#f6d3b3';
  const FACE_BASE = `<circle cx="32" cy="36" r="19" fill="${SKIN}"/>`;
  const AVATARS = {
    // しょうこちゃん：茶色のふたつ結び、ピンクのヘアピン、にっこり
    shoko: `<svg viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="10" cy="34" r="8" fill="#8a5a3b"/><circle cx="54" cy="34" r="8" fill="#8a5a3b"/>
      <circle cx="15" cy="29" r="3" fill="#ff7fb0"/><circle cx="49" cy="29" r="3" fill="#ff7fb0"/>
      ${FACE_BASE}
      <path d="M13 34 Q14 14 32 14 Q50 14 51 34 Q46 24 32 23 Q20 23 13 34Z" fill="#8a5a3b"/>
      <circle cx="25" cy="38" r="2.4" fill="#3a2f25"/><circle cx="39" cy="38" r="2.4" fill="#3a2f25"/>
      <circle cx="21" cy="44" r="3" fill="#ffadc0" opacity=".7"/><circle cx="43" cy="44" r="3" fill="#ffadc0" opacity=".7"/>
      <path d="M26 45 Q32 51 38 45" stroke="#3a2f25" stroke-width="2" fill="none" stroke-linecap="round"/>
    </svg>`,
    // すぐるくん：赤い帽子、ほっぺにばんそうこう、ニカッと笑う
    suguru: `<svg viewBox="0 0 64 64" aria-hidden="true">
      ${FACE_BASE}
      <path d="M14 32 Q14 13 32 13 Q50 13 50 32Z" fill="#d9453a"/>
      <path d="M30 28 L58 28 Q58 33 50 33 L30 33Z" fill="#b5352c"/>
      <circle cx="32" cy="15" r="2.5" fill="#fff"/>
      <path d="M15 33 L19 29 L21 34 L25 30 L26 33Z" fill="#2b2420"/>
      <circle cx="25" cy="39" r="2.4" fill="#3a2f25"/><circle cx="39" cy="39" r="2.4" fill="#3a2f25"/>
      <rect x="39" y="43" width="9" height="4" rx="1.5" fill="#f2c48d" transform="rotate(-20 43 45)"/>
      <path d="M24 46 Q32 54 40 46Z" fill="#fff" stroke="#3a2f25" stroke-width="1.8" stroke-linejoin="round"/>
    </svg>`,
    // さとるくん：きっちり分けた黒髪、四角い黒のサングラス、自信ありげな口元
    satoru: `<svg viewBox="0 0 64 64" aria-hidden="true">
      ${FACE_BASE}
      <path d="M13 34 Q12 13 32 13 Q52 13 51 34 Q49 24 40 21 Q30 26 18 24 Q14 28 13 34Z" fill="#23262e"/>
      <path d="M14 33 L50 33" stroke="#15171c" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M17 33 L30 33 L29 40 Q28 43 24 43 L21 43 Q18 43 17.5 40Z" fill="#15171c"/>
      <path d="M34 33 L47 33 L46.5 40 Q46 43 43 43 L40 43 Q36 43 35 40Z" fill="#15171c"/>
      <path d="M20 35 L24 35" stroke="#7d8696" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M37 35 L41 35" stroke="#7d8696" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M27 48 Q33 50 38 46" stroke="#3a2f25" stroke-width="2" fill="none" stroke-linecap="round"/>
    </svg>`,
  };

  // ---- キャラクターと強さ ----
  //   aimSigma     … ねらう向きのブレ（ラジアンの標準偏差）
  //   timeSigma    … ゲージを止める時刻のブレ（ミリ秒の標準偏差。パワー最大の範囲は約±20ミリ秒）
  //   search       … はじき方を先読みで比べるか（false なら相手に向かってまっすぐ）
  //   pickTop      … 点数の高い上位何手から選ぶか（1 ならいちばん良い手）
  //   zesshouRate  … 弱点をねらえるとき「黒滅」をしかける確率
  //   libRate      … はじき落としで穢れが満タンのとき、相手が遠くても「白滅」で穢れを出しきる確率（毎ターン。#98）
  const CHARS = [
    {
      id: 'shoko', level: 1, name: 'しょうこちゃん', eraser: 'bouncy',
      desc: '小学2年生。元気いっぱいだけど、ねらいはけっこう大ざっぱ。',
      aimSigma: 6 * DEG, timeSigma: 110, search: false, pickTop: 1, zesshouRate: 0, libRate: 0.5,
      lines: {
        start: ['ひゅーひょいだよ'],
        think: ['ひゅーひょいだよ'],
        shot: ['ひゅーひょいだよ'],
        win: ['センスねぇー'],
        lose: ['センスねぇー'],
        draw: ['センスねぇー'],
      },
    },
    {
      id: 'suguru', level: 2, name: 'すぐるくん', eraser: 'normal',
      desc: '小学4年生。負けずぎらいのスポーツ少年。机のふちに追いこむのがうまい。',
      aimSigma: 2.2 * DEG, timeSigma: 40, search: true, pickTop: 3, zesshouRate: 0.3, libRate: 0.9,
      lines: {
        start: ['この戦いには意味がある意義もね'],
        think: ['この戦いには意味がある意義もね'],
        shot: ['弱者生存それがあるべき社会の姿さ'],
        zesshou: ['この戦いには意味がある意義もね'],
        win: ['弱者生存それがあるべき社会の姿さ'],
        lose: ['弱者生存それがあるべき社会の姿さ'],
        draw: ['この戦いには意味がある意義もね'],
      },
    },
    {
      id: 'satoru', level: 3, name: 'さとるくん', eraser: 'jumbo',
      desc: '小学6年生。消しゴムはじき研究家。弱点をねらう「黒滅」が得意。',
      aimSigma: 0.7 * DEG, timeSigma: 13, search: true, pickTop: 1, zesshouRate: 0.85, libRate: 1,
      lines: {
        start: ['僕最強だから'],
        think: ['なんでそんなに弱いのか意味わからん'],
        shot: ['僕最強だから'],
        zesshou: ['僕最強だから'],
        win: ['なんでそんなに弱いのか意味わからん'],
        lose: ['僕最強だから'],
        draw: ['僕最強だから'],
      },
    },
  ];
  CHARS.forEach((c) => { c.avatar = AVATARS[c.id]; });
  window.CPU_CHARS = CHARS;

  // ---- ちょっとした道具 ----
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  function gauss(sigma) {
    // 正規分布の乱数（Box-Muller法）
    const u = 1 - Math.random();
    const v = Math.random();
    return sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const dirOf = (a) => ({ x: Math.cos(a), y: Math.sin(a) });
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ---- セリフの吹き出し ----
  const talkEl = document.getElementById('cpu-talk');
  const faceEl = talkEl.querySelector('.cpu-face');
  const nameEl = talkEl.querySelector('.cpu-name');
  const lineEl = talkEl.querySelector('.cpu-line');

  let char = null;   // いま対戦しているキャラ（ふたりで対戦なら null）
  let busy = false;  // はじく操作の途中

  function say(kind) {
    if (!char || !char.lines[kind]) return;
    lineEl.textContent = pick(char.lines[kind]);
    talkEl.classList.remove('pop');
    void talkEl.offsetWidth; // アニメーションをやり直すため
    talkEl.classList.add('pop');
  }

  window.addEventListener('keshigomu:start', (evt) => {
    char = evt.detail.cpu || null;
    busy = false;
    talkEl.hidden = !char;
    if (!char) return;
    faceEl.innerHTML = char.avatar;
    nameEl.textContent = `Lv.${char.level} ${char.name}`;
    say('start');
  });
  window.addEventListener('keshigomu:select', () => {
    char = null;
    talkEl.hidden = true;
  });
  window.addEventListener('keshigomu:result', (evt) => {
    if (!char) return;
    const w = evt.detail.winner;
    say(w === -1 ? 'draw' : (w === AI.cpuPlayer ? 'win' : 'lose'));
  });
  // 「もう一度」で同じ相手と再戦するとき
  document.getElementById('retry').addEventListener('click', () => {
    busy = false;
    if (char) say('start');
  });

  // ---- 先読みではじき方を決める ----
  // 結果の点数（CPUから見て）。相手が落ちれば大きな点、自分が落ちれば大きな減点
  function score(o) {
    if (o.selfFell && o.targetFell) return -400;
    if (o.selfFell) return -1000;
    if (o.targetFell) return 1000 + (o.zesshou ? 100 : 0);
    const te = AI.edgeDistance(o.target);
    const se = AI.edgeDistance(o.self);
    let s = 240 - Math.min(te, 240);          // 相手が机のふちに近いほどよい
    if (se < 120) s -= (120 - se) * 2.5;      // 自分がふちに近いと、次に落とされやすい
    if (o.contact) s += 20;
    return s;
  }

  // 重い計算で画面が止まらないよう、少しずつ区切って計算する
  async function evaluate(list, fn, token) {
    let t = performance.now();
    for (const item of list) {
      if (token !== AI.matchId) return false;
      fn(item);
      if (performance.now() - t > 12) {
        await nextFrame();
        t = performance.now();
      }
    }
    return token === AI.matchId;
  }

  // 相手の弱点をパワー最大でねらえる向き・回転をさがす
  async function findZesshou(c, me, base, token) {
    const spins = [0, -0.35, 0.35, -0.7, 0.7];
    const hits = new Map(); // `${spin}` → 黒滅になった角度の番号の集合
    const list = [];
    for (const spin of spins) for (let k = -22; k <= 22; k++) list.push({ spin, k });
    const ok = await evaluate(list, ({ spin, k }) => {
      const o = AI.simulate(me, dirOf(base + k * DEG), 1, spin);
      if (o.zesshou && !o.selfFell) {
        if (!hits.has(spin)) hits.set(spin, new Set());
        hits.get(spin).add(k);
      }
    }, token);
    if (!ok) return null;
    // まわりの角度でも黒滅になる（ブレに強い）向きを選ぶ。回転は小さいほうが安定
    let best = null;
    hits.forEach((ks, spin) => {
      ks.forEach((k) => {
        const width = [-2, -1, 1, 2].filter((d) => ks.has(k + d)).length;
        const value = width * 10 - Math.abs(spin) * 6;
        if (!best || value > best.value) best = { k, spin, width, value };
      });
    });
    if (!best || best.width < (c.level >= 3 ? 1 : 2)) return null;
    // パワーが最大に届かなかったとき（ふつうの強い当たり）に自分が落ちないか確かめる
    const dir = dirOf(base + best.k * DEG);
    const miss = AI.simulate(me, dir, 0.93, best.spin);
    if (miss.selfFell) return null;
    return { dir, power: 1, spin: best.spin, zesshou: true };
  }

  async function findBest(c, me, base, token) {
    const lv3 = c.level >= 3;
    const step = lv3 ? 3 : 4;
    const span = lv3 ? 27 : 24;
    const powers = lv3 ? [0.45, 0.6, 0.75, 0.88] : [0.5, 0.7, 0.88];
    const spins = lv3 ? [0, -0.4, 0.4] : [0, -0.4, 0.4];
    const list = [];
    for (const spin of spins) {
      for (const power of powers) {
        for (let k = -span; k <= span; k += step) list.push({ a: base + k * DEG, power, spin });
      }
    }
    const ok = await evaluate(list, (cand) => {
      cand.score = score(AI.simulate(me, dirOf(cand.a), cand.power, cand.spin));
    }, token);
    if (!ok) return null;
    list.sort((x, y) => y.score - x.score);

    let chosen;
    if (lv3) {
      // 上位の手を、少しブレたときの結果も含めて見直し、いちばん安定した手を選ぶ
      const top = list.slice(0, 6);
      const ok2 = await evaluate(top, (cand) => {
        const tries = [[-1.2, 0], [1.2, 0], [0, -0.05], [0, 0.05]];
        let sum = cand.score;
        tries.forEach(([da, dp]) => {
          sum += score(AI.simulate(me, dirOf(cand.a + da * DEG), clamp(cand.power + dp, 0, 0.96), cand.spin));
        });
        cand.robust = sum / (tries.length + 1);
      }, token);
      if (!ok2) return null;
      top.sort((x, y) => y.robust - x.robust);
      chosen = top[0];
    } else {
      chosen = pick(list.slice(0, c.pickTop));
    }
    return { dir: dirOf(chosen.a), power: chosen.power, spin: chosen.spin, zesshou: false };
  }

  async function decide(c, token, me = AI.cpuPlayer) {
    const mine = AI.erasers[me].position;
    const theirs = AI.erasers[1 - me].position;
    const base = Math.atan2(theirs.y - mine.y, theirs.x - mine.x);

    // レベル1：相手に向かってだいたいの強さで。回転はたまに気まぐれでかける
    if (!c.search) {
      const spin = Math.random() < 0.3 ? (Math.random() < 0.5 ? -0.35 : 0.35) : 0;
      return { dir: dirOf(base), power: 0.45 + Math.random() * 0.4, spin, zesshou: false };
    }
    if (c.zesshouRate > 0 && Math.random() < c.zesshouRate) {
      const z = await findZesshou(c, me, base, token);
      if (z || token !== AI.matchId) return z;
    }
    return findBest(c, me, base, token);
  }

  // ---- ゲージを止める ----
  // 往復するゲージが value を指す、いちばん早い時刻（ゲージが動き出してからのミリ秒）。after より後
  function powerTime(value, after) {
    const P = AI.POWER_GAUGE_PERIOD;
    const v = clamp(value, 0, 1);
    for (let k = 0; ; k++) {
      for (const e of [k * P + (v * P) / 2, k * P + P - (v * P) / 2]) if (e >= after) return e;
    }
  }
  function spinTime(value, after) {
    const P = AI.SPIN_GAUGE_PERIOD;
    const u = (clamp(value, -1, 1) + 1) / 2; // main.js の spinValue の逆算
    const fs = [u / 2, 1 - u / 2].map((f) => (((f - 0.25) % 1) + 1) % 1).sort((a, b) => a - b);
    for (let k = 0; ; k++) {
      for (const f of fs) if ((k + f) * P >= after) return (k + f) * P;
    }
  }

  // ゲージを見て、ねらった値の時刻に止める（止める時刻はレベルに応じてブレる）
  async function stopGaugeAt(stage, value, c, token) {
    if (token !== AI.matchId || AI.stage !== stage) return false;
    const t0 = AI.gaugeT0;
    const react = 250 + Math.random() * 350; // ゲージを見てから止めにいくまでの間
    const e = (stage === 'power' ? powerTime : spinTime)(value, react) + gauss(c.timeSigma);
    await wait(t0 + e - performance.now());
    if (token !== AI.matchId || AI.stage !== stage) return false;
    return AI.stopGauge();
  }

  // 消しゴムを後ろへ引っぱる動き（人間のドラッグと同じ線と手が出る）
  async function pullBack(dir, token) {
    const me = AI.erasers[AI.cpuPlayer];
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      if (token !== AI.matchId) return false;
      const len = 20 + 90 * (i / steps);
      const p = me.position;
      AI.setDrag({ x: p.x - dir.x * len, y: p.y - dir.y * len });
      await wait(22);
    }
    await wait(250);
    return token === AI.matchId && AI.release(dir);
  }

  async function takeTurn(c) {
    const token = AI.matchId;
    if (Math.random() < 0.6) say('think');
    const t0 = performance.now();
    await wait(300); // 「考え中」の表示を先に見せる
    // 真っ黒なら、相手が近いときは白滅を放つ（#27）。
    // はじき落としでは満タンのままだと相手の黒滅が絶消（一撃で1本）になるので、遠くても白滅で穢れを出しきる（#98）。
    // しょうこちゃんはときどき使い忘れる（libRate）
    if (AI.canLiberate) {
      const me = AI.erasers[AI.cpuPlayer].position;
      const them = AI.erasers[1 - AI.cpuPlayer].position;
      const near = Math.hypot(me.x - them.x, me.y - them.y) < AI.LIB_RANGE;
      if (near || (!AI.jintori && Math.random() < (c.libRate || 0))) {
        say('zesshou');
        await wait(500);
        if (token === AI.matchId) AI.liberate();
        return;
      }
    }
    const plan = await decide(c, token);
    if (!plan || token !== AI.matchId) return;
    await wait(700 + Math.random() * 500 - (performance.now() - t0));
    if (token !== AI.matchId) return;
    if (plan.zesshou) say('zesshou');

    // ねらう向きのブレ
    const a = Math.atan2(plan.dir.y, plan.dir.x) + gauss(c.aimSigma);
    const dir = dirOf(a);
    if (!(await pullBack(dir, token))) return;
    if (!(await stopGaugeAt('power', plan.power, c, token))) return;
    if (!plan.zesshou && Math.random() < 0.5) say('shot');
    await stopGaugeAt('spin', plan.spin, c, token);
  }

  // 毎フレーム、CPUの番になったか見る
  function tick() {
    if (char && !busy && AI.ready) {
      busy = true;
      takeTurn(char).finally(() => { busy = false; });
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  // 動作確認用
  window.keshigomuCPU = { CHARS, decide, score, powerTime, spinTime, gauss, get char() { return char; } };
})();
