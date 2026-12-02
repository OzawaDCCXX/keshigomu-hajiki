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

  // ---- 回転（スピン）：消しゴムのどこを押さえてはじくかで決まる（#53） ----
  // 押さえた点が中心から「飛ぶ向きの横」へずれているほど強く回る（ずれた点を押すと回るのと同じ）
  const MAX_SPIN = 0.25;           // 消しゴムの端を押さえたときの回転の速さ（1フレームあたりのラジアン）
  const PRESS_DEAD = 0.18;         // 中心からこの割合までのずれは「まっすぐ」（指で真ん中を押しやすくする）
  const MARK_IN = 0.85;            // 指マークを置ける範囲（消しゴムの大きさに対する割合。ふちぎりぎりは避ける）
  const PRESS_SCALE_MIN = 0.45;    // 消しゴムが小さく映る画面で、押した位置を中心へ縮める割合の下限
  const PRESS_SCALE_REF = 0.85;    // PC（横幅1280）で消しゴムが映る大きさ（机の上の1あたりのCSSピクセル）
  const SPIN_CURVE = 0.09;         // 回転で進む向きが曲がる度合い（0で曲がらない）

  // ---- はじく手のアニメーション（ミリ秒） ----
  const FLICK_HIT = 300;           // ゲージを止めてから指が消しゴムに当たるまで
  const FLICK_END = 900;           // 手が消えるまで

  // ---- 一撃で落ちないための調整（#18） ----
  // ふつうに当てられた消しゴムが1ターンで動ける道のりの上限。
  // 最初の位置から机のふちまで（横220・縦240）より短くしてあるので、最初の1発では落ちない
  const KNOCK_RANGE = 190;

  // ---- 弱点と必殺「白滅」（#17） ----
  const MAX_POWER = 0.97;          // パワーがこれ以上（ゲージが真っ赤）なら「最大」
  const WEAK_SIZE = 0.32;          // 弱点の半径 = WEAK_SIZE × √(幅×奥行き)。小さい消しゴムほど弱点も小さい
  const WEAK_MARGIN = 3;           // 当たり判定のおまけ（ぶつかった点は少しずれることがあるため）
  const ZESSHOU_FREEZE = 1100;     // 白滅で時間が止まる長さ（ミリ秒）
  const ZESSHOU_AIR = 0.02;        // 白滅で吹き飛ぶ間の空気抵抗（小さいほど遠くまで飛ぶ）
  const ZESSHOU_SPEED = 30;        // 白滅で吹き飛ぶ速さ（この速さとAIRなら机の対角線より遠くまで飛ぶ）
  // 陣取りモードの白滅は「相手を削る」技（#27）。吹き飛びは控えめにし、一撃で落ちない決まりもそのまま効かせる
  const JIN_ZESSHOU_SPEED = 14;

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
  const runner = Runner.create(); // 白滅の「時間停止」では runner.enabled を false にして物理を止める
  engine.gravity.y = 0; // 真上から見ているので重力なし
  engine.gravity.x = 0;

  // 3D表示（view3d.js）
  const view = window.createKeshigomuView(view3dCanvas, { WIDTH, HEIGHT, DESK, PLAYERS });

  // オーバーレイのキャンバス。高解像度の画面でもぼやけないよう、実際の画素数を増やす
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const SCREEN = view.screen; // 画面（重ねるキャンバス）の座標の大きさ。スマホ縦持ちでは縦長になる（#54）
  view.fitCanvas(canvas, dpr);

  // ---- スマホ縦持ちでは机を縦向きに（#54） ----
  // 幅のせまい縦長の画面なら、カメラを回して机の長い辺を縦にし、手前に自分（ふたりなら先手）を置く。
  // 物理（Matter.js）の座標は向きに関係なく同じ。演出のキャンバス（effects.js・jintori.js）は毎フレーム大きさを合わせる
  const stageEl = document.getElementById('stage');
  const portraitQuery = window.matchMedia('(orientation: portrait) and (max-width: 600px)');
  let nearPlayer = 0; // 縦向きのとき手前に来るプレイヤー
  function applyLayout() {
    const portrait = portraitQuery.matches;
    view.setLayout(portrait, nearPlayer);
    view.fitCanvas(canvas, dpr);
    stageEl.classList.toggle('portrait', portrait);
    stageEl.style.setProperty('--ar', `${SCREEN.w} / ${SCREEN.h}`);
    updateStageHeight();
  }
  // 机の画面の高さ（CSSで机の下の角にボタンを置くのに使う）
  function updateStageHeight() {
    const h = view3dCanvas.getBoundingClientRect().height;
    if (h > 0) stageEl.style.setProperty('--stage-h', `${h}px`);
  }
  if (portraitQuery.addEventListener) portraitQuery.addEventListener('change', applyLayout);
  else portraitQuery.addListener(applyLayout);
  window.addEventListener('resize', updateStageHeight);
  if (window.ResizeObserver) new ResizeObserver(updateStageHeight).observe(view3dCanvas);
  applyLayout();

  // 机は物理の世界には置かない（何ともぶつからず、外枠に壁もない）。見た目は view3d.js が描く

  // ---- ゲームの状態 ----
  let erasers = [];      // [プレイヤー1の消しゴム, プレイヤー2の消しゴム]
  let current = 0;       // 手番（0 = プレイヤー1, 1 = プレイヤー2）
  let phase = 'select';  // 'select' 消しゴム選び / 'aim' 狙っている / 'moving' 動いている / 'over' 決着
  let chosen = [TYPES[0], TYPES[0]]; // 各プレイヤーが選んだ消しゴムの種類
  let drag = null;       // ドラッグ中の情報 { pointerId, point, grab（押さえた位置 − 中心）, origin（押した点） }
  let shot = null;       // 向きを決めた後のパワーゲージ操作 { stage: 'power', dir, grab, power, t0 }
  let flick = null;      // 手がはじいている最中 { t0, body, x, y, angle, dir, velocity, spin, side, player, hit }
  let stillFrames = 0;   // 連続して止まっているフレーム数
  let turn = null;       // はじいた後のターンの情報 { player, maxPower, contact, zesshou }
  let resultTimer = 0;   // 勝利演出の後に結果を出すタイマー
  let cpuPlayer = -1;    // CPUが受け持つプレイヤー（-1 = ふたりで対戦。CPU対戦ではプレイヤー2 = 1）
  let matchId = 0;       // 試合ごとの番号（CPUが前の試合の操作を続けてしまわないように使う）
  let online = null;     // オンライン対戦（#23）のとき { local: 自分が受け持つプレイヤー }。それ以外は null
  let turnNo = 0;        // はじいた回数（オンライン対戦で、打ち終わりの位置合わせを取り違えないように使う）
  let pendingSettle = null; // 相手から先に届いた打ち終わりの位置 { turnNo, state }
  // はじき落としは3本先取（#33）。穢れは次の本へ引き継ぐ
  const SERIES_WIN = 3;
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
  // 大きさの倍率を入れた消しゴムの形（手の位置やつかめる範囲に使う）
  function sizeOf(b) {
    const t = b.plugin.type;
    const s = b.plugin.scale || 1;
    return s === 1 ? t : { ...t, w: t.w * s, h: t.h * s };
  }

  // 弱点：4つの辺の真ん中と4つの角のどれか1か所。位置は消しゴムの中心から見た（回転前の）座標
  // 最初は相手のほうを向いた3か所（正面の辺と正面の2つの角）には出さない。出すと先手がパワー最大で
  // まっすぐはじくだけで白滅が決まり、1手目で1本が終わってしまうため（#61）。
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
    const carried = opts.keepBlack ? jin.black.slice() : null; // 3本先取の続きなら穢れを引き継ぐ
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
    // 落書きと黒ずみ・黒滅は、はじき落としにも入れる（#29）。陣取りの決まりは陣取りだけ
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
    if ((phase === 'moving' && turn && turn.liberate) || phase === 'liberate') turnEl.textContent = `${name}：黒滅！`;
    else if (phase === 'moving' || phase === 'flick') turnEl.textContent = `${name}がはじいた！`;
    else if (phase === 'waiting') turnEl.textContent = '相手の画面と位置を合わせています…';
    else if (phase === 'grading') turnEl.textContent = '先生が採点しています…';
    else if (isAutoTurn() && shot && shot.stage === 'power') turnEl.textContent = `${name}：パワーをためている…`;
    else if (isAutoTurn() && drag) turnEl.textContent = `${name}：ねらっている…`;
    else if (isCpuTurn()) turnEl.textContent = `${name}の番（考え中…）`;
    else if (isRemoteTurn()) turnEl.textContent = `${name}の番（待っています…）`;
    else if (shot && shot.stage === 'power') turnEl.textContent = `${name}：タップでパワーを決める`;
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

  // 引いた向きの逆向き（飛ぶ向き）の単位ベクトル。短すぎるときは null。
  // 押さえた点 origin から引いた向きで決まる（消しゴムの端を押さえてまっすぐ引けば、まっすぐ飛ぶ）
  function aimDirection(origin, point) {
    const pull = Vector.sub(origin, point);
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

  // ---- 押さえた位置と回転（#53） ----
  // grab は「押さえた点 − 消しゴムの中心」（机の上の座標）。消しゴムの上を押せばその点、まわりの輪の
  // 中を押せばいちばん近いふちを押さえたことになる（指マーク）。スマホのように消しゴムが小さく映る
  // ときは、押した位置を中心へ縮めて受け取り、輪の中での位置で決められるようにする（pressScale）
  const rot = (v, a) => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });
  function clampGrab(body, grab) {
    const R = grabRadius(body);
    const len = Math.hypot(grab.x, grab.y);
    return len > R ? Vector.mult(grab, R / len) : { x: grab.x, y: grab.y };
  }
  // 消しゴムが画面に映る大きさ（机の上の1あたり何CSSピクセルか）を PC の大きさ（PRESS_SCALE_REF）で割った値。
  // PCで1、スマホで0.5ほど。小さく映るほど押した位置を中心へ縮める
  function pressScale(body) {
    const { x, y } = body.position;
    const a = view.project(x - 25, y, PICK_HEIGHT);
    const b = view.project(x + 25, y, PICK_HEIGHT);
    const c = view.project(x, y - 25, PICK_HEIGHT);
    const d = view.project(x, y + 25, PICK_HEIGHT);
    const px = (Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(d.x - c.x, d.y - c.y)) / 50)
      * (canvas.getBoundingClientRect().width / SCREEN.w);
    return Math.min(1, Math.max(PRESS_SCALE_MIN, px / PRESS_SCALE_REF));
  }
  // 指マークを置ける範囲（消しゴムの中心から見た、回転前の座標での半分の幅・奥行き）
  function markHalf(body) {
    const t = sizeOf(body);
    return { a: (t.w / 2) * MARK_IN, b: (t.h / 2) * MARK_IN };
  }
  // 押さえた位置 grab と飛ぶ向き dir から：指マークの位置 mark（中心からのずれ）・回転 spin（-1〜1、
  // 正は画面で時計回り）・手をずらす量 side（飛ぶ向きの横方向 perp = (dir.y, -dir.x) へのずれ）
  function pressInfo(body, grab, dir) {
    const { a, b } = markHalf(body);
    const g = rot(grab || { x: 0, y: 0 }, -body.angle);
    const local = { x: Math.max(-a, Math.min(a, g.x)), y: Math.max(-b, Math.min(b, g.y)) };
    const mark = rot(local, body.angle);
    if (!dir) return { mark, spin: 0, side: 0 };
    // 中心より横を押して前へはじくと回る。向きは「ずれ × 力」の外積の向き（画面の時計回りが正）。
    // いちばん横（角）を押さえたときが最大
    const perp = { x: dir.y, y: -dir.x };
    const pl = rot(perp, -body.angle);
    const reach = Math.abs(pl.x) * a + Math.abs(pl.y) * b;
    const raw = reach > 0 ? (local.x * pl.x + local.y * pl.y) / reach : 0;
    const spin = Math.sign(raw) * Math.min(1, Math.max(0, (Math.abs(raw) - PRESS_DEAD) / (1 - PRESS_DEAD)));
    return { mark, spin, side: Vector.dot(mark, perp) };
  }
  // spin（-1〜1）になる押さえ位置（CPUや動作確認用。pressInfo の逆算）
  function grabForSpin(body, dir, spin) {
    if (!spin) return { x: 0, y: 0 };
    const { a, b } = markHalf(body);
    const pl = rot({ x: dir.y, y: -dir.x }, -body.angle);
    const s = Math.max(-1, Math.min(1, spin));
    const raw = Math.sign(s) * (PRESS_DEAD + Math.abs(s) * (1 - PRESS_DEAD));
    return rot({ x: Math.sign(pl.x) * a * raw, y: Math.sign(pl.y) * b * raw }, body.angle);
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
    if (phase !== 'aim' || drag || shot || isAutoTurn()) return;
    const point = toWorld(evt);
    const mine = erasers[current];
    // 手番のプレイヤーの消しゴム（まわりの輪の中）を押したときだけドラッグ開始
    if (!canGrab(mine, point)) return;
    // 押さえた位置で回転が決まる（#53）
    const grab = Vector.mult(clampGrab(mine, Vector.sub(point, mine.position)), pressScale(mine));
    drag = { pointerId: evt.pointerId, point, grab, origin: { x: point.x, y: point.y } };
    netSend('aim', { x: point.x, y: point.y, grab, origin: point });
    canvas.setPointerCapture(evt.pointerId);
    canvas.style.cursor = 'grabbing';
    evt.preventDefault();
  });

  canvas.addEventListener('pointermove', (evt) => {
    if (drag && evt.pointerId === drag.pointerId) {
      drag.point = toWorld(evt);
      netSend('aim', { x: drag.point.x, y: drag.point.y, grab: drag.grab, origin: drag.origin });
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
    const dir = aimDirection(drag.origin, toWorld(evt));
    const { grab } = drag;
    drag = null;
    canvas.style.cursor = 'default';
    if (!ok || !dir) { netSend('aim', null); return; } // ほとんど引いていなければ取り消し
    shot = { stage: 'power', dir, grab, power: 0, t0: performance.now() };
    netSend('release', { dir, grab });
    updateTurnLabel();
  }

  canvas.addEventListener('pointerup', (evt) => endDrag(evt, true));
  canvas.addEventListener('pointercancel', (evt) => endDrag(evt, false));

  // パワーゲージを止めたら、手が指で弾くアニメーションを始める（当たった瞬間に飛ぶ）。
  // 回転は押さえた位置で決まっている（#53）
  function stopGauge() {
    if (!shot || phase !== 'aim') return;
    const now = performance.now();
    const power = powerValue(now);
    // オンライン対戦では、はじく直前の位置もいっしょに送る（相手の画面とそろえるため）
    netSend('shot', { dir: shot.dir, power, grab: shot.grab, state: snapshot(), turnNo: turnNo + 1 });
    startFlick(now, shot.dir, power, shot.grab);
  }

  function startFlick(now, dir, power, grab) {
    const body = erasers[current];
    const press = pressInfo(body, grab, dir);
    const spin = press.spin;
    turnNo++;
    flick = {
      t0: now,
      body,
      x: body.position.x,
      y: body.position.y,
      angle: body.angle,
      dir,
      velocity: Vector.mult(dir, power * MAX_SPEED),
      spin: spin * MAX_SPIN,
      side: press.side,
      power,
      player: current,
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
    turn = { player: flick.player, maxPower: flick.power >= MAX_POWER, contact: false, zesshou: false };
    erasers.forEach((b) => {
      b.plugin.travel = 0;
      b.plugin.lastPos = { x: b.position.x, y: b.position.y };
      b.frictionAir = airOf(b);
    });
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

  // ゲージはページのどこをタップ・クリックしても止められる（ボタンの上は除く）
  window.addEventListener('pointerdown', (evt) => {
    if (!shot || isAutoTurn() || evt.target.closest('button')) return;
    if (evt.button === 2) { cancelShot(); return; } // 右クリックはやり直し
    if (evt.button !== 0) return;
    evt.preventDefault();
    stopGauge();
  });
  canvas.addEventListener('contextmenu', (evt) => {
    if (shot) evt.preventDefault();
  });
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

  // ---- 弱点と白滅（#17） ----
  // はじいた消しゴムが相手に最初に当たった瞬間だけ調べる。
  // パワー最大で、ぶつかった点が相手の弱点の円の中なら白滅
  Events.on(engine, 'collisionStart', (evt) => {
    if (phase !== 'moving' || !turn) return;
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

  // はじいた消しゴムと相手が初めて当たったら st.contact を立て、白滅になる当たり方ならその点を返す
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
    // 穢れが満タン（開放可能）の相手に白滅を決めると、白滅のかわりに大技「絶消」になる（#39）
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
  // 空気抵抗を強める（勢いよく飛び出して、ふちの手前でぐっと止まる）。白滅のときはかけない
  function limitKnock() {
    // 黒滅はふつうの上限なしで吹き飛ばす。陣取りの白滅は上限あり（削る技なので）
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
        drag = d ? {
          pointerId: 'remote', point: { x: d.x, y: d.y }, grab: d.grab || { x: 0, y: 0 },
          origin: d.origin || erasers[current].position,
        } : null;
      } else if (kind === 'release') {
        drag = null;
        shot = { stage: 'power', dir: d.dir, grab: d.grab || { x: 0, y: 0 }, power: 0, t0: performance.now() };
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
        startFlick(performance.now(), d.dir, d.power, d.grab || { x: 0, y: 0 });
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
      roundEnd(current, turn && turn.purge ? '絶消！' : turn && turn.zesshou ? '白滅！' : turn && turn.liberate ? '黒滅！' : '場外！', 'out');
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

  // ---- 黒滅（陣取りモード #27） ----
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
  // 本物の試合と同じ決まり（回転で曲がる・一撃で落ちない・弱点で白滅）を使う。
  // CPUはこの結果を見てはじき方を選ぶが、実際にはじくときは人間と同じくゲージを止めて打つ。
  const simEngine = Engine.create();
  simEngine.gravity.x = 0;
  simEngine.gravity.y = 0;
  let simState = null;
  Events.on(simEngine, 'collisionStart', (evt) => {
    const st = simState;
    if (!st || st.contact) return;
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
    const st = { player, bodies, maxPower: power >= MAX_POWER, contact: false, zesshou: false, zesshouDir: null };
    simState = st;
    const me = bodies[player];
    const them = bodies[1 - player];
    Body.setVelocity(me, Vector.mult(dir, power * MAX_SPEED));
    Body.setAngularVelocity(me, spin * MAX_SPIN);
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
      steps,
    };
  }

  // 消しゴムの中心から机のふちまでのいちばん近い距離
  function edgeDistance(p) {
    return Math.min(p.x - DESK_LEFT, DESK_RIGHT - p.x, p.y - DESK_TOP, DESK_BOTTOM - p.y);
  }

  // cpu.js が使う操作口。CPUも人間と同じ手順（押さえて引っぱる→パワーゲージ）でしかはじけない
  window.keshigomuAI = {
    get matchId() { return matchId; },
    get cpuPlayer() { return cpuPlayer; },
    // CPUがはじき方を考え始めてよい状態か
    get ready() { return phase === 'aim' && isCpuTurn() && !drag && !shot && !flick; },
    // 黒滅（陣取りモード）：放てるか・放つ
    get canLiberate() { return isCpuTurn() && canLiberateNow(); },
    liberate() { return isCpuTurn() && liberate(); },
    LIB_RANGE: 230,
    get phase() { return phase; },
    get stage() { return shot ? shot.stage : null; },
    get gaugeT0() { return shot ? shot.t0 : 0; },
    get erasers() { return erasers; },
    POWER_GAUGE_PERIOD,
    MAX_POWER,
    simulate: simulateShot,
    // 回転 spin（-1〜1）になる押さえ位置
    grabFor(dir, spin) { return grabForSpin(erasers[cpuPlayer], dir, spin); },
    edgeDistance,
    // 押さえた位置 grab と引っぱっている指の位置（手と点線が人間のときと同じように出る）
    setDrag(point, grab) {
      if (phase !== 'aim' || !isCpuTurn() || shot) return false;
      const g = grab || { x: 0, y: 0 };
      drag = point ? { pointerId: 'cpu', point, grab: g, origin: Vector.add(erasers[cpuPlayer].position, g) } : null;
      updateTurnLabel();
      return true;
    },
    // 指をはなして向きを決め、パワーゲージを動かし始める
    release(dir) {
      if (phase !== 'aim' || !isCpuTurn() || shot) return false;
      const grab = drag && drag.grab ? drag.grab : { x: 0, y: 0 };
      drag = null;
      shot = { stage: 'power', dir, grab, power: 0, t0: performance.now() };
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
      const area = `広さ ${a.toFixed(1)}% 対 ${b.toFixed(1)}%`;
      const sub = fell ? `${PLAYERS[1 - winner].name}が机から落ちたので、広さに関係なく決着（${area}）`
        : winner === undefined ? `両方とも机から落ちたので引き分け（${area}）` : '';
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
      retryBtn.textContent = '次の本へ';
      if (winner === undefined) showResult(`引き分け（${score}）`);
      else showResult(`${PLAYERS[winner].name}が1本！（${score}）`, winner, note);
    }
  }
  function seriesOver() {
    return isJintori() || wins.some((w) => w >= SERIES_WIN);
  }

  function showResult(text, winner, note, sub) {
    phase = 'over';
    window.dispatchEvent(new CustomEvent('keshigomu:result', { detail: { winner: winner === undefined ? -1 : winner } }));
    drag = null;
    shot = null;
    resultTextEl.textContent = note ? `${note} ${text}` : text;
    resultSubEl.textContent = sub || '';
    resultSubEl.hidden = !sub;
    resultTextEl.style.color = winner === undefined ? '#fff' : PLAYERS[winner].color;
    turnEl.textContent = '決着！';
    turnEl.classList.remove('moving');
    const show = () => {
      resultEl.hidden = false;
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
    // 3本先取の途中なら次の本へ（穢れは引き継ぐ）。決着していたら0-0から始め直す
    const next = !seriesOver();
    if (online) {
      if (window.keshigomuNet) window.keshigomuNet.rematch(next);
      resultTextEl.textContent = '相手と始め直しています…';
      resultSubEl.hidden = true;
      return;
    }
    if (!next) wins = [0, 0];
    round = next ? round + 1 : 1;
    retryBtn.textContent = 'もう一度';
    resetGame({ keepBlack: next, first: next ? lastLoser : 0 }); // 次の本は負けた側から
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
    if (!next) wins = [0, 0];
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
  const SPIN_DEAD = 0.01;    // これより弱い回転は「まっすぐ」（押さえた位置の真ん中付近は回転0になる）
  const PREVIEW_POWER = 0.6; // 引っぱっている間の予想コースは、このパワーで描く（強さはまだ決まっていない）

  // 回転の値 → 曲がる向きの言葉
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

  // その回転のまま飛ばしたときの、ぶつからなかった場合のコース
  // （main.js の曲がり方と Matter.js の減速を同じ式でまねる）
  function predictPath(body, dir, power, spin) {
    const fa = airOf(body);
    let p = { x: body.position.x, y: body.position.y };
    let v = Vector.mult(dir, power * MAX_SPEED);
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
  function drawPrediction(body, dir, power, spin) {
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
    ctx.restore();
  }

  // 押さえている点の指マーク（消しゴムの上面に描く）
  function drawFingerMark(body, mark) {
    const h = eraserTop(body);
    const p = Vector.add(body.position, mark);
    const pts = (r) => {
      const list = [];
      for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        list.push({ x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r });
      }
      return list;
    };
    ctx.save();
    ctx.lineWidth = 3;
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = 'rgba(40,25,10,0.9)';
    deskPath(pts(9), h);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // 指紋っぽい内側の輪と、押さえている点
    ctx.lineWidth = 2;
    ctx.strokeStyle = PLAYERS[current].color;
    deskPath(pts(5.5), h);
    ctx.stroke();
    ctx.fillStyle = PLAYERS[current].color;
    deskPath(pts(2.2), h);
    ctx.closePath();
    ctx.fill();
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

    // ドラッグ中：引いている線と、押さえた位置で決まる曲がり方の予想コース（強さはこの後のゲージで決める）
    if (drag) {
      const dir = aimDirection(drag.origin, drag.point);
      const press = pressInfo(b, drag.grab, dir);
      ctx.save();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 2;
      deskPath([drag.origin, drag.point], PICK_HEIGHT);
      ctx.stroke();
      ctx.restore();
      if (dir) {
        drawPrediction(b, dir, PREVIEW_POWER, press.spin);
        drawSpinMarker(b, press.spin, now);
      }
      drawFingerMark(b, press.mark);
    }

    // パワーゲージ操作中：今止めたらこう飛ぶ、という予想コース（長さ＝パワー）とゲージ
    if (shot) {
      const power = powerValue(now);
      const press = pressInfo(b, shot.grab, shot.dir);
      drawPrediction(b, shot.dir, Math.max(power, 0.05), press.spin);
      drawSpinMarker(b, press.spin, now);
      drawFingerMark(b, press.mark);
      drawGauges(ctx, power);
      fx.setWeakBoost(power >= MAX_POWER);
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
        dir: flick.dir, side: flick.side, curl, lift, alpha: 1 - lift, player: flick.player,
      });
      return;
    }
    const b = erasers[current];
    const dir = phase === 'aim' && b && (shot ? shot.dir : drag && aimDirection(drag.origin, drag.point));
    if (!dir) {
      view.setHand(null);
      return;
    }
    // 手は押さえた点の真後ろから、その点をねらって構える（#53）
    const { side } = pressInfo(b, shot ? shot.grab : drag.grab, dir);
    view.setHand({
      x: b.position.x, y: b.position.y, angle: b.angle, type: sizeOf(b),
      dir, side, curl: 1, lift: 0, alpha: 1, player: current,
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

  // 机の下の余白に、パワーゲージを描く（画面の下から 60 の高さ。回転は押さえた位置で決まるので、ゲージはパワーだけ。#53）
  const GAUGE = { w: 360, h: 18 };
  function drawGauges(ctx, power) {
    const { w, h } = GAUGE;
    const x = SCREEN.w / 2 - w / 2;
    GAUGE.powerY = SCREEN.h - 60;
    ctx.save();
    // 3Dの机の上でも読みやすいよう、ゲージの後ろに板を敷く
    ctx.fillStyle = 'rgba(255,250,240,0.88)';
    ctx.beginPath();
    ctx.roundRect(x - 78, GAUGE.powerY - 12, w + 136, h + 24, 12);
    ctx.fill();
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    // パワー：左から右へ伸びるバー
    let y = GAUGE.powerY;
    drawTrack(ctx, x, y, w, h);
    ctx.fillStyle = powerColor(power);
    ctx.fillRect(x, y, w * power, h);
    ctx.fillStyle = '#3a2f25';
    ctx.textAlign = 'right';
    ctx.fillText('パワー', x - 10, y + h / 2);
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(power * 100)}%`, x + w + 10, y + h / 2);
    // 最大のときは、弱点に当てれば白滅になることを知らせる
    if (power >= MAX_POWER) {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.font = 'bold 15px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(20,0,0,0.85)';
      const msg = 'MAX！ 相手の光る弱点に当てると「白滅」';
      ctx.strokeText(msg, x + w / 2, GAUGE.powerY - 16);
      ctx.fillStyle = '#ff3b3b';
      ctx.fillText(msg, x + w / 2, GAUGE.powerY - 16);
      ctx.restore();
    }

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
  devPanel.innerHTML = '<button type="button" data-k="z">白</button><button type="button" data-k="k">黒</button>'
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
  // 相手を机のまん中に置き、その弱点の正面から全力ではじく（必ず白滅になる）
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
    window.keshigomu.debugShoot(-n.x, -n.y, 1, 0);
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
  // パソコン：試合中に「xyzzy」と打つと出し入れ。出ているあいだは 1 白滅・2 黒滅・3 絶消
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
    // （回転はその回転になる位置を押さえたことにする）
    debugShoot(dx, dy, power, spin = 0) {
      if (phase !== 'aim' || isAutoTurn()) return false;
      const dir = Vector.normalise({ x: dx, y: dy });
      const grab = grabForSpin(erasers[current], dir, spin);
      netSend('shot', { dir, power, grab, state: snapshot(), turnNo: turnNo + 1 });
      startFlick(performance.now(), dir, power, grab);
      return true;
    },
    view,
    get current() { return current; },
  };
})();
