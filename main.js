// 消しゴムはじき
// 机の上で消しゴムをはじき合い、相手を机の外に落としたら勝ち。
// 物理演算は真上から見た2D（Matter.js）で行い、見た目は view3d.js が Three.js で立体的に描く。
// ゲージや矢印などの表示は、3Dの上に重ねたキャンバス（オーバーレイ）に描く。
// 消しゴムの種類は erasers.js、選択画面は select.js、CPU対戦の相手は cpu.js にある。

(() => {
  'use strict';

  const { Engine, Runner, Bodies, Body, Composite, Events, Query, Vector } = Matter;

  // ---- 画面と机の大きさ（canvas内の座標。表示サイズはCSSで伸び縮みする） ----
  const WIDTH = 900;
  const HEIGHT = 560;
  // 通常のはじきで一撃で落ちないよう、机は広め（#18）。カメラは view3d.js が机の幅に合わせて引く
  const DESK = { x: WIDTH / 2, y: HEIGHT / 2, w: 820, h: 480 };
  const DESK_LEFT = DESK.x - DESK.w / 2;
  const DESK_RIGHT = DESK.x + DESK.w / 2;
  const DESK_TOP = DESK.y - DESK.h / 2;
  const DESK_BOTTOM = DESK.y + DESK.h / 2;

  // ---- 消しゴム ----
  // 種類ごとの大きさ・重さなどは erasers.js の ERASER_TYPES で決める
  const TYPES = window.ERASER_TYPES;
  const PLAYERS = [
    { name: 'プレイヤー1', color: '#e05a47', start: { x: DESK_LEFT + 220, y: DESK.y } },
    { name: 'プレイヤー2', color: '#3f7fd1', start: { x: DESK_RIGHT - 220, y: DESK.y } },
  ];

  // ---- はじく強さ（ゲージ式） ----
  const MAX_SPEED = 22;            // パワー100%のときの速度
  const MIN_PULL = 12;             // これより短いドラッグは向きを決めずに取り消し
  const POWER_GAUGE_PERIOD = 1400; // パワーゲージが 0→最大→0 と1往復する時間（ミリ秒）

  // ---- 回転（スピン） ----
  const SPIN_GAUGE_PERIOD = 1600;  // 回転ゲージが1往復する時間（ミリ秒）
  const MAX_SPIN = 0.3;            // 回転ゲージが端のときの回転の速さ（1フレームあたりのラジアン）
  const SPIN_CURVE = 0.15;         // 回転で進む向きが曲がる度合い（0で曲がらない）。端で止めると全体で約55度曲がる

  // ---- はじく手のアニメーション（ミリ秒） ----
  const FLICK_HIT = 300;           // ゲージを止めてから指が消しゴムに当たるまで
  const FLICK_END = 900;           // 手が消えるまで

  // ---- 一撃で落ちないための調整（#18） ----
  // ふつうに当てられた消しゴムが1ターンで動ける道のりの上限。
  // 最初の位置から机のふちまで（横220・縦240）より短くしてあるので、最初の1発では落ちない
  const KNOCK_RANGE = 190;

  // ---- 弱点と必殺「黒滅」（#17） ----
  const MAX_POWER = 0.97;          // パワーがこれ以上（ゲージが真っ赤）なら「最大」
  const WEAK_SIZE = 0.32;          // 弱点の半径 = WEAK_SIZE × √(幅×奥行き)。小さい消しゴムほど弱点も小さい
  const WEAK_MARGIN = 3;           // 当たり判定のおまけ（ぶつかった点は少しずれることがあるため）
  const ZESSHOU_FREEZE = 1100;     // 黒滅で時間が止まる長さ（ミリ秒）
  const ZESSHOU_AIR = 0.02;        // 黒滅で吹き飛ぶ間の空気抵抗（小さいほど遠くまで飛ぶ）
  const ZESSHOU_SPEED = 30;        // 黒滅で吹き飛ぶ速さ（この速さとAIRなら机の対角線より遠くまで飛ぶ）
  // 陣取りモードの黒滅は「相手を削る」技（#27）。吹き飛びは控えめにし、一撃で落ちない決まりもそのまま効かせる
  const JIN_ZESSHOU_SPEED = 14;

  // ---- はじき落としの出だしの決まり（#136、#137） ----
  // 黒滅は、この回数だけはじき終わるまで出ない（2 = おたがい1回ずつ）。
  // ないと、回転で曲げた1手目で黒滅が決まり、後手が一度もはじけずに1本終わることがある
  const SEAL_TURNS = 2;
  // その本の1手目だけ、はじく速さに掛ける倍率。先にふちへ追いこめる先手の有利をへらす。
  // さとるくんの腕前どうし・同じ消しゴムの計測で、先手の勝ちは 69%（決まりなし）→ 55%（0.6）
  const FIRST_SPEED = 0.6;

  // 「止まった」とみなす速さ
  const STOP_SPEED = 0.08;
  const STOP_ANGULAR = 0.004;

  // ---- 画面の要素 ----
  const canvas = document.getElementById('game');     // 入力とゲージ表示（オーバーレイ）
  const view3dCanvas = document.getElementById('view3d'); // 3Dの机と消しゴム
  const turnEl = document.getElementById('turn');
  const resultEl = document.getElementById('result');
  const resultTextEl = document.getElementById('result-text');
  const resultSubEl = document.getElementById('result-sub');
  const retryBtn = document.getElementById('retry');

  // ---- 物理エンジン ----
  const engine = Engine.create();
  const runner = Runner.create(); // 黒滅の「時間停止」では runner.enabled を false にして物理を止める
  engine.gravity.y = 0; // 真上から見ているので重力なし
  engine.gravity.x = 0;

  // 3D表示（view3d.js）
  const view = window.createKeshigomuView(view3dCanvas, { WIDTH, HEIGHT, DESK, PLAYERS });

  // オーバーレイのキャンバス。高解像度の画面でもぼやけないよう、実際の画素数を増やす
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const SCREEN = view.screen; // 画面（重ねるキャンバス）の座標の大きさ。スマホ縦持ちでは縦長になる（#54）
  view.fitCanvas(canvas, dpr);

  // ---- 縦長の画面では机を縦向きに（#54、#102） ----
  // 幅のせまい縦長の画面（スマホ縦）か、幅があってもはっきり縦長の画面（iPad 縦など、幅÷高さが 4/5 以下）なら、カメラを回して机の長い辺を縦にし、手前に自分（ふたりなら先手）を置く。
  // 物理（Matter.js）の座標は向きに関係なく同じ。演出のキャンバス（effects.js・jintori.js）は毎フレーム大きさを合わせる
  const stageEl = document.getElementById('stage');
  const playEl = document.getElementById('play');      // 机と下の帯をまとめた対戦画面
  const hudBand = document.getElementById('hud-band'); // 机の下の帯（得点・穢れ）
  const portraitQuery = window.matchMedia('(orientation: portrait) and (max-width: 600px), (max-aspect-ratio: 4/5)');
  let nearPlayer = 0; // 縦向きのとき手前に来るプレイヤー
  function applyLayout() {
    const portrait = portraitQuery.matches;
    view.setLayout(portrait, nearPlayer);
    view.fitCanvas(canvas, dpr);
    stageEl.classList.toggle('portrait', portrait);
    // 机の縦横の比。.play（style.css）がこの比と「残りの高さ・画面の幅」から机の大きさを決める（#85）
    playEl.style.setProperty('--ar', `${SCREEN.w} / ${SCREEN.h}`);
    playEl.style.setProperty('--ar-n', String(SCREEN.w / SCREEN.h));
    playEl.classList.toggle('portrait', portrait);
  }
  // 机の下の帯（得点・穢れ）の高さ。机はその分だけ縮めて、帯まで1画面に収める（#85）
  // 横向きの背の低い画面では帯を机の右に置くので、その幅（＋すき間 10px）も渡す
  function updateHudHeight() {
    playEl.style.setProperty('--hud-h', `${hudBand.offsetHeight}px`);
    playEl.style.setProperty('--hud-w', `${hudBand.offsetWidth + 10}px`);
  }
  if (window.ResizeObserver) new ResizeObserver(updateHudHeight).observe(hudBand);
  else window.addEventListener('resize', updateHudHeight);
  if (portraitQuery.addEventListener) portraitQuery.addEventListener('change', applyLayout);
  else portraitQuery.addListener(applyLayout);
  applyLayout();
  updateHudHeight();

  // 机は物理の世界には置かない（何ともぶつからず、外枠に壁もない）。見た目は view3d.js が描く

  // ---- ゲームの状態 ----
  let erasers = [];      // [プレイヤー1の消しゴム, プレイヤー2の消しゴム]
  let current = 0;       // 手番（0 = プレイヤー1, 1 = プレイヤー2）
  let phase = 'select';  // 'select' 消しゴム選び / 'aim' 狙っている / 'moving' 動いている / 'over' 決着
  let chosen = [TYPES[0], TYPES[0]]; // 各プレイヤーが選んだ消しゴムの種類
  let drag = null;       // ドラッグ中の情報 { pointerId, point }
  let shot = null;       // 向きを決めた後のゲージ操作 { stage: 'power'|'spin', dir, power, t0 }
  let flick = null;      // 手がはじいている最中 { t0, body, x, y, angle, dir, velocity, spin, player, hit }
  let stillFrames = 0;   // 連続して止まっているフレーム数
  let turn = null;       // はじいた後のターンの情報 { player, maxPower, contact, zesshou }
  let resultTimer = 0;   // 勝利演出の後に結果を出すタイマー
  let cpuPlayer = -1;    // CPUが受け持つプレイヤー（-1 = ふたりで対戦。CPU対戦ではプレイヤー2 = 1）
  let matchId = 0;       // 試合ごとの番号（CPUが前の試合の操作を続けてしまわないように使う）
  let online = null;     // オンライン対戦（#23）のとき { local: 自分が受け持つプレイヤー }。それ以外は null
  let turnNo = 0;        // はじいた回数（オンライン対戦で、打ち終わりの位置合わせを取り違えないように使う）
  let pendingSettle = null; // 相手から先に届いた打ち終わりの位置 { turnNo, state }
  // はじき落としは3本先取（#33）。穢れは半分にして次の本へ引き継ぐ（#71）
  const SERIES_WIN = 3;
  // 次の本へ引き継ぐ穢れの割合（#71）。そのまま引き継ぐと2本目以降は始まってすぐ満タンのことが多く、
  // 白滅や絶消で序盤に決着してしまうため半分にする（満タンでも半分から始まる）
  const CARRY_BLACK = 0.5;
  let wins = [0, 0];
  let round = 1; // 3本先取の何本目か（落書きの文字が大人っぽくなる #36）
  let lastLoser = 0;
  let mode = 'classic';  // あそびかた：'classic' はじき落とし / 'jintori' 陣取り（消す）（#25）

  function isCpuTurn() {
    return current === cpuPlayer;
  }
  // オンライン対戦で、相手（離れた所にいる人）の番か
  function isRemoteTurn() {
    return !!online && current !== online.local;
  }
  // この画面からは操作できない番（CPUか、オンラインの相手）
  function isAutoTurn() {
    return isCpuTurn() || isRemoteTurn();
  }
  // no 回目（1から）のはじきで、黒滅がまだ封じられているか（#136）。陣取りの黒滅は一撃で落ちないので封じない
  function isSealed(no) {
    return !isJintori() && no <= SEAL_TURNS;
  }
  // no 回目（1から）のはじきの、パワー100%のときの速さ（#137）
  function maxSpeedAt(no) {
    return !isJintori() && no === 1 ? MAX_SPEED * FIRST_SPEED : MAX_SPEED;
  }
  // オンライン対戦なら相手に送る（net.js）
  function netSend(kind, data) {
    if (online && window.keshigomuNet) window.keshigomuNet.send(kind, data);
  }

  // 演出（effects.js）
  const fx = window.createKeshigomuEffects({ stage: document.getElementById('stage'), view, WIDTH, HEIGHT, colors: PLAYERS.map((p) => p.color) });
  // 陣取り（消す）モードの盤面と採点の演出（jintori.js）
  const jin = window.createJintori({ engine, view, fx, stage: document.getElementById('stage'), WIDTH, HEIGHT, DESK, PLAYERS });
  function isJintori() {
    return mode === 'jintori';
  }
  // 空気抵抗のふだんの値（陣取りモードで大きくなると強くなる）
  function airOf(b) {
    return b.plugin.air || b.plugin.type.frictionAir;
  }
  // はじいてから最初に当たるまでの空気抵抗（#64）。glideAir のある消しゴム（ジャンボ）だけ小さくなる。
  // 穢れや大きさで変わったぶんも、ふだんの値と同じ割合でかける
  function glideAirOf(b) {
    const t = b.plugin.type;
    return t.glideAir ? airOf(b) * (t.glideAir / t.frictionAir) : airOf(b);
  }
  // はじいた消しゴムが何かに当たったら、ふだんの空気抵抗に戻す
  function endGlide(pairs, attacker) {
    if (!attacker.plugin.gliding) return;
    for (const pair of pairs) {
      if (pair.bodyA.parent !== attacker && pair.bodyB.parent !== attacker) continue;
      attacker.plugin.gliding = false;
      attacker.frictionAir = Math.max(attacker.frictionAir, airOf(attacker));
      return;
    }
  }

  // 大きさの倍率を入れた消しゴムの形（手の位置やつかめる範囲に使う）
  function sizeOf(b) {
    const t = b.plugin.type;
    const s = b.plugin.scale || 1;
    return s === 1 ? t : { ...t, w: t.w * s, h: t.h * s };
  }

  // 弱点：4つの辺の真ん中と4つの角のどれか1か所。位置は消しゴムの中心から見た（回転前の）座標
  // 最初は相手のほうを向いた3か所（正面の辺と正面の2つの角）には出さない。出すと先手がパワー最大で
  // まっすぐはじくだけで黒滅が決まり、1手目で1本が終わってしまうため（#61）。
  // index を渡すとその番号の候補にする（オンライン対戦では部屋をつくった側が 0〜4 を決めて送る）
  const WEAK_START = [
    [1, 2, 3, 5, 7], // プレイヤー1（左にいて右を向く）：右の辺(0)・右の角(4, 6)を除く
    [0, 2, 3, 4, 6], // プレイヤー2（右にいて左を向く）：左の辺(1)・左の角(5, 7)を除く
  ];
  function randomWeak(t, index, player) {
    const r = WEAK_SIZE * Math.sqrt(t.w * t.h);
    const cx = t.w / 2 - t.chamfer * 0.29; // 角は丸めてあるので、丸みの一番外側を角とみなす
    const cy = t.h / 2 - t.chamfer * 0.29;
    const spots = [
      { x: t.w / 2, y: 0 }, { x: -t.w / 2, y: 0 }, { x: 0, y: t.h / 2 }, { x: 0, y: -t.h / 2 },
      { x: cx, y: cy }, { x: -cx, y: cy }, { x: cx, y: -cy }, { x: -cx, y: -cy },
    ];
    const allowed = WEAK_START[player];
    const pick = index !== undefined ? index : Math.floor(Math.random() * allowed.length);
    const s = spots[allowed[pick % allowed.length]];
    return { x: s.x, y: s.y, r };
  }

  function makeEraser(i, weakIndex) {
    const p = PLAYERS[i];
    const t = chosen[i];
    const body = Bodies.rectangle(p.start.x, p.start.y, t.w, t.h, {
      chamfer: { radius: t.chamfer }, // 角を少し丸める
      density: t.density,             // 重さ
      friction: 0.2,
      frictionAir: t.frictionAir,     // 机との摩擦の代わり。これで自然に減速する
      restitution: t.restitution,     // 跳ね返り
      label: `eraser-${i}`,
    });
    body.plugin.player = i;
    body.plugin.type = t;
    body.plugin.fallen = false;
    body.plugin.weak = randomWeak(t, weakIndex, i);
    body.plugin.weakBase = body.plugin.weak; // 陣取りモードで大きくなったときの元の弱点
    body.plugin.scale = 1;
    body.plugin.kasu = 0;
    body.plugin.air = t.frictionAir;
    return body;
  }

  // opts = { weak: [弱点の場所, 弱点の場所], first: 先手 }（オンライン対戦のとき。ふだんは省略）
  function resetGame(opts = {}) {
    const carried = opts.keepBlack ? jin.black.map((v) => v * CARRY_BLACK) : null; // 3本先取の続きなら穢れを半分引き継ぐ（#71）
    erasers.forEach((b) => Composite.remove(engine.world, b));
    fx.clear();
    fx.clearWeak();
    clearTimeout(resultTimer);
    runner.enabled = true;
    const weak = opts.weak || [];
    erasers = [makeEraser(0, weak[0]), makeEraser(1, weak[1])];
    Composite.add(engine.world, erasers);
    view.setErasers(erasers);
    erasers.forEach((b, i) => fx.attachWeak(i, b.plugin.weak, view.eraserDepth(b.plugin.type)));
    // 落書きと黒ずみ・白滅は、はじき落としにも入れる（#29）。陣取りの決まりは陣取りだけ
    jin.start(erasers, { full: isJintori(), black: carried, round });
    if (!isJintori()) jin.setSeries(`${wins[0]} - ${wins[1]}（${SERIES_WIN}本先取）`);
    turn = null;
    turnNo = 0;
    pendingSettle = null;
    retryBtn.hidden = false;
    current = opts.first || 0;
    phase = 'aim';
    drag = null;
    shot = null;
    flick = null;
    stillFrames = 0;
    resultEl.hidden = true;
    matchId++;
    updateTurnLabel();
  }

  function updateTurnLabel() {
    const name = PLAYERS[current].name;
    if ((phase === 'moving' && turn && turn.liberate) || phase === 'liberate') turnEl.textContent = `${name}：白滅！`;
    else if (phase === 'moving' || phase === 'flick') turnEl.textContent = `${name}がはじいた！`;
    else if (phase === 'waiting') turnEl.textContent = '相手の画面と位置を合わせています…';
    else if (phase === 'grading') turnEl.textContent = online ? '先生が採点しています…' : `先生が採点中…（${matchMedia('(hover: none)').matches ? 'タップ' : 'クリック'}で次へ）`;
    else if (isAutoTurn() && shot && shot.stage === 'power') turnEl.textContent = `${name}：パワーをためている…`;
    else if (isAutoTurn() && shot && shot.stage === 'spin') turnEl.textContent = `${name}：回転を決めている…`;
    else if (isAutoTurn() && drag) turnEl.textContent = `${name}：ねらっている…`;
    else if (isCpuTurn()) turnEl.textContent = `${name}の番（考え中…）`;
    else if (isRemoteTurn()) turnEl.textContent = `${name}の番（待っています…）`;
    else if (shot && shot.stage === 'power') turnEl.textContent = `${name}：タップでパワーを決める`;
    else if (shot && shot.stage === 'spin') turnEl.textContent = `${name}：タップで回転を決める`;
    else if (drag) turnEl.textContent = `${name}：はなすと強さゲージ`;
    else turnEl.textContent = `${name}の番`;
    turnEl.classList.toggle('p2', current === 1);
    turnEl.classList.toggle('moving', ['moving', 'flick', 'waiting', 'grading', 'liberate'].includes(phase));
  }

  // ---- 入力（マウス・タッチ共通のポインターイベント） ----
  // 画面上の位置を、机の上（消しゴムの厚みの真ん中あたりの高さ）の座標に直す
  const PICK_HEIGHT = 9;
  let lastPoint = { x: DESK.x, y: DESK.y };
  function toWorld(evt) {
    const p = view.pick(evt.clientX, evt.clientY, PICK_HEIGHT);
    if (p) lastPoint = p; // 空のほう（机の奥の遠く）を指したときは直前の位置を使う
    return lastPoint;
  }

  // 引いた向きの逆向き（飛ぶ向き）の単位ベクトル。短すぎるときは null
  function aimDirection(body, point) {
    const pull = Vector.sub(body.position, point);
    if (Vector.magnitude(pull) < MIN_PULL) return null;
    return Vector.normalise(pull);
  }

  // 往復するゲージの値。三角波で 0→1→0 をくり返す（offset は開始位置のずらし）
  function triangle(elapsed, period, offset = 0) {
    const f = (elapsed / period + offset) % 1;
    return 1 - Math.abs(1 - 2 * f);
  }
  function powerValue(now) {           // 0〜1。0から始まる
    return triangle(now - shot.t0, POWER_GAUGE_PERIOD);
  }
  function spinValue(now) {            // -1（左回り）〜1（右回り）。中央の0から右へ動き出す
    return triangle(now - shot.t0, SPIN_GAUGE_PERIOD, 0.25) * 2 - 1;
  }

  // 指でも押しやすいよう、消しゴム本体より少し広い範囲（目印の輪）でつかめる
  function grabRadius(body) {
    return Math.max(sizeOf(body).w * 0.6, 48);
  }
  function canGrab(body, point) {
    return Query.point([body], point).length > 0
      || Vector.magnitude(Vector.sub(body.position, point)) <= grabRadius(body);
  }

  canvas.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0) return; // つかめるのは左ボタン（タッチ・ペンも0）だけ（#138）
    if (phase !== 'aim' || drag || shot || isAutoTurn()) return;
    const point = toWorld(evt);
    const mine = erasers[current];
    // 手番のプレイヤーの消しゴム（まわりの輪の中）を押したときだけドラッグ開始
    if (!canGrab(mine, point)) return;
    drag = { pointerId: evt.pointerId, point };
    updateTurnLabel();
    canvas.setPointerCapture(evt.pointerId);
    canvas.style.cursor = 'grabbing';
    evt.preventDefault();
  });

  canvas.addEventListener('pointermove', (evt) => {
    if (drag && evt.pointerId === drag.pointerId) {
      drag.point = toWorld(evt);
      netSend('aim', drag.point);
      return;
    }
    // ドラッグしていないときは、つかめる消しゴムの上でカーソルを変える
    if (isAutoTurn()) {
      canvas.style.cursor = 'default';
    } else if (shot) {
      canvas.style.cursor = 'pointer';
    } else if (phase === 'aim') {
      const over = canGrab(erasers[current], toWorld(evt));
      canvas.style.cursor = over ? 'grab' : 'default';
    } else {
      canvas.style.cursor = 'default';
    }
  });

  // ドラッグを離したら向きを固定し、パワーゲージを動かし始める
  function endDrag(evt, ok) {
    if (!drag || evt.pointerId !== drag.pointerId) return;
    const dir = aimDirection(erasers[current], toWorld(evt));
    drag = null;
    canvas.style.cursor = 'default';
    if (!ok || !dir) { netSend('aim', null); updateTurnLabel(); return; } // ほとんど引いていなければ取り消し
    shot = { stage: 'power', dir, power: 0, t0: performance.now() };
    netSend('release', { dir });
    updateTurnLabel();
  }

  canvas.addEventListener('pointerup', (evt) => endDrag(evt, true));
  canvas.addEventListener('pointercancel', (evt) => endDrag(evt, false));

  // ゲージを止める：1回目でパワー、2回目で回転が決まり、はじく
  function stopGauge() {
    if (!shot || phase !== 'aim') return;
    const now = performance.now();
    if (shot.stage === 'power') {
      shot.power = powerValue(now);
      shot.stage = 'spin';
      shot.t0 = now;
      netSend('power', { power: shot.power });
      updateTurnLabel();
      return;
    }
    // 回転も決まったら、手が指で弾くアニメーションを始める（当たった瞬間に飛ぶ）
    const spin = spinValue(now);
    // オンライン対戦では、はじく直前の位置もいっしょに送る（相手の画面とそろえるため）
    netSend('shot', { dir: shot.dir, power: shot.power, spin, state: snapshot(), turnNo: turnNo + 1 });
    startFlick(now, shot.dir, shot.power, spin);
  }

  // open = true なら出だしでも黒滅を封じない（開発用の確認機能だけが使う）
  function startFlick(now, dir, power, spin, open = false) {
    const body = erasers[current];
    turnNo++;
    flick = {
      t0: now,
      body,
      x: body.position.x,
      y: body.position.y,
      angle: body.angle,
      dir,
      velocity: Vector.mult(dir, power * maxSpeedAt(turnNo)),
      spin: spin * MAX_SPIN,
      power,
      player: current,
      open,
      hit: false,
    };
    shot = null;
    phase = 'flick';
    updateTurnLabel();
  }

  // 指が当たったら消しゴムを飛ばす
  function hitEraser() {
    Body.setVelocity(flick.body, flick.velocity);
    Body.setAngularVelocity(flick.body, flick.spin);
    flick.hit = true;
    turn = { player: flick.player, maxPower: flick.power >= MAX_POWER && (flick.open || !isSealed(turnNo)), contact: false, zesshou: false };
    erasers.forEach((b) => {
      b.plugin.travel = 0;
      b.plugin.lastPos = { x: b.position.x, y: b.position.y };
      b.frictionAir = airOf(b);
      b.plugin.gliding = false;
    });
    flick.body.frictionAir = glideAirOf(flick.body);
    flick.body.plugin.gliding = true;
    jin.beginTurn(erasers);
    fx.setWeakBoost(false);
    phase = 'moving';
    stillFrames = 0;
    updateTurnLabel();
  }

  // ゲージ操作をやめて、向きを決めるところからやり直す
  function cancelShot() {
    if (!shot) return;
    shot = null;
    netSend('cancel', null);
    updateTurnLabel();
  }

  // 陣取りの先生の採点は、机をタップ・クリック（または Space/Enter）で飛ばせる（#57）。
  // オンライン対戦は2台の進み方をそろえるため飛ばさない
  function skipGrading() {
    if (phase !== 'grading' || online) return false;
    return jin.skipGrade();
  }
  window.addEventListener('pointerdown', (evt) => {
    if (phase !== 'grading' || evt.button !== 0 || evt.target.closest('button, a, .rules-overlay')) return;
    if (!evt.target.closest('#stage')) return;
    if (skipGrading()) evt.preventDefault();
  });
  window.addEventListener('keydown', (evt) => {
    if (phase !== 'grading' || evt.repeat || (evt.key !== ' ' && evt.key !== 'Enter')) return;
    if (skipGrading()) evt.preventDefault();
  });

  // ゲージはページのどこをタップ・クリックしても止められる（ボタンの上は除く）
  window.addEventListener('pointerdown', (evt) => {
    if (!shot || isAutoTurn() || evt.target.closest('button')) return;
    if (evt.button === 2) { cancelShot(); return; } // 右クリックはやり直し
    if (evt.button !== 0) return;
    evt.preventDefault();
    stopGauge();
  });
  // 机の上では右クリックのメニューを出さない（引っぱっている途中や、やり直しの右クリックで重なるため #138）
  canvas.addEventListener('contextmenu', (evt) => evt.preventDefault());
  window.addEventListener('keydown', (evt) => {
    if (!shot || isAutoTurn()) return;
    if (evt.key === ' ' || evt.key === 'Enter') {
      evt.preventDefault();
      if (!evt.repeat) stopGauge();
    } else if (evt.key === 'Escape') {
      cancelShot();
    }
  });

  // ---- 毎フレームの判定 ----
  // 陣取りモードで大きくなった消しゴムは、そのぶん机のふちの手前で落ちる（はみ出しやすい）
  function isOffDesk(body) {
    const { x, y } = body.position;
    const m = ((body.plugin.scale || 1) - 1) * body.plugin.type.h * 0.6;
    return x < DESK_LEFT + m || x > DESK_RIGHT - m || y < DESK_TOP + m || y > DESK_BOTTOM - m;
  }

  // 回転している消しゴムは、回転の向きへ少しずつ進路が曲がる
  // （右回りなら進行方向の右へ、左回りなら左へ。回転が弱まると曲がりも弱まる）
  Events.on(engine, 'beforeUpdate', () => {
    if (phase === 'flick' && flick && !flick.hit && performance.now() - flick.t0 >= FLICK_HIT) hitEraser();
    if (phase !== 'moving') return;
    curveBySpin(erasers);
  });

  // CPUの先読み（simulateShot）でも同じ決まりを使うので、関数に分けてある
  function curveBySpin(bodies) {
    if (SPIN_CURVE === 0) return;
    bodies.forEach((b) => {
      if (b.plugin.fallen || b.speed < STOP_SPEED) return;
      const turn = b.angularVelocity * SPIN_CURVE;
      if (turn === 0) return;
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      const v = b.velocity;
      Body.setVelocity(b, { x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos });
    });
  }

  // ---- 弱点と黒滅（#17） ----
  // はじいた消しゴムが相手に最初に当たった瞬間だけ調べる。
  // パワー最大で、ぶつかった点が相手の弱点の円の中なら黒滅
  Events.on(engine, 'collisionStart', (evt) => {
    if (phase !== 'moving' || !turn) return;
    endGlide(evt.pairs, erasers[turn.player]);
    if (turn.contact) {
      jin.onCollision(evt.pairs, turn, erasers);
      return;
    }
    const attacker = erasers[turn.player];
    const target = erasers[1 - turn.player];
    const point = firstContact(evt.pairs, turn, attacker, target);
    if (point) startZesshou(attacker, target, point);
    else jin.onCollision(evt.pairs, turn, erasers);
  });

  // はじいた消しゴムと相手が初めて当たったら st.contact を立て、黒滅になる当たり方ならその点を返す
  function firstContact(pairs, st, attacker, target) {
    for (const pair of pairs) {
      const a = pair.bodyA.parent;
      const b = pair.bodyB.parent;
      if (!((a === attacker && b === target) || (a === target && b === attacker))) continue;
      st.contact = true;
      if (!st.maxPower) return null;
      const point = contactPoint(pair.collision);
      return point && isWeakHit(target, point) ? point : null;
    }
    return null;
  }

  // ぶつかった点（めり込んだ頂点の平均）
  function contactPoint(collision) {
    const n = collision.supportCount !== undefined ? collision.supportCount : collision.supports.length;
    if (!n) return null;
    let x = 0;
    let y = 0;
    for (let i = 0; i < n; i++) {
      x += collision.supports[i].x;
      y += collision.supports[i].y;
    }
    return { x: x / n, y: y / n };
  }

  // 世界の点を消しゴムの中心・向きを基準にした座標に直し、弱点の円の中か調べる
  function isWeakHit(body, point) {
    const local = Vector.rotate(Vector.sub(point, body.position), -body.angle);
    const w = body.plugin.weak;
    return Vector.magnitude(Vector.sub(local, w)) <= w.r + WEAK_MARGIN;
  }

  // 時間を止めて演出し、止まった時間が明けた瞬間に相手を吹き飛ばす
  function startZesshou(attacker, target, point) {
    // 穢れが満タン（開放可能）の相手に黒滅を決めると、黒滅のかわりに大技「絶消」になる（#39）
    if (jin.canPurge(target.plugin.player)) {
      startPurge(attacker, target, point);
      return;
    }
    turn.zesshou = true;
    runner.enabled = false;
    const dir = zesshouDir(attacker, target);
    jin.onZesshou(attacker, target);
    fx.zesshou({
      at: point,
      target,
      freezeMs: ZESSHOU_FREEZE,
      onRelease: () => {
        zesshouLaunch(attacker, target, dir);
        runner.enabled = true;
      },
    });
  }

  // ---- 絶消（#39） ----
  // 時が止まり、光も音も消えたあと、机の上の何もかも（落書き・陣地・消しカス・定規）とふたりの穢れが消えている。
  // 相手はそこまで吹き飛ばない（一撃で落ちない決まりも効く）。放った側は反動でかなり小さくなる
  // 相手を机の外のはるか遠くへ消し飛ばす（姿も消す）。オンライン対戦でも同じ位置になるよう乱数は使わない
  function blowAway(target, dir) {
    Body.setPosition(target, Vector.add(target.position, Vector.mult(dir, 2000)));
    Body.setVelocity(target, { x: 0, y: 0 });
    Body.setAngularVelocity(target, 0);
    target.plugin.fallen = true;
    target.collisionFilter.mask = 0;
    const g = view.eraserObject(target.plugin.player);
    if (g) g.visible = false;
  }
  function startPurge(attacker, target, point) {
    turn.zesshou = true;
    turn.purge = true;
    runner.enabled = false;
    const dir = zesshouDir(attacker, target);
    const id = matchId;
    fx.purge({
      at: point,
      target,
      attacker,
      push: !isAutoTurn(), // 「消しゴムで消せ！」をタップするのは、はじいた本人だけ（CPU・相手の画面では自動で進む）
      onDark: () => {
        if (id !== matchId) return;
        jin.purge(attacker, target);
        blowAway(target, dir); // 相手の消しゴムも消し飛ぶ（机と自分だけが残る）→ 勝ちが決まる
        updateTurnLabel();
      },
      onRelease: () => {
        if (id !== matchId) return;
        // 音と光が戻ったら、先生の大褒め（PERFECT!）を見せてから時が動き出す
        jin.perfect(() => {
          if (id !== matchId) return;
          // 勝ちはもう決まっているので、残った消しゴムはその場で止めて、すぐ結果を出す（#69）
          Body.setVelocity(attacker, { x: 0, y: 0 });
          Body.setAngularVelocity(attacker, 0);
          runner.enabled = true;
        });
      },
    });
  }

  // 吹き飛ぶ向き（相手から見て、はじいた消しゴムの反対側と進んできた向きの間）
  function zesshouDir(attacker, target) {
    const away = Vector.normalise(Vector.sub(target.position, attacker.position));
    const along = attacker.speed > 0.1 ? Vector.normalise(attacker.velocity) : away;
    return Vector.normalise(Vector.add(away, along));
  }

  function zesshouLaunch(attacker, target, dir) {
    const jintori = isJintori();
    if (!jintori) target.frictionAir = ZESSHOU_AIR;
    Body.setVelocity(target, Vector.mult(dir, jintori ? JIN_ZESSHOU_SPEED : ZESSHOU_SPEED));
    // 回る向きは、はじいた消しゴムが進んできた向きで決める（オンライン対戦で両方の画面がそろうよう乱数は使わない）
    const cross = dir.x * attacker.velocity.y - dir.y * attacker.velocity.x;
    Body.setAngularVelocity(target, (cross < 0 ? -1 : 1) * 0.35);
    // はじいた側は反動でほぼ止まる（一緒に落ちて引き分けにならないように）
    Body.setVelocity(attacker, Vector.mult(attacker.velocity, 0.15));
    Body.setAngularVelocity(attacker, attacker.angularVelocity * 0.3);
  }

  // ---- 一撃で落ちないための調整（#18） ----
  // 当てられた側がこのターンに動いた道のりを数え、残りの道のりで止まりきれる速さになるよう
  // 空気抵抗を強める（勢いよく飛び出して、ふちの手前でぐっと止まる）。黒滅のときはかけない
  function limitKnock() {
    // 白滅はふつうの上限なしで吹き飛ばす。陣取りの黒滅は上限あり（削る技なので）
    if (!turn || turn.liberate || (turn.zesshou && !turn.purge && !isJintori())) return;
    limitKnockOf(erasers[1 - turn.player]);
  }

  function limitKnockOf(t) {
    if (t.plugin.fallen) return;
    t.plugin.travel += Vector.magnitude(Vector.sub(t.position, t.plugin.lastPos));
    t.plugin.lastPos = { x: t.position.x, y: t.position.y };
    const remain = Math.max(0, KNOCK_RANGE - t.plugin.travel);
    const v = t.speed;
    if (v < 1e-3) return;
    if (v >= remain) {
      // 1フレームで残りを越えてしまう速さなら、速さそのものを落とす
      Body.setVelocity(t, Vector.mult(t.velocity, (remain * 0.5) / v));
      t.frictionAir = 0.5;
      return;
    }
    // 空気抵抗 fa のとき、これから進む道のりは およそ v × (1 - fa) / fa
    const base = airOf(t);
    const need = v / (remain + v);
    t.frictionAir = Math.max(base, need);
  }

  Events.on(engine, 'afterUpdate', () => {
    if (phase !== 'moving') return;
    limitKnock();

    markFallen(erasers);
    jin.step(erasers);

    // 机に残っている消しゴムがすべて止まるまで待つ（スロー演出の間は待つ）
    stillFrames = anyMoving(erasers) || jin.busy ? 0 : stillFrames + 1;
    if (stillFrames < 10) return;

    // 落ちたものも含め、すべてその場で止める
    erasers.forEach((b) => {
      Body.setVelocity(b, { x: 0, y: 0 });
      Body.setAngularVelocity(b, 0);
      b.frictionAir = airOf(b);
    });
    if (online) {
      // オンライン対戦：はじいた側の画面の結果を正とする。
      // はじいた側は止まった位置を相手に送り、相手はそれを受け取ってから（位置を合わせて）ターンを終える
      if (isRemoteTurn()) {
        phase = 'waiting';
        updateTurnLabel();
        applyPendingSettle();
        return;
      }
      // 陣取りでは、陣地・消しカス・大きさ・採点の材料もいっしょに送る（#31）
      netSend('settle', { turnNo, state: snapshot(), jin: jin.active ? jin.exportState() : null }); // 絶消で小さくなった大きさも、はじき落としでそろえる（#39）
    }
    finishTurn();
  });

  // ---- オンライン対戦の位置合わせ（#23） ----
  function snapshot() {
    // bk = 黒ずみ（#29）。打ち終わりに相手の画面とそろえる
    return erasers.map((b, i) => ({ x: b.position.x, y: b.position.y, a: b.angle, f: b.plugin.fallen, bk: jin.black[i] }));
  }

  // 送られてきた位置・向き・落ちたかどうかに合わせる（動きは止める）
  function applyState(state) {
    let revived = false;
    state.forEach((s, i) => {
      const b = erasers[i];
      if (!b) return;
      Body.setPosition(b, { x: s.x, y: s.y });
      Body.setAngle(b, s.a);
      Body.setVelocity(b, { x: 0, y: 0 });
      Body.setAngularVelocity(b, 0);
      b.frictionAir = airOf(b);
      if (typeof s.bk === 'number') jin.setBlack(i, s.bk);
      if (s.f && !b.plugin.fallen) {
        b.plugin.fallen = true;
        b.collisionFilter.mask = 0;
      } else if (!s.f && b.plugin.fallen) {
        // こちらの画面でだけ落ちていた：机の上に戻す
        b.plugin.fallen = false;
        b.collisionFilter.mask = 0xFFFFFFFF;
        revived = true;
      }
    });
    if (revived) {
      view.setErasers(erasers);
      fx.clearWeak();
      erasers.forEach((b, i) => fx.attachWeak(i, b.plugin.weak, view.eraserDepth(b.plugin.type)));
    }
  }

  function applyPendingSettle() {
    if (phase !== 'waiting' || !pendingSettle || pendingSettle.turnNo !== turnNo) return;
    // 動作確認用：こちらで計算した位置と、はじいた側の位置のずれ（いちばん大きいもの）
    window.__drift = Math.max(window.__drift || 0, ...pendingSettle.state.map((s, i) => Math.hypot(s.x - erasers[i].position.x, s.y - erasers[i].position.y)));
    applyState(pendingSettle.state);
    if (pendingSettle.jin) jin.importState(pendingSettle.jin, erasers);
    pendingSettle = null;
    finishTurn();
  }

  // net.js が相手の操作を届ける窓口。相手の番の間だけ受け付ける
  window.keshigomuOnline = {
    receive(kind, d) {
      if (!online) return;
      if (kind === 'settle') {
        pendingSettle = d;
        applyPendingSettle();
        return;
      }
      if (phase !== 'aim' || !isRemoteTurn()) return;
      if (kind === 'aim') {
        drag = d ? { pointerId: 'remote', point: d } : null;
      } else if (kind === 'release') {
        drag = null;
        shot = { stage: 'power', dir: d.dir, power: 0, t0: performance.now() };
      } else if (kind === 'power') {
        if (!shot) return;
        shot.power = d.power;
        shot.stage = 'spin';
        shot.t0 = performance.now();
      } else if (kind === 'cancel') {
        shot = null;
      } else if (kind === 'liberate') {
        drag = null;
        shot = null;
        if (d.turnNo !== turnNo + 1) return;
        applyState(d.state);
        liberate();
        return;
      } else if (kind === 'shot') {
        drag = null;
        if (d.turnNo !== turnNo + 1) return;
        applyState(d.state);
        startFlick(performance.now(), d.dir, d.power, d.spin, !!d.open);
        return;
      }
      updateTurnLabel();
    },
  };

  // 中心が机の外に出たら「落ちた」
  function markFallen(bodies) {
    bodies.forEach((b) => {
      if (!b.plugin.fallen && isOffDesk(b)) {
        b.plugin.fallen = true;
        // 落ちた消しゴムは他とぶつからないようにし、床へ落ちたように見せる
        b.collisionFilter.mask = 0;
      }
    });
  }

  function anyMoving(bodies) {
    return bodies.some((b) => !b.plugin.fallen
      && (b.speed > STOP_SPEED || Math.abs(b.angularSpeed) > STOP_ANGULAR));
  }

  function finishTurn() {
    const mineFell = erasers[current].plugin.fallen;
    const theirsFell = erasers[1 - current].plugin.fallen;

    if (mineFell && theirsFell) {
      roundEnd(undefined);
    } else if (theirsFell) {
      roundEnd(current, turn && turn.purge ? '絶消！' : turn && turn.zesshou ? '黒滅！' : turn && turn.liberate ? '白滅！' : '場外！', 'out');
    } else if (mineFell) {
      // 自分だけ落ちた（自滅）＝相手の勝ち
      roundEnd(1 - current, '自滅…', 'self');
    } else if (isJintori()) {
      // 陣取り：先生の採点を見せてから次の番へ。制限ターンが終わったら消した面積で勝負
      phase = 'grading';
      updateTurnLabel();
      const id = matchId;
      jin.grade(() => {
        if (id !== matchId || phase !== 'grading') return;
        if (jin.shotsLeft <= 0) finishJintori();
        else nextTurn();
      });
    } else {
      nextTurn();
    }
  }

  function nextTurn() {
    current = 1 - current;
    phase = 'aim';
    turn = null;
    updateTurnLabel();
  }

  // ---- 白滅（陣取りモード #27） ----
  // 消しゴムが真っ黒なら、はじく代わりに放てる（その番の行動になる）
  function canLiberateNow() {
    return phase === 'aim' && !drag && !shot && !flick && jin.canLiberate(current);
  }
  function liberate() {
    if (!canLiberateNow()) return false;
    turnNo++;
    turn = { player: current, maxPower: false, contact: true, zesshou: false, liberate: true };
    erasers.forEach((b) => {
      b.plugin.travel = 0;
      b.plugin.lastPos = { x: b.position.x, y: b.position.y };
      b.frictionAir = airOf(b);
    });
    jin.beginTurn(erasers);
    phase = 'liberate';
    updateTurnLabel();
    const id = matchId;
    jin.liberate(current, erasers, (stop) => { runner.enabled = !stop; }, () => {
      if (id !== matchId) return;
      phase = 'moving';
      stillFrames = 0;
      updateTurnLabel();
    });
    return true;
  }
  const libBtn = document.getElementById('liberate');
  libBtn.addEventListener('click', () => {
    if (isAutoTurn() || !canLiberateNow()) return;
    // オンライン対戦では、放つ直前の位置といっしょに相手へ送る
    netSend('liberate', { state: snapshot(), turnNo: turnNo + 1 });
    liberate();
  });

  function finishJintori() {
    const [a, b] = jin.scores;
    const note = `${a.toFixed(1)}% 対 ${b.toFixed(1)}%`;
    if (Math.abs(a - b) < 0.05) showResult('引き分け！', undefined, note);
    else {
      const w = a > b ? 0 : 1;
      showResult(`${PLAYERS[w].name}の勝ち！`, w, note);
    }
  }

  // ---- CPUの先読み ----
  // 今の盤面を別の物理世界に写して、「この向き・パワー・回転ではじいたらどうなるか」を最後まで計算する。
  // 本物の試合と同じ決まり（回転で曲がる・一撃で落ちない・弱点で黒滅）を使う。
  // CPUはこの結果を見てはじき方を選ぶが、実際にはじくときは人間と同じくゲージを止めて打つ。
  const simEngine = Engine.create();
  simEngine.gravity.x = 0;
  simEngine.gravity.y = 0;
  let simState = null;
  Events.on(simEngine, 'collisionStart', (evt) => {
    const st = simState;
    if (!st) return;
    endGlide(evt.pairs, st.bodies[st.player]);
    if (st.contact) return;
    const point = firstContact(evt.pairs, st, st.bodies[st.player], st.bodies[1 - st.player]);
    if (point) {
      st.zesshou = true;
      st.zesshouDir = zesshouDir(st.bodies[st.player], st.bodies[1 - st.player]);
    }
  });

  function cloneEraser(src) {
    const t = src.plugin.type;
    const b = Bodies.rectangle(src.position.x, src.position.y, t.w, t.h, {
      chamfer: { radius: t.chamfer },
      density: t.density,
      friction: 0.2,
      frictionAir: airOf(src),
      restitution: t.restitution,
    });
    // 陣取りモードで大きくなっていれば同じ大きさにする（向きは大きさをそろえてから）
    const sc = src.plugin.scale || 1;
    if (sc !== 1) Body.scale(b, sc, sc);
    Body.setAngle(b, src.angle);
    b.plugin.type = t;
    b.plugin.scale = sc;
    b.plugin.air = airOf(src);
    b.plugin.weak = src.plugin.weak;
    b.plugin.player = src.plugin.player;
    b.plugin.fallen = src.plugin.fallen;
    b.plugin.travel = 0;
    b.plugin.lastPos = { x: src.position.x, y: src.position.y };
    return b;
  }

  // player の消しゴムを dir（単位ベクトル）・power 0〜1・spin -1〜1 ではじいたときの結果
  function simulateShot(player, dir, power, spin) {
    Composite.clear(simEngine.world, false);
    Matter.Pairs.clear(simEngine.pairs);
    const bodies = erasers.map(cloneEraser);
    Composite.add(simEngine.world, bodies);
    Composite.add(simEngine.world, jin.fenceClones()); // 陣取りの定規の柵（#35）
    const st = { player, bodies, maxPower: power >= MAX_POWER && !isSealed(turnNo + 1), contact: false, zesshou: false, zesshouDir: null };
    simState = st;
    const me = bodies[player];
    const them = bodies[1 - player];
    Body.setVelocity(me, Vector.mult(dir, power * maxSpeedAt(turnNo + 1)));
    Body.setAngularVelocity(me, spin * MAX_SPIN);
    me.frictionAir = glideAirOf(me);
    me.plugin.gliding = true;
    jin.simStart(bodies); // 陣取りでは、通った道で消せる広さも数える（#100）
    let still = 0;
    let launched = false;
    let steps = 0;
    for (; steps < 900 && still < 10; steps++) {
      curveBySpin(bodies);
      Engine.update(simEngine, 1000 / 60);
      const purge = st.zesshou && jin.canPurge(1 - player); // 絶消は相手が消し飛んで勝ち（#46）
      if (purge) them.plugin.fallen = true;
      if (st.zesshou && !launched && !purge) {
        launched = true;
        zesshouLaunch(me, them, st.zesshouDir);
      } else if (!st.zesshou || purge || isJintori()) {
        limitKnockOf(them);
      }
      markFallen(bodies);
      jin.simStep(bodies);
      still = anyMoving(bodies) ? 0 : still + 1;
    }
    simState = null;
    return {
      contact: st.contact,
      zesshou: st.zesshou,
      selfFell: me.plugin.fallen,
      targetFell: them.plugin.fallen,
      self: { x: me.position.x, y: me.position.y, angle: me.angle },
      target: { x: them.position.x, y: them.position.y, angle: them.angle },
      area: jin.simArea(), // [プレイヤー1, プレイヤー2] がこの1手で新しく消す広さ（%）。はじき落としでは [0, 0]
      steps,
    };
  }

  // 消しゴムの中心から机のふちまでのいちばん近い距離
  function edgeDistance(p) {
    return Math.min(p.x - DESK_LEFT, DESK_RIGHT - p.x, p.y - DESK_TOP, DESK_BOTTOM - p.y);
  }

  // cpu.js が使う操作口。CPUも人間と同じ手順（向き→パワーゲージ→回転ゲージ）でしかはじけない
  window.keshigomuAI = {
    get matchId() { return matchId; },
    get cpuPlayer() { return cpuPlayer; },
    // CPUがはじき方を考え始めてよい状態か
    get ready() { return phase === 'aim' && isCpuTurn() && !drag && !shot && !flick; },
    // 白滅（陣取りモード）：放てるか・放つ
    get canLiberate() { return isCpuTurn() && canLiberateNow(); },
    liberate() { return isCpuTurn() && liberate(); },
    LIB_RANGE: 230,
    get phase() { return phase; },
    get jintori() { return isJintori(); },
    get shotsLeft() { return jin.shotsLeft; },
    get areas() { return jin.scores; },
    get stage() { return shot ? shot.stage : null; },
    get gaugeT0() { return shot ? shot.t0 : 0; },
    get erasers() { return erasers; },
    POWER_GAUGE_PERIOD,
    SPIN_GAUGE_PERIOD,
    MAX_POWER,
    // 次のはじきで黒滅をねらえるか（出だしは封じられている #136）
    get canZesshou() { return !isSealed(turnNo + 1); },
    simulate: simulateShot,
    edgeDistance,
    // 引っぱっている指の位置（手と点線が人間のときと同じように出る）
    setDrag(point) {
      if (phase !== 'aim' || !isCpuTurn() || shot) return false;
      drag = point ? { pointerId: 'cpu', point } : null;
      updateTurnLabel();
      return true;
    },
    // 指をはなして向きを決め、パワーゲージを動かし始める
    release(dir) {
      if (phase !== 'aim' || !isCpuTurn() || shot) return false;
      drag = null;
      shot = { stage: 'power', dir, power: 0, t0: performance.now() };
      updateTurnLabel();
      return true;
    },
    // ゲージを止める（そのときゲージが指している値になる）
    stopGauge() {
      if (!isCpuTurn()) return false;
      stopGauge();
      return true;
    },
  };

  // 1本の決着。陣取りは1本勝負、はじき落としは3本先取
  // fell: 'out'（相手を落とした）・'self'（自滅）。陣取りでは広さより落下が優先なのを書き添える（#72）
  function roundEnd(winner, note, fell) {
    if (isJintori()) {
      jin.syncHud();
      const [a, b] = jin.scores;
      // 言葉や数字の途中で折れないよう、かたまりごとに分けて渡す（#95）
      const area = `（広さ ${a.toFixed(1)}% 対 ${b.toFixed(1)}%）`;
      const sub = fell ? [`${PLAYERS[1 - winner].name}が机から落ちたので、`, '広さに関係なく決着', area]
        : winner === undefined ? ['両方とも机から落ちたので', '引き分け', area] : null;
      if (winner === undefined) showResult('引き分け！', undefined, undefined, sub);
      else showResult(`${PLAYERS[winner].name}の勝ち！`, winner, note, sub);
      return;
    }
    if (winner !== undefined) {
      wins[winner]++;
      lastLoser = 1 - winner;
    }
    const score = `${wins[0]} - ${wins[1]}`;
    jin.setSeries(`${score}（${SERIES_WIN}本先取）`);
    const champ = wins.findIndex((w) => w >= SERIES_WIN);
    if (champ >= 0) {
      retryBtn.textContent = 'もう一度';
      showResult(`${PLAYERS[champ].name}の勝ち！（${score}）`, champ, note);
    } else {
      retryBtn.textContent = `次の勝負へ（${round + 1}本目）`;
      if (winner === undefined) showResult(`引き分け（${score}）`);
      else showResult(`${PLAYERS[winner].name}が1本！（${score}）`, winner, note);
    }
  }
  function seriesOver() {
    return isJintori() || wins.some((w) => w >= SERIES_WIN);
  }

  // 結果の文字は1行で机の幅に収める（#87）。長いとき（CPUの名前＋技名＋点数）は文字を小さくする。
  // それでも小さくなりすぎるときだけ2行にする
  const RESULT_MIN_PX = 13;
  function fitResultText() {
    if (resultEl.hidden) return;
    const el = resultTextEl;
    el.style.fontSize = '';
    el.style.whiteSpace = 'nowrap';
    const room = resultEl.clientWidth * 0.94;
    const need = el.scrollWidth;
    if (room > 0 && need > room) {
      const base = parseFloat(getComputedStyle(el).fontSize);
      const fs = Math.floor(base * room / need * 10) / 10;
      el.style.fontSize = `${Math.max(RESULT_MIN_PX, fs)}px`;
      if (fs < RESULT_MIN_PX) el.style.whiteSpace = 'normal';
    }
  }
  if (window.ResizeObserver) new ResizeObserver(fitResultText).observe(resultEl);

  function showResult(text, winner, note, sub) {
    phase = 'over';
    window.dispatchEvent(new CustomEvent('keshigomu:result', { detail: { winner: winner === undefined ? -1 : winner } }));
    drag = null;
    shot = null;
    resultTextEl.textContent = note ? `${note} ${text}` : text;
    // sub はかたまりの配列。かたまりの中では折らず、折るならかたまりの切れ目で折る（#95）
    resultSubEl.replaceChildren(...(sub || []).map((chunk) => {
      const span = document.createElement('span');
      span.className = 'result-chunk';
      span.textContent = chunk;
      return span;
    }));
    resultSubEl.hidden = !sub;
    resultTextEl.style.color = winner === undefined ? '#fff' : PLAYERS[winner].color;
    turnEl.textContent = '決着！';
    turnEl.classList.remove('moving');
    const show = () => {
      resultEl.hidden = false;
      fitResultText();
      retryBtn.focus();
    };
    resultEl.classList.toggle('celebrate', winner !== undefined);
    if (winner === undefined) {
      show();
      return;
    }
    // 勝ったときは、まず勝利演出を見せてから結果とボタンを出す
    fx.victory({ winner: erasers[winner], name: PLAYERS[winner].name, color: PLAYERS[winner].color });
    clearTimeout(resultTimer);
    resultTimer = setTimeout(show, 1400);
  }

  retryBtn.addEventListener('click', () => {
    // オンライン対戦では相手といっしょに始め直す（net.js が弱点と先手を決めて keshigomu:start を出す）
    // 3本先取の途中なら次の本へ（穢れは半分引き継ぐ）。決着していたら0-0から始め直す
    const next = !seriesOver();
    if (online) {
      if (window.keshigomuNet) window.keshigomuNet.rematch(next);
      resultTextEl.textContent = '相手と始め直しています…';
      fitResultText();
      resultSubEl.hidden = true;
      return;
    }
    if (!next) wins = [0, 0];
    round = next ? round + 1 : 1;
    retryBtn.textContent = 'もう一度';
    resetGame({ keepBlack: next, first: isJintori() ? 0 : lastLoser }); // 次の本も「もう一度」も、直前に負けた側から（#137）
  });

  // オンライン対戦で相手との接続が切れた／相手が部屋を出た
  window.addEventListener('keshigomu:netlost', (evt) => {
    if (!online || phase === 'select') return;
    clearTimeout(resultTimer);
    fx.clear();
    phase = 'over';
    drag = null;
    shot = null;
    runner.enabled = true;
    online = null; // これ以降はこの画面だけの状態
    resultTextEl.textContent = evt.detail.text;
    resultTextEl.style.color = '#fff';
    resultEl.classList.remove('celebrate');
    retryBtn.hidden = true;
    resultEl.hidden = false;
    fitResultText();
    turnEl.textContent = '対戦終了';
    turnEl.classList.remove('moving');
  });

  // 選択画面（select.js）で「対戦スタート」が押されたら、選んだ消しゴムで始める
  // detail = { picks: [消しゴムの種類, 消しゴムの種類], cpu: CPUキャラ（ふたりで対戦なら null） }
  window.addEventListener('keshigomu:start', (evt) => {
    const { picks, cpu } = evt.detail;
    online = evt.detail.online ? { local: evt.detail.online.local } : null;
    // 縦向きの手前は、オンラインなら自分、ふたりやCPU対戦ならプレイヤー1（先手）
    nearPlayer = online ? online.local : 0;
    applyLayout();
    mode = evt.detail.mode === 'jintori' ? 'jintori' : 'classic';
    chosen = picks.map((id) => TYPES.find((t) => t.id === id) || TYPES[0]);
    cpuPlayer = cpu ? 1 : -1;
    if (online) {
      PLAYERS[online.local].name = 'あなた';
      PLAYERS[1 - online.local].name = 'あいて';
    } else {
      PLAYERS[0].name = cpu ? 'あなた' : 'プレイヤー1';
      PLAYERS[1].name = cpu ? cpu.name : 'プレイヤー2';
    }
    const next = !!evt.detail.next; // オンライン対戦の3本先取の続き
    if (!next) { wins = [0, 0]; lastLoser = 0; }
    round = next ? round + 1 : 1;
    retryBtn.textContent = 'もう一度';
    resetGame(online ? { weak: evt.detail.online.weak, first: evt.detail.online.first, keepBlack: next } : {});
  });

  // 「消しゴムを選び直す」で選択画面に戻るとき
  window.addEventListener('keshigomu:select', () => {
    fx.clear();
    jin.stop();
    clearTimeout(resultTimer);
    phase = 'select';
    online = null;
    matchId++;
    drag = null;
    shot = null;
    flick = null;
    resultEl.hidden = true;
  });

  // ---- 描画（毎フレーム）：3Dの机と消しゴム、手、オーバーレイ ----
  const SPIN_COLORS = { left: '#7c5cd6', right: '#d6a23a' };
  const SPIN_DEAD = 0.08; // 回転ゲージの中央付近は「まっすぐ」とみなす

  // 回転ゲージの値 → 曲がる向きの言葉
  function spinWord(spin) {
    if (Math.abs(spin) < SPIN_DEAD) return 'まっすぐ';
    return spin > 0 ? '右回り → 右へ曲がる' : '左回り → 左へ曲がる';
  }

  function eraserTop(b) {
    return view.eraserDepth(b.plugin.type) + 1;
  }

  // 机の上（高さ h）の点の並びを、画面上の線の道すじにする
  function deskPath(points, h) {
    ctx.beginPath();
    points.forEach((p, i) => {
      const s = view.project(p.x, p.y, h);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
  }

  // 机の上に寝かせた矢印（遠くほど小さく見える）
  function drawDeskArrow(from, to, color, width, h = 2) {
    const len = Vector.magnitude(Vector.sub(to, from));
    if (len < 1) return;
    const u = Vector.normalise(Vector.sub(to, from));
    const head = 14 + width * 1.4;
    const base = Vector.sub(to, Vector.mult(u, head * 0.8));
    const side = (a) => Vector.sub(to, Vector.mult(Vector.rotate(u, a), head));
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    deskPath([from, base], h);
    ctx.stroke();
    deskPath([to, side(0.45), side(-0.45)], h);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 回転ゲージの値のまま飛ばしたときの、ぶつからなかった場合のコース
  // （main.js の曲がり方と Matter.js の減速を同じ式でまねる）
  function predictPath(body, dir, power, spin) {
    const fa = glideAirOf(body); // ぶつからなかった場合のコースなので、ジャンボは当たるまでの空気抵抗（#64）
    let p = { x: body.position.x, y: body.position.y };
    let v = Vector.mult(dir, power * maxSpeedAt(turnNo + 1));
    let av = spin * MAX_SPIN;
    const pts = [p];
    for (let i = 0; i < 600 && Vector.magnitude(v) >= STOP_SPEED; i++) {
      const turn = av * SPIN_CURVE;
      const c = Math.cos(turn);
      const s = Math.sin(turn);
      v = Vector.mult({ x: v.x * c - v.y * s, y: v.x * s + v.y * c }, 1 - fa);
      av *= 1 - fa;
      p = Vector.add(p, v);
      if (p.x < DESK_LEFT || p.x > DESK_RIGHT || p.y < DESK_TOP || p.y > DESK_BOTTOM) {
        pts.push(p);
        return { pts, off: true };
      }
      if (i % 2 === 1) pts.push(p);
    }
    pts.push(p);
    return { pts, off: false };
  }

  // 予想コース：回転の色の点線。机から落ちるなら最後に×印
  // label を渡すと、止まる位置の横に言葉を添える（パワーを決めるときの「ここまで」）
  function drawPrediction(body, dir, power, spin, label) {
    const { pts, off } = predictPath(body, dir, power, spin);
    const color = Math.abs(spin) < SPIN_DEAD ? '#ffffff' : (spin > 0 ? SPIN_COLORS.right : SPIN_COLORS.left);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.setLineDash([2, 10]);
    ctx.lineWidth = 7;
    ctx.strokeStyle = 'rgba(40,25,10,0.35)';
    deskPath(pts, 1);
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.strokeStyle = color;
    deskPath(pts, 1);
    ctx.stroke();
    ctx.setLineDash([]);
    const end = view.project(pts[pts.length - 1].x, pts[pts.length - 1].y, 1);
    if (off) {
      ctx.strokeStyle = '#ff3b30';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(end.x - 8, end.y - 8);
      ctx.lineTo(end.x + 8, end.y + 8);
      ctx.moveTo(end.x + 8, end.y - 8);
      ctx.lineTo(end.x - 8, end.y + 8);
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.strokeStyle = 'rgba(40,25,10,0.6)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(end.x, end.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    // 止まる位置が消しゴムのすぐ近くなら言葉は出さない（消しゴムにかぶるため）
    const far = Vector.magnitude(Vector.sub(pts[pts.length - 1], body.position)) > grabRadius(body) + 20;
    if (label && (far || off)) {
      ctx.font = 'bold 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(40,25,10,0.75)';
      const text = off ? '落ちる！' : label;
      ctx.strokeText(text, end.x, end.y - 12);
      ctx.fillStyle = off ? '#ff6b60' : '#ffffff';
      ctx.fillText(text, end.x, end.y - 12);
    }
    ctx.restore();
  }

  // 消しゴムのまわりを回る矢印（回る向きと強さ）と、曲がる向きの言葉
  function drawSpinMarker(body, spin, now) {
    const r = grabRadius(body) + 6;
    const c = body.position;
    const h = 1;
    let label = 'まっすぐ';
    let color = '#ffffff';
    if (Math.abs(spin) >= SPIN_DEAD) {
      const sign = Math.sign(spin);
      color = sign > 0 ? SPIN_COLORS.right : SPIN_COLORS.left;
      label = spinWord(spin);
      // 画面で時計回り（右回り）は角度が増える向き。少しずつ回して「回っている」感じを出す
      const span = 0.6 + Math.abs(spin) * 2.2;
      // 手前側（画面の下側）に、回る向きへ進む弧を描く。少し伸び縮みさせて動きを出す
      const pulse = 0.12 * Math.sin(now / 160);
      const start = Math.atan2(view.nearDir.z, view.nearDir.x) - sign * (span / 2 + pulse);
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const a = start + sign * span * (i / 24);
        pts.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
      }
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineWidth = 9;
      ctx.strokeStyle = 'rgba(40,25,10,0.35)';
      deskPath(pts, h);
      ctx.stroke();
      ctx.lineWidth = 6;
      ctx.strokeStyle = color;
      deskPath(pts, h);
      ctx.stroke();
      ctx.restore();
      // 矢じり（円の接線の向き）
      const endA = start + sign * span;
      const tip = { x: c.x + Math.cos(endA) * r, y: c.y + Math.sin(endA) * r };
      const tangent = { x: -Math.sin(endA) * sign, y: Math.cos(endA) * sign };
      drawDeskArrow(Vector.sub(tip, Vector.mult(tangent, 2)), Vector.add(tip, Vector.mult(tangent, 6)), color, 6, h);
    }
    // 言葉は消しゴムの奥側（画面の上）に出す
    const top = view.project(c.x - view.nearDir.x * (r + 14), c.y - view.nearDir.z * (r + 14), eraserTop(body));
    ctx.save();
    ctx.font = 'bold 20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(40,25,10,0.75)';
    ctx.strokeText(label, top.x, top.y);
    ctx.fillStyle = color;
    ctx.fillText(label, top.x, top.y);
    ctx.restore();
  }

  function drawOverlay(now) {
    view.fitCanvas(canvas, dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SCREEN.w, SCREEN.h);
    libBtn.hidden = !(canLiberateNow() && !isAutoTurn());
    fx.setWeakSealed(isSealed(phase === 'aim' ? turnNo + 1 : turnNo));
    if (phase !== 'aim' || !erasers.length) return;
    const b = erasers[current];

    // 手番の消しゴムのまわりに目印の輪（机の上に描くので楕円に見える）
    if (!shot) {
      const r = grabRadius(b);
      const pts = [];
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        pts.push({ x: b.position.x + Math.cos(a) * r, y: b.position.y + Math.sin(a) * r });
      }
      ctx.save();
      ctx.strokeStyle = PLAYERS[current].color;
      ctx.lineWidth = 4;
      ctx.globalAlpha = 0.6 + 0.3 * Math.sin(now / 300);
      deskPath(pts, 1);
      ctx.stroke();
      ctx.restore();
    }

    // ドラッグ中：引いている線と、飛ぶ向きの矢印（強さはこの後のゲージで決める）
    if (drag) {
      const dir = aimDirection(b, drag.point);
      ctx.save();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 2;
      deskPath([b.position, drag.point], PICK_HEIGHT);
      ctx.stroke();
      ctx.restore();
      if (dir) drawDeskArrow(b.position, Vector.add(b.position, Vector.mult(dir, 120)), 'rgba(255,255,255,0.9)', 6);
    }

    // ゲージ操作中：向きの矢印（長さは一定、色＝パワー）とゲージ。
    // パワーを決めるときは「今止めたらここまで滑る」まっすぐのコース、回転を決めるときは曲がるコースを出す
    if (shot) {
      const power = shot.stage === 'power' ? powerValue(now) : shot.power;
      const spin = shot.stage === 'spin' ? spinValue(now) : 0;
      if (shot.stage === 'spin') {
        drawPrediction(b, shot.dir, power, spin);
        drawSpinMarker(b, spin, now);
      } else {
        const to = Vector.add(b.position, Vector.mult(shot.dir, 90));
        drawDeskArrow(b.position, to, powerColor(power), 8);
        if (power > 0.02) drawPrediction(b, shot.dir, power, 0, 'ここまで');
      }
      drawGauges(ctx, power, spin);
      fx.setWeakBoost(power >= MAX_POWER && !isSealed(turnNo + 1));
    } else {
      fx.setWeakBoost(false);
    }
  }

  // はじく手：狙っている間は指を曲げて構え、ゲージを止めると指で弾き、少しして持ち上がって消える
  function updateHand(now) {
    if (flick) {
      const t = now - flick.t0;
      if (t >= FLICK_END && flick.hit) {
        flick = null;
        view.setHand(null);
        return;
      }
      const release = FLICK_HIT - 110; // 指を放しはじめる時刻
      const curl = t < release ? 1 : Math.max(0, 1 - (t - release) / 110);
      const lift = Math.max(0, (t - 560) / (FLICK_END - 560));
      view.setHand({
        x: flick.x, y: flick.y, angle: flick.angle, type: sizeOf(flick.body),
        dir: flick.dir, curl, lift, alpha: 1 - lift, player: flick.player,
      });
      return;
    }
    const b = erasers[current];
    const dir = phase === 'aim' && b && (shot ? shot.dir : drag && aimDirection(b, drag.point));
    if (!dir) {
      view.setHand(null);
      return;
    }
    view.setHand({
      x: b.position.x, y: b.position.y, angle: b.angle, type: sizeOf(b),
      dir, curl: 1, lift: 0, alpha: 1, player: current,
    });
  }

  function frame(now) {
    updateHand(now);
    view.render(now);
    drawOverlay(now);
    requestAnimationFrame(frame);
  }

  // パワーで色を変える（黄→赤。最大付近で真っ赤）
  function powerColor(ratio) {
    return ratio >= 0.97 ? '#ff2a2a' : `hsl(${50 - ratio * 45}, 95%, 55%)`;
  }

  // 机の下の余白に、パワーゲージと回転ゲージを描く（画面の下から 72・44 の高さ）
  const GAUGE = { w: 360, h: 18 };
  function drawGauges(ctx, power, spin) {
    const { w, h } = GAUGE;
    const x = SCREEN.w / 2 - w / 2;
    GAUGE.powerY = SCREEN.h - 72;
    GAUGE.spinY = SCREEN.h - 44;
    const active = shot.stage;
    ctx.save();
    // 3Dの机の上でも読みやすいよう、ゲージの後ろに板を敷く
    ctx.fillStyle = 'rgba(255,250,240,0.88)';
    ctx.beginPath();
    ctx.roundRect(x - 78, GAUGE.powerY - 12, w + 136, GAUGE.spinY + h + 24 - (GAUGE.powerY - 12), 12);
    ctx.fill();
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    // パワー：左から右へ伸びるバー
    let y = GAUGE.powerY;
    ctx.globalAlpha = active === 'power' ? 1 : 0.75;
    drawTrack(ctx, x, y, w, h);
    ctx.fillStyle = powerColor(power);
    ctx.fillRect(x, y, w * power, h);
    ctx.fillStyle = '#3a2f25';
    ctx.textAlign = 'right';
    ctx.fillText('パワー', x - 10, y + h / 2);
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(power * 100)}%`, x + w + 10, y + h / 2);
    // 最大のときは、弱点に当てれば黒滅になることを知らせる。
    // はじき落としの1手目はパワーを決める間ずっと、力がひかえめなことを知らせる（#137）
    const soft = maxSpeedAt(turnNo + 1) < MAX_SPEED;
    const isMax = power >= MAX_POWER;
    if (isMax || (soft && active === 'power')) {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.font = 'bold 15px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(20,0,0,0.85)';
      const msg = soft ? '1手目は力ひかえめ'
        : isSealed(turnNo + 1) ? 'MAX！（黒滅はおたがい1回はじいてから）'
          : 'MAX！ 相手の光る弱点に当てると「黒滅」';
      ctx.strokeText(msg, x + w / 2, GAUGE.powerY - 16);
      ctx.fillStyle = isMax ? '#ff3b3b' : '#ffffff';
      ctx.fillText(msg, x + w / 2, GAUGE.powerY - 16);
      ctx.restore();
    }

    // 回転：中央から左右へ動くカーソル（パワーを決めるまでは薄く表示）
    y = GAUGE.spinY;
    ctx.globalAlpha = active === 'spin' ? 1 : 0.35;
    drawTrack(ctx, x, y, w, h);
    const cx = x + w / 2;
    const px = cx + spin * (w / 2);
    ctx.fillStyle = spin < 0 ? SPIN_COLORS.left : SPIN_COLORS.right;
    ctx.fillRect(Math.min(cx, px), y, Math.abs(px - cx), h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, y - 3, 2, h + 6); // 中央（回転なし）の目印
    ctx.fillStyle = '#3a2f25';
    ctx.fillRect(px - 3, y - 5, 6, h + 10); // カーソル
    ctx.textAlign = 'right';
    ctx.fillText('回転', x - 10, y + h / 2);
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('↺ 左回り・左へ曲がる', x, y + h + 12);
    ctx.textAlign = 'center';
    ctx.fillText('まっすぐ', cx, y + h + 12);
    ctx.textAlign = 'right';
    ctx.fillText('右へ曲がる・右回り ↻', x + w, y + h + 12);
    ctx.restore();
  }

  function drawTrack(ctx, x, y, w, h) {
    ctx.fillStyle = 'rgba(58,47,37,0.35)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#3a2f25';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
  }

  // ---- 起動（消しゴムを選ぶと resetGame で試合が始まる） ----
  requestAnimationFrame(frame);
  Runner.run(runner, engine);

  // 動作確認用（開発者ツールから状態を見られるようにする）
  // ---- 開発用の確認機能 ----
  // 試合中（自分の番）に、技を必ず出せる。ふつうの画面からは見えない
  const DEV = { on: false, keys: '', taps: [] };
  const devPanel = document.createElement('div');
  devPanel.className = 'dev-panel';
  devPanel.hidden = true;
  devPanel.innerHTML = '<button type="button" data-k="z">黒</button><button type="button" data-k="k">白</button>'
    + '<button type="button" data-k="f">絶</button><button type="button" data-k="x">×</button>';
  const devStage = document.getElementById('stage');
  devStage.append(devPanel);
  function devToggle() {
    DEV.on = !DEV.on;
    devPanel.hidden = !DEV.on;
  }
  function devReady() {
    return phase === 'aim' && !isAutoTurn() && !drag && !shot && !flick;
  }
  // 相手を机のまん中に置き、その弱点の正面から全力ではじく（必ず黒滅になる）
  function devZesshou() {
    if (!devReady()) return;
    const a = erasers[current];
    const t = erasers[1 - current];
    if (a.plugin.fallen || t.plugin.fallen) return;
    Body.setPosition(t, { x: DESK.x, y: DESK.y });
    Body.setVelocity(t, { x: 0, y: 0 });
    const w = Vector.rotate({ x: t.plugin.weak.x, y: t.plugin.weak.y }, t.angle);
    const n = Vector.magnitude(w) > 0.1 ? Vector.normalise(w) : { x: -1, y: 0 };
    const p = Vector.add(Vector.add(t.position, w), Vector.mult(n, 95));
    Body.setPosition(a, p);
    Body.setAngle(a, Math.atan2(n.y, n.x));
    Body.setVelocity(a, { x: 0, y: 0 });
    window.keshigomu.debugShoot(-n.x, -n.y, 1, 0, true);
  }
  function devCommand(k) {
    if (k === 'x') { devToggle(); return; }
    if (!devReady()) return;
    if (k === 'z') devZesshou();
    if (k === 'k') {
      jin.setBlack(current, 1);
      libBtn.click();
    }
    if (k === 'f') {
      jin.setBlack(1 - current, 1);
      devZesshou();
    }
  }
  devPanel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) devCommand(b.dataset.k);
  });
  // パソコン：試合中に「xyzzy」と打つと出し入れ。出ているあいだは 1 黒滅・2 白滅・3 絶消
  window.addEventListener('keydown', (e) => {
    if (devStage.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    if (DEV.on && ['1', '2', '3'].includes(e.key)) {
      devCommand({ 1: 'z', 2: 'k', 3: 'f' }[e.key]);
      return;
    }
    if (e.key.length !== 1) return;
    DEV.keys = (DEV.keys + e.key.toLowerCase()).slice(-5);
    if (DEV.keys === 'xyzzy') {
      DEV.keys = '';
      devToggle();
    }
  });
  // スマホ：試合中にタイトルを4秒以内に7回タップすると出し入れ
  const titleEl = document.querySelector('h1');
  if (titleEl) {
    titleEl.addEventListener('click', () => {
      if (devStage.hidden) return;
      const now = performance.now();
      DEV.taps = DEV.taps.filter((t) => now - t < 4000);
      DEV.taps.push(now);
      if (DEV.taps.length >= 7) {
        DEV.taps = [];
        devToggle();
      }
    });
  }

  window.keshigomu = {
    engine,
    get erasers() { return erasers; },
    get phase() { return phase; },
    get shot() { return shot; },
    get flick() { return flick; },
    get turn() { return turn; },
    get online() { return online; },
    get turnNo() { return turnNo; },
    get mode() { return mode; },
    get round() { return round; },
    jin,
    snapshot,
    runner,
    fx,
    // 動作確認用：向き (dx, dy)・パワー 0〜1・回転 -1〜1 で今の手番の消しゴムをはじく
    debugShoot(dx, dy, power, spin = 0, open = false) {
      if (phase !== 'aim' || isAutoTurn()) return false;
      const dir = Vector.normalise({ x: dx, y: dy });
      netSend('shot', { dir, power, spin, state: snapshot(), turnNo: turnNo + 1, open });
      startFlick(performance.now(), dir, power, spin, open);
      return true;
    },
    view,
    get current() { return current; },
  };
})();
