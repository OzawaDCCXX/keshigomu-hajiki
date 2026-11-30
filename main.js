// 消しゴムはじき
// 真上から見た机の上で消しゴムをはじき合い、相手を机の外に落としたら勝ち。
// 消しゴムの種類は erasers.js、選択画面は select.js にある。

(() => {
  'use strict';

  const { Engine, Render, Runner, Bodies, Body, Composite, Events, Query, Vector } = Matter;

  // ---- 画面と机の大きさ（canvas内の座標。表示サイズはCSSで伸び縮みする） ----
  const WIDTH = 900;
  const HEIGHT = 560;
  const DESK = { x: WIDTH / 2, y: HEIGHT / 2, w: 660, h: 400 };
  const DESK_LEFT = DESK.x - DESK.w / 2;
  const DESK_RIGHT = DESK.x + DESK.w / 2;
  const DESK_TOP = DESK.y - DESK.h / 2;
  const DESK_BOTTOM = DESK.y + DESK.h / 2;

  // ---- 消しゴム ----
  // 種類ごとの大きさ・重さなどは erasers.js の ERASER_TYPES で決める
  const TYPES = window.ERASER_TYPES;
  const PLAYERS = [
    { name: 'プレイヤー1', color: '#e05a47', start: { x: DESK_LEFT + 150, y: DESK.y } },
    { name: 'プレイヤー2', color: '#3f7fd1', start: { x: DESK_RIGHT - 150, y: DESK.y } },
  ];

  // ---- はじく強さ ----
  const POWER_PER_PX = 0.11;   // 引いた距離1pxあたりの速度
  const MAX_SPEED = 22;        // 速度の上限（強すぎる一撃を防ぐ）
  const MAX_PULL = MAX_SPEED / POWER_PER_PX; // 上限に達する引き距離

  // 「止まった」とみなす速さ
  const STOP_SPEED = 0.08;
  const STOP_ANGULAR = 0.004;

  // ---- 画面の要素 ----
  const canvas = document.getElementById('game');
  const turnEl = document.getElementById('turn');
  const resultEl = document.getElementById('result');
  const resultTextEl = document.getElementById('result-text');
  const retryBtn = document.getElementById('retry');

  // ---- 物理エンジン ----
  const engine = Engine.create();
  engine.gravity.y = 0; // 真上から見ているので重力なし
  engine.gravity.x = 0;

  const render = Render.create({
    canvas,
    engine,
    options: {
      width: WIDTH,
      height: HEIGHT,
      wireframes: false,
      background: '#c9b28f', // 床の色
      pixelRatio: window.devicePixelRatio || 1,
    },
  });

  // Render が canvas に固定の幅を書き込むので消し、CSSで画面幅に合わせる
  canvas.style.width = '';
  canvas.style.height = '';

  // 机：見た目だけの板。何ともぶつからない（外枠に壁もない）
  const desk = Bodies.rectangle(DESK.x, DESK.y, DESK.w, DESK.h, {
    isStatic: true,
    isSensor: true,
    collisionFilter: { mask: 0 },
    render: { fillStyle: '#8a5a32', strokeStyle: '#6b4424', lineWidth: 6 },
  });
  Composite.add(engine.world, desk);

  // ---- ゲームの状態 ----
  let erasers = [];      // [プレイヤー1の消しゴム, プレイヤー2の消しゴム]
  let current = 0;       // 手番（0 = プレイヤー1, 1 = プレイヤー2）
  let phase = 'select';  // 'select' 消しゴム選び / 'aim' 狙っている / 'moving' 動いている / 'over' 決着
  let chosen = [TYPES[0], TYPES[0]]; // 各プレイヤーが選んだ消しゴムの種類
  let drag = null;       // ドラッグ中の情報 { pointerId, point }
  let stillFrames = 0;   // 連続して止まっているフレーム数

  function makeEraser(i) {
    const p = PLAYERS[i];
    const t = chosen[i];
    const body = Bodies.rectangle(p.start.x, p.start.y, t.w, t.h, {
      chamfer: { radius: t.chamfer }, // 角を少し丸める
      density: t.density,             // 重さ
      friction: 0.2,
      frictionAir: t.frictionAir,     // 机との摩擦の代わり。これで自然に減速する
      restitution: t.restitution,     // 跳ね返り
      render: { fillStyle: p.color, strokeStyle: '#ffffff', lineWidth: 3 },
      label: `eraser-${i}`,
    });
    body.plugin.player = i;
    body.plugin.type = t;
    body.plugin.fallen = false;
    return body;
  }

  function resetGame() {
    erasers.forEach((b) => Composite.remove(engine.world, b));
    erasers = [makeEraser(0), makeEraser(1)];
    Composite.add(engine.world, erasers);
    current = 0;
    phase = 'aim';
    drag = null;
    stillFrames = 0;
    resultEl.hidden = true;
    updateTurnLabel();
  }

  function updateTurnLabel() {
    turnEl.textContent = phase === 'moving'
      ? `${PLAYERS[current].name}がはじいた！`
      : `${PLAYERS[current].name}の番`;
    turnEl.classList.toggle('p2', current === 1);
    turnEl.classList.toggle('moving', phase === 'moving');
  }

  // ---- 入力（マウス・タッチ共通のポインターイベント） ----
  function toWorld(evt) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (evt.clientX - rect.left) * (WIDTH / rect.width),
      y: (evt.clientY - rect.top) * (HEIGHT / rect.height),
    };
  }

  // 引いた距離から、はじく速度ベクトルを求める（引いた向きの逆、上限つき）
  function launchVelocity(body, point) {
    const pull = Vector.sub(body.position, point);
    const len = Vector.magnitude(pull);
    if (len < 1) return { x: 0, y: 0 };
    const capped = Math.min(len, MAX_PULL);
    return Vector.mult(Vector.normalise(pull), capped * POWER_PER_PX);
  }

  // 指でも押しやすいよう、消しゴム本体より少し広い範囲（目印の輪）でつかめる
  function grabRadius(body) {
    return Math.max(body.plugin.type.w * 0.6, 48);
  }
  function canGrab(body, point) {
    return Query.point([body], point).length > 0
      || Vector.magnitude(Vector.sub(body.position, point)) <= grabRadius(body);
  }

  canvas.addEventListener('pointerdown', (evt) => {
    if (phase !== 'aim' || drag) return;
    const point = toWorld(evt);
    const mine = erasers[current];
    // 手番のプレイヤーの消しゴム（まわりの輪の中）を押したときだけドラッグ開始
    if (!canGrab(mine, point)) return;
    drag = { pointerId: evt.pointerId, point };
    canvas.setPointerCapture(evt.pointerId);
    canvas.style.cursor = 'grabbing';
    evt.preventDefault();
  });

  canvas.addEventListener('pointermove', (evt) => {
    if (drag && evt.pointerId === drag.pointerId) {
      drag.point = toWorld(evt);
      return;
    }
    // ドラッグしていないときは、つかめる消しゴムの上でカーソルを変える
    if (phase === 'aim') {
      const over = canGrab(erasers[current], toWorld(evt));
      canvas.style.cursor = over ? 'grab' : 'default';
    } else {
      canvas.style.cursor = 'default';
    }
  });

  function endDrag(evt, shoot) {
    if (!drag || evt.pointerId !== drag.pointerId) return;
    const body = erasers[current];
    const v = launchVelocity(body, toWorld(evt));
    drag = null;
    canvas.style.cursor = 'default';
    if (!shoot || Vector.magnitude(v) < 0.5) return; // ほとんど引いていなければ取り消し
    Body.setVelocity(body, v);
    // 少しだけ回転も加えて、消しゴムらしい動きにする
    Body.setAngularVelocity(body, (Math.random() - 0.5) * 0.04);
    phase = 'moving';
    stillFrames = 0;
    updateTurnLabel();
  }

  canvas.addEventListener('pointerup', (evt) => endDrag(evt, true));
  canvas.addEventListener('pointercancel', (evt) => endDrag(evt, false));

  // ---- 毎フレームの判定 ----
  function isOffDesk(body) {
    const { x, y } = body.position;
    return x < DESK_LEFT || x > DESK_RIGHT || y < DESK_TOP || y > DESK_BOTTOM;
  }

  Events.on(engine, 'afterUpdate', () => {
    if (phase !== 'moving') return;

    // 中心が机の外に出たら「落ちた」
    erasers.forEach((b) => {
      if (!b.plugin.fallen && isOffDesk(b)) {
        b.plugin.fallen = true;
        // 落ちた消しゴムは他とぶつからないようにし、床へ落ちたように見せる
        b.collisionFilter.mask = 0;
        b.render.opacity = 0.45;
      }
    });

    // 机に残っている消しゴムがすべて止まるまで待つ
    const moving = erasers.some((b) => !b.plugin.fallen
      && (b.speed > STOP_SPEED || Math.abs(b.angularSpeed) > STOP_ANGULAR));
    stillFrames = moving ? 0 : stillFrames + 1;
    if (stillFrames < 10) return;

    // 落ちたものも含め、すべてその場で止める
    erasers.forEach((b) => {
      Body.setVelocity(b, { x: 0, y: 0 });
      Body.setAngularVelocity(b, 0);
    });
    finishTurn();
  });

  function finishTurn() {
    const mineFell = erasers[current].plugin.fallen;
    const theirsFell = erasers[1 - current].plugin.fallen;

    if (mineFell && theirsFell) {
      showResult('引き分け！');
    } else if (theirsFell) {
      showResult(`${PLAYERS[current].name}の勝ち！`, current);
    } else if (mineFell) {
      // 自分だけ落ちた（自滅）＝相手の勝ち
      showResult(`${PLAYERS[1 - current].name}の勝ち！`, 1 - current, '自滅…');
    } else {
      current = 1 - current;
      phase = 'aim';
      updateTurnLabel();
    }
  }

  function showResult(text, winner, note) {
    phase = 'over';
    drag = null;
    resultTextEl.textContent = note ? `${note} ${text}` : text;
    resultTextEl.style.color = winner === undefined ? '#fff' : PLAYERS[winner].color;
    turnEl.textContent = '決着！';
    turnEl.classList.remove('moving');
    resultEl.hidden = false;
    retryBtn.focus();
  }

  retryBtn.addEventListener('click', resetGame);

  // 選択画面（select.js）で「対戦スタート」が押されたら、選んだ消しゴムで始める
  window.addEventListener('keshigomu:start', (evt) => {
    chosen = evt.detail.map((id) => TYPES.find((t) => t.id === id) || TYPES[0]);
    resetGame();
  });

  // 「消しゴムを選び直す」で選択画面に戻るとき
  window.addEventListener('keshigomu:select', () => {
    phase = 'select';
    drag = null;
    resultEl.hidden = true;
  });

  // ---- 追加の描画（ラベル・手番の目印・矢印） ----
  Events.on(render, 'afterRender', () => {
    const ctx = render.context;

    // 手番の消しゴムのまわりに目印の輪
    if (phase === 'aim') {
      const b = erasers[current];
      const t = performance.now() / 300;
      ctx.save();
      ctx.strokeStyle = PLAYERS[current].color;
      ctx.lineWidth = 3;
      ctx.globalAlpha = 0.5 + 0.3 * Math.sin(t);
      ctx.beginPath();
      ctx.arc(b.position.x, b.position.y, grabRadius(b), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // ドラッグ中：引いている線と、飛ぶ向き・強さの矢印
    if (drag && phase === 'aim') {
      const b = erasers[current];
      const v = launchVelocity(b, drag.point);
      const ratio = Vector.magnitude(v) / MAX_SPEED; // 0〜1
      const from = b.position;

      // 引っぱっている線（点線）
      ctx.save();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(drag.point.x, drag.point.y);
      ctx.stroke();
      ctx.restore();

      if (ratio > 0.02) {
        const dir = Vector.normalise(v);
        const len = 40 + ratio * 160;
        const to = Vector.add(from, Vector.mult(dir, len));
        // 強さで色を変える（黄→赤。上限で真っ赤）
        const color = ratio >= 0.999 ? '#ff2a2a' : `hsl(${50 - ratio * 45}, 95%, 55%)`;
        drawArrow(ctx, from, to, color, 6 + ratio * 4);

        ctx.save();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 16px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`強さ ${Math.round(ratio * 100)}%`, to.x, to.y - 14);
        ctx.restore();
      }
    }

    // 消しゴムの模様と「1」「2」を書く
    erasers.forEach((b, i) => {
      ctx.save();
      ctx.translate(b.position.x, b.position.y);
      ctx.rotate(b.angle);
      window.drawEraserDeco(ctx, b.plugin.type, b.plugin.fallen ? 0.45 : 1);
      ctx.globalAlpha = b.plugin.fallen ? 0.5 : 1;
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 20px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), 0, 1);
      ctx.restore();
    });
  });

  function drawArrow(ctx, from, to, color, width) {
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const head = 14 + width;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x - Math.cos(angle) * head * 0.6, to.y - Math.sin(angle) * head * 0.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(angle - 0.45), to.y - head * Math.sin(angle - 0.45));
    ctx.lineTo(to.x - head * Math.cos(angle + 0.45), to.y - head * Math.sin(angle + 0.45));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ---- 起動（消しゴムを選ぶと resetGame で試合が始まる） ----
  Render.run(render);
  Runner.run(Runner.create(), engine);

  // 動作確認用（開発者ツールから状態を見られるようにする）
  window.keshigomu = {
    engine,
    get erasers() { return erasers; },
    get phase() { return phase; },
    get current() { return current; },
  };
})();
