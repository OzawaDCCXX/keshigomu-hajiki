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

  // ---- はじく強さ（ゲージ式） ----
  const MAX_SPEED = 22;            // パワー100%のときの速度
  const MIN_PULL = 12;             // これより短いドラッグは向きを決めずに取り消し
  const POWER_GAUGE_PERIOD = 1400; // パワーゲージが 0→最大→0 と1往復する時間（ミリ秒）

  // ---- 回転（スピン） ----
  const SPIN_GAUGE_PERIOD = 1600;  // 回転ゲージが1往復する時間（ミリ秒）
  const MAX_SPIN = 0.25;           // 回転ゲージが端のときの回転の速さ（1フレームあたりのラジアン）
  const SPIN_CURVE = 0.09;         // 回転で進む向きが曲がる度合い（0で曲がらない）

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
  let shot = null;       // 向きを決めた後のゲージ操作 { stage: 'power'|'spin', dir, power, t0 }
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
    shot = null;
    stillFrames = 0;
    resultEl.hidden = true;
    updateTurnLabel();
  }

  function updateTurnLabel() {
    const name = PLAYERS[current].name;
    if (phase === 'moving') turnEl.textContent = `${name}がはじいた！`;
    else if (shot && shot.stage === 'power') turnEl.textContent = `${name}：タップでパワーを決める`;
    else if (shot && shot.stage === 'spin') turnEl.textContent = `${name}：タップで回転を決める`;
    else turnEl.textContent = `${name}の番`;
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
    return Math.max(body.plugin.type.w * 0.6, 48);
  }
  function canGrab(body, point) {
    return Query.point([body], point).length > 0
      || Vector.magnitude(Vector.sub(body.position, point)) <= grabRadius(body);
  }

  canvas.addEventListener('pointerdown', (evt) => {
    if (phase !== 'aim' || drag || shot) return;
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
    if (shot) {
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
    if (!ok || !dir) return; // ほとんど引いていなければ取り消し
    shot = { stage: 'power', dir, power: 0, t0: performance.now() };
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
      updateTurnLabel();
      return;
    }
    const spin = spinValue(now);
    const body = erasers[current];
    Body.setVelocity(body, Vector.mult(shot.dir, shot.power * MAX_SPEED));
    Body.setAngularVelocity(body, spin * MAX_SPIN);
    shot = null;
    phase = 'moving';
    stillFrames = 0;
    updateTurnLabel();
  }

  // ゲージ操作をやめて、向きを決めるところからやり直す
  function cancelShot() {
    if (!shot) return;
    shot = null;
    updateTurnLabel();
  }

  // ゲージはページのどこをタップ・クリックしても止められる（ボタンの上は除く）
  window.addEventListener('pointerdown', (evt) => {
    if (!shot || evt.target.closest('button')) return;
    if (evt.button === 2) { cancelShot(); return; } // 右クリックはやり直し
    if (evt.button !== 0) return;
    evt.preventDefault();
    stopGauge();
  });
  canvas.addEventListener('contextmenu', (evt) => {
    if (shot) evt.preventDefault();
  });
  window.addEventListener('keydown', (evt) => {
    if (!shot) return;
    if (evt.key === ' ' || evt.key === 'Enter') {
      evt.preventDefault();
      if (!evt.repeat) stopGauge();
    } else if (evt.key === 'Escape') {
      cancelShot();
    }
  });

  // ---- 毎フレームの判定 ----
  function isOffDesk(body) {
    const { x, y } = body.position;
    return x < DESK_LEFT || x > DESK_RIGHT || y < DESK_TOP || y > DESK_BOTTOM;
  }

  // 回転している消しゴムは、回転の向きへ少しずつ進路が曲がる
  // （右回りなら進行方向の右へ、左回りなら左へ。回転が弱まると曲がりも弱まる）
  Events.on(engine, 'beforeUpdate', () => {
    if (phase !== 'moving' || SPIN_CURVE === 0) return;
    erasers.forEach((b) => {
      if (b.plugin.fallen || b.speed < STOP_SPEED) return;
      const turn = b.angularVelocity * SPIN_CURVE;
      if (turn === 0) return;
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      const v = b.velocity;
      Body.setVelocity(b, { x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos });
    });
  });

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
    shot = null;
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
    shot = null;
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

    // ドラッグ中：引いている線と、飛ぶ向きの矢印（強さはこの後のゲージで決める）
    if (drag && phase === 'aim') {
      const b = erasers[current];
      const dir = aimDirection(b, drag.point);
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

      if (dir) {
        const to = Vector.add(from, Vector.mult(dir, 120));
        drawArrow(ctx, from, to, 'rgba(255,255,255,0.9)', 6);
      }
    }

    // ゲージ操作中：固定した向きの矢印（長さ＝パワー）とゲージ
    if (shot && phase === 'aim') {
      const now = performance.now();
      const power = shot.stage === 'power' ? powerValue(now) : shot.power;
      const spin = shot.stage === 'spin' ? spinValue(now) : 0;
      const b = erasers[current];
      const from = b.position;
      const to = Vector.add(from, Vector.mult(shot.dir, 40 + power * 160));
      drawArrow(ctx, from, to, powerColor(power), 6 + power * 4);
      drawGauges(ctx, power, spin);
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

  // パワーで色を変える（黄→赤。最大付近で真っ赤）
  function powerColor(ratio) {
    return ratio >= 0.97 ? '#ff2a2a' : `hsl(${50 - ratio * 45}, 95%, 55%)`;
  }

  // 机の下の余白に、パワーゲージと回転ゲージを描く
  const GAUGE = { x: WIDTH / 2 - 180, w: 360, h: 18, powerY: 488, spinY: 516 };
  function drawGauges(ctx, power, spin) {
    const { x, w, h } = GAUGE;
    const active = shot.stage;
    ctx.save();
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

    // 回転：中央から左右へ動くカーソル（パワーを決めるまでは薄く表示）
    y = GAUGE.spinY;
    ctx.globalAlpha = active === 'spin' ? 1 : 0.35;
    drawTrack(ctx, x, y, w, h);
    const cx = x + w / 2;
    const px = cx + spin * (w / 2);
    ctx.fillStyle = spin < 0 ? '#7c5cd6' : '#d6a23a';
    ctx.fillRect(Math.min(cx, px), y, Math.abs(px - cx), h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, y - 3, 2, h + 6); // 中央（回転なし）の目印
    ctx.fillStyle = '#3a2f25';
    ctx.fillRect(px - 3, y - 5, 6, h + 10); // カーソル
    ctx.textAlign = 'right';
    ctx.fillText('回転', x - 10, y + h / 2);
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('↺ 左回り', x, y + h + 12);
    ctx.textAlign = 'right';
    ctx.fillText('右回り ↻', x + w, y + h + 12);
    ctx.restore();
  }

  function drawTrack(ctx, x, y, w, h) {
    ctx.fillStyle = 'rgba(58,47,37,0.35)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#3a2f25';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
  }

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
    get shot() { return shot; },
    get current() { return current; },
  };
})();
