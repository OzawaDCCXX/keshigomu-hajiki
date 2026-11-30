// 演出（#16 勝利演出、#17 弱点と必殺「絶消」）
// ゲームの判定は main.js が行い、ここは見た目と音だけを受け持つ。
//   ・弱点の光（3Dの消しゴムに子として付ける）
//   ・絶消：暗転・黒と赤の稲妻・「絶消」の文字・衝撃波・カメラの寄りと揺れ・音
//   ・勝利：紙吹雪・光の粒・カメラの寄りと揺れ・「WIN!」の文字・ファンファーレ
// 2Dの演出は、ステージの一番上に重ねた透明なキャンバス（#fx）とDOMの文字で描く。
// 音は Web Audio（ブラウザで音を合成するしくみ）で作るので、音声ファイルは使わない。

(() => {
  'use strict';

  const ZESSHOU_FONT = '"Potta One"'; // 筆で書いたような太い和文フォント（Google Fonts）

  // ==== 祓滅の演出の調整つまみ（ミリ秒）。ここの数字を変えるだけで流れの長さ・強さが変わる ====
  // ブラウザのコンソール（開発者ツール）で keshigomuPurge.FADE_IN = 4000 のように書き換えると、
  // 次に祓滅を出したときからその場で反映される（再読み込みすると元に戻る）
  const PURGE = {
    FAKE: 900,        // 当たった瞬間は普通の「絶消」に見せる長さ。そのあと異変が起きて、絶消の画面のまま時が止まる
    STOP: 400,        // 時が止まってから、音と光が消えはじめるまで
    FADE_OUT: 1500,   // 音と光が消えていく長さ
    BLACK: 700,       // 何もない無音の闇
    FADE_IN: 1500,    // 鼓動とともに、止まった絶消の画面が見えてくる長さ
    HOLD: 350,        // 戻りきってから確変までの「ため」（一瞬の静止）
    // ここから下は確変（大当たり）開始からの時刻
    PROMOTE1: 0,      // 止まっていた「絶」が、その場でひっくり返って金の「祓」に。色も一気に戻る
    PROMOTE2: 380,    // 「消」→「滅」
    FEVER_AT: 800,    // 画面いっぱいのフィーバー（後光・電飾・花火・金貨）に切りかわる
    PERFECT_AT: 2450, // 「PERFECT!!」が出る（ファンファーレが駆け上がりきったジャーンに合わせる）
    JACKPOT: 6000,    // 大当たり全体の長さ。終わると先生の花丸とハンコへ
    INTENSITY: 1,     // 花火・金貨・紙吹雪の量（0.5で半分、2で倍）
    VOLUME: 1,        // 大当たりの音の大きさ
    RISE_OCT: 2,      // 光が戻るあいだに、うなりと和音が何オクターブ上がっていくか
    FANFARE_OCT: 2,   // ファンファーレが何オクターブかけて駆け上がるか
    FANFARE_STEP: 300,// ファンファーレの1フレーズ（タタタ・ターン）の長さ
  };
  window.keshigomuPurge = PURGE;

  window.createKeshigomuEffects = function createKeshigomuEffects(cfg) {
    const { stage, view, WIDTH, HEIGHT } = cfg;

    // ---- 重ねるキャンバスと文字 ----
    const canvas = document.createElement('canvas');
    canvas.className = 'fx-canvas';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = WIDTH * dpr;
    canvas.height = HEIGHT * dpr;
    const ctx = canvas.getContext('2d');

    const zText = document.createElement('div');
    zText.className = 'zesshou';
    zText.hidden = true;
    zText.innerHTML = '<span class="zesshou-slash"></span><span class="zesshou-word"><span class="zc">絶</span><span class="zc">消</span></span>';
    const zChars = zText.querySelectorAll('.zc');
    // 祓滅で金の字に変わった「絶消」を元に戻す
    function resetZText() {
      zText.classList.remove('in', 'out', 'frozen', 'promote');
      zChars[0].textContent = '絶';
      zChars[1].textContent = '消';
      zChars.forEach((el) => el.classList.remove('gold', 'flip'));
    }

    const winText = document.createElement('div');
    winText.className = 'win';
    winText.hidden = true;
    winText.innerHTML = '<span class="win-word">WIN!</span><span class="win-name"></span>';

    // 陣取りモード（#25）：大きい相手を削ったときの文字
    const shaveText = document.createElement('div');
    shaveText.className = 'shave';
    shaveText.hidden = true;
    shaveText.innerHTML = '<span class="shave-word">けずった！</span><span class="shave-count"></span>';

    // 陣取りモード（#27）：黒滅の文字
    const libText = document.createElement('div');
    libText.className = 'liberate';
    libText.hidden = true;
    libText.innerHTML = '<span class="lib-word">黒滅</span><span class="lib-sub">BLACK LIBERATION</span>';

    // 祓滅（#39）：時が止まり、光も音も消えた闇（大当たりの画面は下の「祓滅」のところで作る）
    const voidEl = document.createElement('div');
    voidEl.className = 'purge-void';
    voidEl.hidden = true;

    stage.append(canvas, zText, winText, shaveText, libText);
    document.body.append(voidEl);

    // フォントは最初の絶消までに読み込んでおく（読み込み前だと普通の字で出てしまう）
    if (document.fonts && document.fonts.load) {
      document.fonts.load(`100px ${ZESSHOU_FONT}`, '絶消').catch(() => {});
      document.fonts.load('100px "Dela Gothic One"', '黒滅祓PERFCT!').catch(() => {});
    }

    // ---- 状態 ----
    let particles = [];   // 紙吹雪・光の粒・火花
    let bolts = [];       // 稲妻 { pts, t0, life, width }
    let rings = [];       // 衝撃波の輪 { x, y, t0, life, color }
    let dark = null;      // 暗転 { t0, until, fadeOut }
    let flashT = -1;      // 白く光った時刻
    let cam = { shake: 0, shakeT: 0, focus: null, lift: 0, zoom: 0, zoomTo: 0, zoomSpeed: 4 };
    let timers = [];
    let running = false;
    let lastNow = performance.now();

    function later(ms, fn) {
      timers.push(setTimeout(fn, ms));
    }

    // ---- カメラ（view3d.js の差し込み口を使う） ----
    const focusVec = new THREE.Vector3();
    const lookVec = new THREE.Vector3();
    let camLast = performance.now();
    view.addFrameHook((now) => {
      const dt = Math.max(0, Math.min(0.05, (now - camLast) / 1000));
      camLast = now;
      // 寄り具合をなめらかに目標へ近づける
      cam.zoom += (cam.zoomTo - cam.zoom) * Math.min(1, dt * cam.zoomSpeed);
      if (cam.focus && cam.zoom > 0.001) {
        const home = view.cameraHome;
        const target = view.cameraTarget;
        focusVec.set(cam.focus.x - WIDTH / 2, 0, cam.focus.y - HEIGHT / 2);
        // 注目する点を、いつもより近い距離から見る
        const near = lookVec.copy(home).sub(target).multiplyScalar(0.42).add(focusVec);
        view.camera.position.lerp(near, cam.zoom);
        // cam.lift だけ奥を見る（注目する物が画面の少し下に来て、上の文字と重ならない）
        focusVec.z -= cam.lift || 0;
        lookVec.copy(target).lerp(focusVec, cam.zoom);
        view.camera.lookAt(lookVec);
      }
      // 揺れ：時間とともに弱まる
      if (cam.shake > 0.01) {
        const k = cam.shake;
        view.camera.position.x += (Math.random() * 2 - 1) * k;
        view.camera.position.y += (Math.random() * 2 - 1) * k * 0.6;
        view.camera.position.z += (Math.random() * 2 - 1) * k;
        cam.shake *= Math.pow(0.02, dt / cam.shakeT); // shakeT 秒でほぼ0になる
      }
    });

    function shake(amount, seconds) {
      cam.shake = Math.max(cam.shake, amount);
      cam.shakeT = seconds;
    }

    // ---- 弱点の光 ----
    // 光の玉の絵（中心が白く、外へ行くほど赤く透ける）
    const glowTex = (() => {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d');
      const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.18, 'rgba(255,215,120,1)');
      grad.addColorStop(0.45, 'rgba(255,40,60,0.75)');
      grad.addColorStop(1, 'rgba(120,0,30,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      return new THREE.CanvasTexture(c);
    })();
    let weakGlows = [];

    // weak: { x, y（消しゴムの中心から見た位置、回転前）, r（当たり判定の半径） }
    function attachWeak(index, weak, depth) {
      const group = view.eraserObject(index);
      if (!group) return;
      const mat = new THREE.SpriteMaterial({
        map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(weak.x, depth / 2 + 1, weak.y);
      sprite.renderOrder = 5;
      group.add(sprite);
      // 上面に、当たり判定の広さを示す輪（机の上でも見えるよう少し浮かせる）
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(weak.r * 0.82, weak.r, 32),
        new THREE.MeshBasicMaterial({ color: 0xff2a40, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(weak.x, depth / 2 + 0.6, weak.y);
      ring.renderOrder = 4;
      group.add(ring);
      weakGlows.push({ sprite, ring, r: weak.r, phase: index * 1.7 });
    }

    function clearWeak() {
      weakGlows.forEach((w) => {
        w.sprite.removeFromParent();
        w.ring.removeFromParent();
        w.sprite.material.dispose();
        w.ring.geometry.dispose();
        w.ring.material.dispose();
      });
      weakGlows = [];
    }

    // 弱点はゆっくり脈打つ。パワーが最大のときは強く光って「狙える」ことを知らせる
    let weakBoost = 0;
    function setWeakBoost(on) { weakBoost = on ? 1 : 0; }
    view.addFrameHook((now) => {
      weakGlows.forEach((w) => {
        const pulse = 0.5 + 0.5 * Math.sin(now / 260 + w.phase);
        const size = w.r * (2.2 + 0.5 * pulse + weakBoost * 0.9);
        w.sprite.scale.set(size, size, 1);
        w.sprite.material.opacity = 0.55 + 0.35 * pulse + weakBoost * 0.1;
        w.ring.material.opacity = 0.45 + 0.4 * pulse;
      });
    });

    // ---- 音（Web Audio） ----
    let audio = null;
    let master = null; // すべての音をここに通す（祓滅で音をじわじわ消すため）
    function ac() {
      if (!audio) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        audio = new AC();
        master = audio.createGain();
        master.connect(audio.destination);
      }
      if (audio.state === 'suspended') audio.resume();
      return audio;
    }
    // ブラウザは操作の後でないと音を出せないので、最初のタップで準備する
    window.addEventListener('pointerdown', () => ac(), { once: true });

    function tone(freq, start, dur, type = 'sine', vol = 0.2, endFreq) {
      const a = ac();
      if (!a) return;
      const t = a.currentTime + start;
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
    function noise(start, dur, vol = 0.3, freq = 1200, q = 0.8) {
      const a = ac();
      if (!a) return;
      const t = a.currentTime + start;
      const len = Math.ceil(a.sampleRate * dur);
      const buf = a.createBuffer(1, len, a.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = a.createBufferSource();
      src.buffer = buf;
      const f = a.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = freq;
      f.Q.value = q;
      const g = a.createGain();
      g.gain.value = vol;
      src.connect(f).connect(g).connect(master);
      src.start(t);
    }

    function soundZesshouHit() {
      tone(90, 0, 0.9, 'sine', 0.5, 30);          // 低い「ドン」
      noise(0, 0.35, 0.5, 2500, 0.6);              // バチッ
      tone(1600, 0.02, 0.25, 'sawtooth', 0.05, 200);
    }
    function soundZesshouRelease() {
      tone(60, 0, 1.2, 'sine', 0.6, 25);
      noise(0, 0.6, 0.6, 600, 0.5);
      noise(0.05, 0.25, 0.35, 4000, 1.2);
    }
    function soundWin() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((f, i) => tone(f, i * 0.11, 0.35, 'triangle', 0.22));
      tone(1046.5, 0.46, 0.9, 'triangle', 0.22);
      tone(1318.5, 0.46, 0.9, 'sine', 0.12);
      for (let i = 0; i < 8; i++) tone(2000 + Math.random() * 2500, 0.5 + i * 0.07, 0.15, 'sine', 0.05);
      noise(0, 0.15, 0.25, 3000, 1);              // クラッカーの「パン」
    }

    // ---- 2Dの粒と稲妻 ----
    // 稲妻の形：始点から終点へ、途中を左右にずらしながらギザギザにつなぐ
    function boltPath(x1, y1, x2, y2, rough) {
      let pts = [{ x: x1, y: y1 }, { x: x2, y: y2 }];
      let off = rough;
      for (let k = 0; k < 6; k++) {
        const next = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1];
          const b = pts[i];
          const nx = -(b.y - a.y);
          const ny = b.x - a.x;
          const len = Math.hypot(nx, ny) || 1;
          const d = (Math.random() * 2 - 1) * off;
          next.push({ x: (a.x + b.x) / 2 + (nx / len) * d, y: (a.y + b.y) / 2 + (ny / len) * d }, b);
        }
        pts = next;
        off *= 0.55;
      }
      return pts;
    }

    function addBolts(x, y, count, now, minLen, maxLen, life) {
      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const len = minLen + Math.random() * (maxLen - minLen);
        const pts = boltPath(x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len * 0.8, len * 0.28);
        // 枝分かれ
        const branches = [];
        if (Math.random() < 0.7) {
          const from = pts[Math.floor(pts.length * (0.3 + Math.random() * 0.4))];
          const ba = ang + (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.6);
          const bl = len * (0.3 + Math.random() * 0.3);
          branches.push(boltPath(from.x, from.y, from.x + Math.cos(ba) * bl, from.y + Math.sin(ba) * bl, bl * 0.3));
        }
        bolts.push({ pts, branches, t0: now + Math.random() * 60, life, width: 3 + Math.random() * 4 });
      }
    }

    function drawBolt(pts, width, alpha) {
      const path = () => {
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      };
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'butt';
      // 外側の黒い縁 → 赤い光 → 中心の明るい芯
      ctx.globalAlpha = alpha;
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#000';
      ctx.lineWidth = width * 3.2;
      path();
      ctx.stroke();
      ctx.shadowColor = '#ff0022';
      ctx.shadowBlur = 24;
      ctx.strokeStyle = '#e8001c';
      ctx.lineWidth = width * 1.6;
      path();
      ctx.stroke();
      ctx.shadowBlur = 8;
      ctx.strokeStyle = '#ffd0d0';
      ctx.lineWidth = Math.max(1, width * 0.45);
      path();
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    const CONFETTI_COLORS = ['#ff4d4d', '#ffd23f', '#3fd17a', '#3f9bff', '#c86bff', '#ff8fd0', '#ffffff'];
    function addConfetti(x, y, vx, vy, spread, count) {
      for (let i = 0; i < count; i++) {
        particles.push({
          kind: 'paper',
          x, y,
          vx: vx + (Math.random() * 2 - 1) * spread,
          vy: vy + (Math.random() * 2 - 1) * spread,
          w: 7 + Math.random() * 7,
          h: 4 + Math.random() * 5,
          rot: Math.random() * Math.PI,
          vr: (Math.random() * 2 - 1) * 10,
          flip: Math.random() * Math.PI,
          vf: 6 + Math.random() * 8,
          color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
          life: 6,
          age: 0,
        });
      }
    }
    function addSparks(x, y, count, speed, colors, life = 1.1, gravity = 0) {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const s = speed * (0.3 + Math.random() * 0.9);
        particles.push({
          kind: 'spark', x, y,
          vx: Math.cos(a) * s, vy: Math.sin(a) * s,
          size: 2 + Math.random() * 3.5,
          color: colors[Math.floor(Math.random() * colors.length)],
          life: life * (0.6 + Math.random() * 0.6), age: 0, gravity,
        });
      }
    }

    function step(now) {
      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, WIDTH, HEIGHT);

      // 白い一瞬の光
      if (flashT >= 0) {
        const t = (now - flashT) / 1000;
        if (t < 0.18) {
          ctx.fillStyle = `rgba(255,255,255,${0.9 * (1 - t / 0.18)})`;
          ctx.fillRect(0, 0, WIDTH, HEIGHT);
        } else flashT = -1;
      }

      // 暗転：黒く沈め、まわりを赤黒くにじませる
      if (dark) {
        let a = 1;
        if (now < dark.t0 + 120) a = (now - dark.t0) / 120;
        if (now > dark.until) a = 1 - (now - dark.until) / dark.fadeOut;
        if (a <= 0 && now > dark.until) dark = null;
        else {
          a = Math.max(0, Math.min(1, a));
          ctx.fillStyle = `rgba(5,0,2,${0.72 * a})`;
          ctx.fillRect(0, 0, WIDTH, HEIGHT);
          const g = ctx.createRadialGradient(WIDTH / 2, HEIGHT / 2, HEIGHT * 0.25, WIDTH / 2, HEIGHT / 2, WIDTH * 0.62);
          g.addColorStop(0, 'rgba(120,0,10,0)');
          g.addColorStop(1, `rgba(${dark.tint || '150,0,15'},${0.65 * a})`);
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, WIDTH, HEIGHT);
        }
      }

      // 衝撃波
      rings = rings.filter((r) => {
        const t = (now - r.t0) / 1000;
        if (t < 0) return true;
        if (t > r.life) return false;
        const k = t / r.life;
        ctx.save();
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 14 * (1 - k) + 2;
        ctx.shadowColor = r.color;
        ctx.shadowBlur = 20;
        ctx.beginPath();
        ctx.ellipse(r.x, r.y, 20 + k * r.size, (20 + k * r.size) * 0.6, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        return true;
      });

      // 稲妻（ちらつかせる）
      ctx.save();
      bolts = bolts.filter((b) => {
        if (b.frozen) {
          // 祓滅：時が止まった稲妻はそのまま残る
          if (b.frozenA === undefined) b.frozenA = Math.max(0.3, 1 - Math.max(0, (now - b.t0) / 1000) / b.life);
          drawBolt(b.pts, b.width, b.frozenA);
          b.branches.forEach((br) => drawBolt(br, b.width * 0.6, b.frozenA));
          return true;
        }
        const t = (now - b.t0) / 1000;
        if (t < 0) return true;
        if (t > b.life) return false;
        const flicker = Math.random() < 0.25 ? 0.35 : 1;
        const alpha = (1 - t / b.life) * flicker;
        drawBolt(b.pts, b.width, alpha);
        b.branches.forEach((br) => drawBolt(br, b.width * 0.6, alpha));
        return true;
      });
      ctx.restore();

      // 粒
      ctx.save();
      particles = particles.filter((p) => {
        p.age += dt;
        if (p.age > p.life) return false;
        if (p.kind === 'paper') {
          p.vy += 260 * dt;                       // 重力
          p.vx *= Math.pow(0.35, dt);              // 空気でゆっくりに
          p.vy = Math.min(p.vy, 150 + Math.sin(p.age * 3 + p.flip) * 30);
          p.x += (p.vx + Math.sin(p.age * 4 + p.flip) * 30) * dt;
          p.y += p.vy * dt;
          p.rot += p.vr * dt;
          p.flip += p.vf * dt;
          if (p.y > HEIGHT + 30) return false;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.scale(1, Math.cos(p.flip));           // くるくる裏返る
          ctx.globalAlpha = Math.min(1, (p.life - p.age) / 0.6);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
        } else {
          p.vx *= Math.pow(0.15, dt);
          p.vy *= Math.pow(0.15, dt);
          p.vy += p.gravity * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const k = 1 - p.age / p.life;
          ctx.globalAlpha = k;
          ctx.fillStyle = p.color;
          ctx.shadowColor = p.color;
          ctx.shadowBlur = 12;
          ctx.beginPath();
          // 十字に光るきらめき
          const s = p.size * (0.6 + k);
          ctx.moveTo(p.x, p.y - s * 2.2);
          ctx.lineTo(p.x + s * 0.5, p.y - s * 0.5);
          ctx.lineTo(p.x + s * 2.2, p.y);
          ctx.lineTo(p.x + s * 0.5, p.y + s * 0.5);
          ctx.lineTo(p.x, p.y + s * 2.2);
          ctx.lineTo(p.x - s * 0.5, p.y + s * 0.5);
          ctx.lineTo(p.x - s * 2.2, p.y);
          ctx.lineTo(p.x - s * 0.5, p.y - s * 0.5);
          ctx.closePath();
          ctx.fill();
        }
        return true;
      });
      ctx.restore();

      const busy = particles.length || bolts.length || rings.length || dark || flashT >= 0;
      if (busy) requestAnimationFrame(step);
      else running = false;
    }

    function kick() {
      if (running) return;
      running = true;
      lastNow = performance.now();
      requestAnimationFrame(step);
    }

    // ---- 絶消 ----
    // at: 当たった点（Matter座標）。freezeMs だけ時間を止める演出をしてから onRelease を呼ぶ
    function zesshou({ at, target, freezeMs, onRelease }) {
      const now = performance.now();
      const s = view.project(at.x, at.y, 10);
      flashT = now;
      dark = { t0: now, until: now + freezeMs + 500, fadeOut: 700 };
      addBolts(s.x, s.y, 7, now + 60, 140, 420, freezeMs / 1000);
      addBolts(s.x, s.y, 4, now + freezeMs * 0.45, 200, 520, freezeMs / 1000 * 0.6);
      addSparks(s.x, s.y, 40, 380, ['#ff2a2a', '#ffffff', '#ffb0b0'], 0.8);
      rings.push({ x: s.x, y: s.y, t0: now, life: 0.35, size: 90, color: '#ff2030' });
      cam.focus = { x: at.x, y: at.y };
      cam.lift = 0;
      cam.zoomTo = 0.35;
      cam.zoomSpeed = 10;
      shake(10, 0.35);
      soundZesshouHit();

      // 「絶消」の文字
      zText.hidden = false;
      resetZText();
      void zText.offsetWidth; // アニメーションを最初からやり直す
      zText.classList.add('in');

      later(freezeMs, () => {
        const t = performance.now();
        const p = target ? target.position : at;
        const s2 = view.project(p.x, p.y, 10);
        flashT = t;
        rings.push({ x: s2.x, y: s2.y, t0: t, life: 0.6, size: 420, color: '#ff1030' });
        rings.push({ x: s2.x, y: s2.y, t0: t + 80, life: 0.7, size: 300, color: '#000000' });
        addBolts(s2.x, s2.y, 10, t, 260, 700, 0.5);
        addSparks(s2.x, s2.y, 70, 700, ['#ff2a2a', '#200000', '#ffffff'], 1.0);
        shake(22, 0.7);
        cam.zoomTo = 0;
        cam.zoomSpeed = 3;
        soundZesshouRelease();
        zText.classList.add('out');
        later(900, () => { zText.hidden = true; });
        onRelease();
      });
      kick();
    }

    // ---- 勝利 ----
    // winner: 勝った消しゴム（Matterの物体）。name・color は表示用
    function victory({ winner, name, color }) {
      const now = performance.now();
      const p = winner.position;
      const s = view.project(p.x, p.y, 10);
      cam.focus = { x: p.x, y: p.y };
      cam.lift = 70;
      cam.zoomTo = 0.55;
      cam.zoomSpeed = 3;
      shake(8, 0.5);
      flashT = now;
      soundWin();
      // 勝者から光の粒、左右の下からクラッカーの紙吹雪、上からも降らせる
      addSparks(s.x, s.y, 60, 520, ['#fff7c2', '#ffd23f', '#ffffff', color], 1.4, 60);
      rings.push({ x: s.x, y: s.y, t0: now, life: 0.7, size: 260, color: '#ffe066' });
      addConfetti(30, HEIGHT - 20, 420, -520, 160, 70);
      addConfetti(WIDTH - 30, HEIGHT - 20, -420, -520, 160, 70);
      for (let i = 0; i < 3; i++) {
        later(500 + i * 600, () => {
          for (let k = 0; k < 30; k++) addConfetti(Math.random() * WIDTH, -20, 0, 60, 40, 1);
          const q = view.project(p.x, p.y, 10);
          addSparks(q.x + (Math.random() * 2 - 1) * 60, q.y - 20, 18, 300, ['#fff7c2', '#ffd23f', color], 1, 40);
          kick();
        });
      }

      winText.querySelector('.win-name').textContent = name;
      winText.style.setProperty('--win-color', color);
      winText.hidden = false;
      winText.classList.remove('in');
      void winText.offsetWidth;
      winText.classList.add('in');
      kick();
    }

    // ---- 消し飛ばし（陣取りモード #25） ----
    // 大きい相手を削ってカスを吐き出させたとき。時間のスローは jintori.js が受け持ち、ここは寄り・粒・文字・音
    function shave({ at, count, ms }) {
      const now = performance.now();
      const s = view.project(at.x, at.y, 10);
      rings.push({ x: s.x, y: s.y, t0: now, life: 0.5, size: 200, color: '#ffffff' });
      rings.push({ x: s.x, y: s.y, t0: now + 120, life: 0.7, size: 300, color: '#f2c94c' });
      addSparks(s.x, s.y, 36, 420, ['#ffffff', '#ece6da', '#ffd23f'], 1.2);
      cam.focus = { x: at.x, y: at.y };
      cam.lift = 30;
      cam.zoomTo = 0.4;
      cam.zoomSpeed = 8;
      shake(7, 0.4);
      noise(0, 0.5, 0.5, 1800, 0.7);               // ザザッ
      tone(900, 0, 0.7, 'triangle', 0.14, 160);     // ヒューン（スローの感じ）
      tone(70, 0, 0.6, 'sine', 0.4, 40);
      shaveText.querySelector('.shave-count').textContent = `消しカス ×${count}`;
      shaveText.hidden = false;
      shaveText.classList.remove('in');
      void shaveText.offsetWidth;
      shaveText.classList.add('in');
      later(ms, () => {
        cam.zoomTo = 0;
        cam.zoomSpeed = 3;
      });
      later(ms + 500, () => { shaveText.hidden = true; });
      kick();
    }

    // ---- 黒滅（陣取りモード #27） ----
    // ためた黒を解き放つ。暗転の中で黒い渦が集まり、freezeMs 後に黒い衝撃波で一気に消し飛ばす
    function liberate({ at, radius, freezeMs, onRelease }) {
      const now = performance.now();
      const s = view.project(at.x, at.y, 10);
      dark = { t0: now, until: now + freezeMs + 300, fadeOut: 600, tint: '70,30,150' }; // 紫がかった暗転
      cam.focus = { x: at.x, y: at.y };
      cam.lift = 20;
      cam.zoomTo = 0.32;
      cam.zoomSpeed = 6;
      shake(4, freezeMs / 1000);
      // 黒い粒が吸い込まれていく（外から中心へ）
      for (let i = 0; i < 70; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = 120 + Math.random() * 160;
        particles.push({
          kind: 'spark', x: s.x + Math.cos(a) * r, y: s.y + Math.sin(a) * r * 0.7,
          vx: -Math.cos(a) * r * 1.6, vy: -Math.sin(a) * r * 1.1,
          size: 2 + Math.random() * 3, color: Math.random() < 0.7 ? '#141018' : '#9b7bff',
          life: freezeMs / 1000 * (0.6 + Math.random() * 0.4), age: 0, gravity: 0,
        });
      }
      tone(50, 0, freezeMs / 1000 + 0.2, 'sawtooth', 0.12, 120); // ためる低いうなり
      noise(0, freezeMs / 1000, 0.15, 300, 0.5);
      libText.hidden = false;
      libText.classList.remove('in', 'out');
      void libText.offsetWidth;
      libText.classList.add('in');
      later(freezeMs, () => {
        const t = performance.now();
        const q = view.project(at.x, at.y, 2);
        const qr = view.project(at.x + radius, at.y, 2);
        const rpx = Math.abs(qr.x - q.x);
        flashT = t;
        rings.push({ x: q.x, y: q.y, t0: t, life: 0.55, size: rpx * 1.1, color: '#120c1c' });
        rings.push({ x: q.x, y: q.y, t0: t + 60, life: 0.7, size: rpx * 1.6, color: '#8f6bff' });
        rings.push({ x: q.x, y: q.y, t0: t + 140, life: 0.8, size: rpx * 2.2, color: '#000000' });
        addSparks(q.x, q.y, 80, 650, ['#0b0a10', '#2a2238', '#8f6bff', '#ffffff'], 1.1);
        shake(18, 0.6);
        cam.zoomTo = 0;
        cam.zoomSpeed = 3;
        tone(45, 0, 1.2, 'sine', 0.6, 22);
        noise(0, 0.7, 0.6, 500, 0.4);
        noise(0.05, 0.3, 0.3, 3000, 1);
        libText.classList.add('out');
        later(800, () => { libText.hidden = true; });
        onRelease();
      });
      kick();
    }

    // ---- 祓滅（#39・#44・#49） ----
    // 当たった瞬間に時が止まり、音と光がゆっくり消えていく → 無音の闇（ここで机の上を消し去る）→
    // 鼓動とともに音と光がゆっくり戻る → 一瞬の静止 → 大当たりの「フィーバー」で「祓滅」と「PERFECT!!」→
    // 文字が引いたら onRelease（先生の大褒め → 時が動き出す）。長さや強さは冒頭の PURGE で調整する
    const P = PURGE;
    let voidAnim = null;
    view.addFrameHook((now) => {
      if (!voidAnim) return;
      const k = Math.min(1, Math.max(0, (now - voidAnim.t0) / voidAnim.ms));
      const e = voidAnim.linear ? k : k * k * (3 - 2 * k);
      const v = voidAnim.from + (voidAnim.to - voidAnim.from) * e;
      view.setVoid(v);
      if (voidAnim.el) voidEl.style.opacity = String(v);
      if (k >= 1) voidAnim = null;
    });
    function setMaster(v, sec) {
      const a = ac();
      if (!a || !master) return;
      const g = master.gain;
      g.cancelScheduledValues(a.currentTime);
      g.setValueAtTime(Math.max(0.0001, g.value), a.currentTime);
      if (sec) g.exponentialRampToValueAtTime(Math.max(0.0001, v), a.currentTime + sec);
      else g.setValueAtTime(v, a.currentTime);
    }

    // 音と光が戻るあいだの音：低いうなり・遠い和音・だんだん速くなる鼓動
    function soundReturn(sec, hold) {
      // うなりと和音が、光が戻るのに合わせて RISE_OCT オクターブ上がっていき、確変の瞬間に頂点へ
      const len = sec + hold;
      const up = Math.pow(2, P.RISE_OCT);
      tone(55, 0, len, 'sine', 0.22, 55 * up);
      tone(82.4, 0, len, 'sine', 0.1, 82.4 * up);
      [130.8, 196, 261.6].forEach((f) => tone(f, 0, len, 'sawtooth', 0.025, f * up));
      [329.6, 392, 493.9].forEach((f, i) => tone(f, sec * 0.25 + i * 0.15, len - sec * 0.25 - i * 0.15, 'sine', 0.03, f * up));
      noise(Math.max(0, len - 0.9), 0.9, 0.12, 4000, 0.5);
      let t = 0.15;
      let gap = 0.95;
      while (t < sec - 0.1) {
        tone(62, t, 0.2, 'sine', 0.55, 38);
        tone(55, t + 0.16, 0.22, 'sine', 0.4, 34);
        t += gap;
        gap = Math.max(0.32, gap * 0.82);
      }
    }
    // 確変！ キュイーンと上がる音・ドン・ドン・ファンファーレ・太鼓・きらきら
    function soundKakuhen() {
      const v = P.VOLUME;
      tone(300, 0, 0.7, 'sawtooth', 0.09 * v, 3600);
      tone(600, 0, 0.8, 'sine', 0.11 * v, 5200);
      noise(0, 0.5, 0.6 * v, 3000, 0.5);
      const boom = (d) => { tone(55, d, 0.8, 'sine', 0.75 * v, 30); noise(d, 0.3, 0.6 * v, 800, 0.6); noise(d, 0.12, 0.35 * v, 5000, 1); };
      boom(0);
      boom((P.PROMOTE2 - P.PROMOTE1) / 1000);
      boom((P.FEVER_AT - P.PROMOTE1) / 1000);
      const s = (P.FEVER_AT - P.PROMOTE1) / 1000 + 0.15;
      // ファンファーレ：「タタタ・ターン」を、ド→ソ→ド→ソ→ド…と少しずつ高くしながら FANFARE_OCT オクターブ駆け上がり、
      // いちばん上で長い和音（ジャーン）
      const semi = (f, n) => f * Math.pow(2, n / 12);
      const steps = [];
      for (let k = 0; k <= P.FANFARE_OCT * 12; k += k % 12 === 0 ? 7 : 5) steps.push(k);
      const ph = P.FANFARE_STEP / 1000;
      steps.forEach((k, i) => {
        const d = s + i * ph;
        const root = semi(261.6, k);
        [0, 0.16, 0.32].forEach((q) => tone(root, d + q * ph, ph * 0.15, 'square', 0.05 * v));
        tone(semi(root, 7), d + 0.5 * ph, ph * 0.55, 'square', 0.055 * v);
        tone(semi(root, 4), d + 0.5 * ph, ph * 0.55, 'triangle', 0.05 * v);
        tone(root / 2, d, ph * 0.9, 'sawtooth', 0.04 * v);
      });
      const top = s + steps.length * ph;
      const T = semi(261.6, P.FANFARE_OCT * 12);
      [T, semi(T, 4), semi(T, 7), T * 2].forEach((f) => tone(f, top, 1.8, 'triangle', 0.07 * v));
      [T / 4, T / 8].forEach((f) => tone(f, top, 1.8, 'sawtooth', 0.05 * v));
      tone(80, top, 0.5, 'sine', 0.6 * v, 35);
      noise(top, 1.4, 0.35 * v, 7000, 0.5); // ジャーン
      // 太鼓：ドン・タン・ドン・タン
      for (let b = 0; s + b * 0.24 < (P.JACKPOT - P.PROMOTE1) / 1000 - 0.8; b++) {
        const d = s + b * 0.24;
        if (b % 2 === 0) tone(80, d, 0.18, 'sine', 0.45 * v, 40);
        else noise(d, 0.1, 0.28 * v, 2500, 0.9);
      }
      for (let i = 0; i < 26; i++) tone(1800 + Math.random() * 3000, s + i * 0.12, 0.15, 'sine', 0.04 * v);
    }

    // ---- 大当たり（フィーバー）の画面：画面いっぱいの重ね絵と、花火・金貨・紙吹雪のキャンバス ----
    const fever = document.createElement('div');
    fever.className = 'fever';
    fever.hidden = true;
    fever.innerHTML =
      '<div class="fever-bg"></div><canvas class="fever-canvas"></canvas>' +
      '<div class="fever-lights top"></div><div class="fever-lights bottom"></div>' +
      '<div class="fever-lights left"></div><div class="fever-lights right"></div>' +
      '<div class="fever-text"><div class="fever-word"><span class="gold">祓</span><span class="gold">滅</span></div>' +
      '<div class="fever-perfect">PERFECT!!</div></div><div class="fever-flash"></div>';
    document.body.append(fever);
    const fCanvas = fever.querySelector('.fever-canvas');
    const fctx = fCanvas.getContext('2d');
    let fParts = [];
    let fRun = false;
    let fLast = 0;
    let fW = 0;
    let fH = 0;
    let fRays = -1; // 後光（回る虹色の光の帯）を出しはじめた時刻。-1 は出さない
    const GOLD = ['#fff3b0', '#ffd84a', '#ffb31f', '#ffe98a'];
    const RAINBOW = ['#ff3b6b', '#ff9a3c', '#ffd84a', '#9bff8a', '#6fd3ff', '#c49bff', '#ffffff'];
    function feverSize() {
      fW = window.innerWidth;
      fH = window.innerHeight;
      fCanvas.width = fW * dpr;
      fCanvas.height = fH * dpr;
    }
    function firework(x, y, n, colors) {
      const col = colors[Math.floor(Math.random() * colors.length)];
      const sp = Math.min(fW, fH) * (0.35 + Math.random() * 0.25);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.1;
        const s = sp * (0.85 + Math.random() * 0.3);
        fParts.push({ k: 'spark', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, age: 0, life: 1.1 + Math.random() * 0.4, color: Math.random() < 0.8 ? col : '#ffffff', size: 2 + Math.random() * 2 });
      }
    }
    function coins(n) {
      for (let i = 0; i < n; i++) {
        const fromLeft = i % 2 === 0;
        fParts.push({
          k: 'coin', x: fromLeft ? -10 : fW + 10, y: fH * (0.7 + Math.random() * 0.3),
          vx: (fromLeft ? 1 : -1) * fW * (0.25 + Math.random() * 0.45), vy: -fH * (0.9 + Math.random() * 0.6),
          age: 0, life: 3, r: 6 + Math.random() * 6, flip: Math.random() * 6, vf: 8 + Math.random() * 10,
        });
      }
    }
    function streamers(n) {
      for (let i = 0; i < n; i++) {
        fParts.push({
          k: 'paper', x: Math.random() * fW, y: -20 - Math.random() * fH * 0.3, vx: (Math.random() * 2 - 1) * 60, vy: 80 + Math.random() * 120,
          age: 0, life: 5, w: 8 + Math.random() * 8, h: 5 + Math.random() * 5, rot: Math.random() * 6, vr: (Math.random() * 2 - 1) * 8,
          flip: Math.random() * 6, vf: 6 + Math.random() * 8, color: RAINBOW[Math.floor(Math.random() * RAINBOW.length)],
        });
      }
    }
    function feverStep(now) {
      const dt = Math.min(0.05, (now - fLast) / 1000);
      fLast = now;
      fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fctx.clearRect(0, 0, fW, fH);
      if (fRays >= 0) {
        // 後光：中心から虹色の光の帯がぐるぐる回り、色も流れる。外へ行くほど消える
        const t = (now - fRays) / 1000;
        const cx = fW / 2;
        const cy = fH * 0.45;
        const R = Math.hypot(fW, fH) * 0.6;
        const N = 18;
        fctx.save();
        fctx.globalAlpha = Math.min(1, t / 0.3);
        for (let i = 0; i < N; i++) {
          const a0 = t * 1.6 + (i / N) * Math.PI * 2;
          fctx.fillStyle = `hsla(${(i * 47 + t * 300) % 360}, 100%, 62%, 0.75)`;
          fctx.beginPath();
          fctx.moveTo(cx, cy);
          fctx.arc(cx, cy, R, a0, a0 + (Math.PI * 2) / N * 0.5);
          fctx.closePath();
          fctx.fill();
        }
        fctx.globalCompositeOperation = 'destination-in';
        const g = fctx.createRadialGradient(cx, cy, 0, cx, cy, R);
        g.addColorStop(0, 'rgba(0,0,0,1)');
        g.addColorStop(0.35, 'rgba(0,0,0,0.6)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        fctx.fillStyle = g;
        fctx.fillRect(0, 0, fW, fH);
        fctx.restore();
      }
      fParts = fParts.filter((p) => {
        p.age += dt;
        if (p.age > p.life) return false;
        const fade = Math.min(1, (p.life - p.age) / 0.5);
        fctx.save();
        if (p.k === 'spark') {
          p.vx *= Math.pow(0.25, dt);
          p.vy *= Math.pow(0.25, dt);
          p.vy += 140 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          fctx.globalAlpha = fade * (Math.random() < 0.15 ? 0.4 : 1);
          fctx.fillStyle = p.color;
          fctx.shadowColor = p.color;
          fctx.shadowBlur = 10;
          fctx.beginPath();
          fctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          fctx.fill();
        } else if (p.k === 'coin') {
          p.vy += fH * 1.6 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.flip += p.vf * dt;
          fctx.globalAlpha = fade;
          fctx.translate(p.x, p.y);
          fctx.scale(Math.abs(Math.cos(p.flip)) * 0.9 + 0.1, 1);
          const g = fctx.createRadialGradient(-p.r * 0.3, -p.r * 0.3, 1, 0, 0, p.r);
          g.addColorStop(0, '#fffbe0');
          g.addColorStop(0.5, '#ffd84a');
          g.addColorStop(1, '#c98a00');
          fctx.fillStyle = g;
          fctx.shadowColor = '#ffd84a';
          fctx.shadowBlur = 12;
          fctx.beginPath();
          fctx.arc(0, 0, p.r, 0, Math.PI * 2);
          fctx.fill();
        } else {
          p.vy = Math.min(p.vy + 200 * dt, 170);
          p.x += (p.vx + Math.sin(p.age * 4 + p.flip) * 40) * dt;
          p.y += p.vy * dt;
          p.rot += p.vr * dt;
          p.flip += p.vf * dt;
          fctx.globalAlpha = fade;
          fctx.translate(p.x, p.y);
          fctx.rotate(p.rot);
          fctx.scale(1, Math.cos(p.flip));
          fctx.fillStyle = p.color;
          fctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        }
        fctx.restore();
        return p.y < fH + 60;
      });
      if (fRun) requestAnimationFrame(feverStep);
      else fctx.clearRect(0, 0, fW, fH);
    }
    // 文字が叩きつけられるたびに、画面ごとドンと揺らす
    function thump() {
      fever.classList.remove('thump');
      void fever.offsetWidth;
      fever.classList.add('thump');
    }
    // 確変：止まっていた「絶消」が、その場で1文字ずつひっくり返って金の「祓滅」になり、画面いっぱいのフィーバーへ
    function flipChar(el, ch) {
      el.classList.remove('flip');
      void el.offsetWidth;
      el.classList.add('flip');
      later(140, () => { el.textContent = ch; el.classList.add('gold'); });
      later(320, () => el.classList.remove('flip'));
    }
    function jackpot(done) {
      const n = P.INTENSITY;
      const c = view.project(WIDTH / 2, HEIGHT / 2, 0);
      zText.classList.remove('frozen');
      zText.classList.add('promote');
      later(P.PROMOTE1, () => {
        flipChar(zChars[0], '祓');
        soundKakuhen();
        shake(20, 0.8);
        flashT = performance.now();
        addSparks(c.x, c.y, 120, 700, GOLD, 1.2);
        kick();
      });
      later(P.PROMOTE2, () => {
        flipChar(zChars[1], '滅');
        shake(24, 0.8);
        flashT = performance.now();
        addSparks(c.x, c.y, 120, 800, RAINBOW, 1.2);
        kick();
      });
      later(P.FEVER_AT, () => {
        // 机の上の止まっていた稲妻や暗さを片づけ、カメラも元に戻す
        zText.hidden = true;
        bolts = [];
        dark = null;
        cam.zoomTo = 0;
        cam.zoomSpeed = 3;
        feverSize();
        fParts = [];
        fRays = performance.now();
        fever.className = 'fever';
        fever.hidden = false;
        void fever.offsetWidth;
        fever.classList.add('go', 'kakuhen', 'show');
        fRun = true;
        fLast = performance.now();
        requestAnimationFrame(feverStep);
        thump();
        shake(30, 1);
        coins(Math.round(50 * n));
        firework(fW * 0.5, fH * 0.45, Math.round(100 * n), GOLD);
      });
      later(P.PERFECT_AT, () => { fever.classList.add('show3'); thump(); streamers(Math.round(140 * n)); firework(fW * 0.5, fH * 0.7, Math.round(110 * n), RAINBOW); });
      // 花火を次々に打ち上げる
      const every = Math.max(120, 420 / n);
      for (let t = P.FEVER_AT + 200; t < P.JACKPOT - 500; t += every) {
        later(t, () => firework(fW * (0.1 + Math.random() * 0.8), fH * (0.1 + Math.random() * 0.5), Math.round(50 * n), RAINBOW));
      }
      for (let t = P.FEVER_AT + 700; t < P.JACKPOT - 800; t += 700) later(t, () => coins(Math.round(16 * n)));
      later(P.JACKPOT, () => {
        fever.classList.add('out');
        later(600, () => {
          fRun = false;
          fever.hidden = true;
          fever.className = 'fever';
        });
        done();
      });
    }

    function purge({ at, onDark, onRelease }) {
      const now = performance.now();
      const s = view.project(at.x, at.y, 10);
      const T_STOP = P.FAKE;
      const T_FADE = T_STOP + P.STOP;
      const T_DARK = T_FADE + P.FADE_OUT;
      const T_RETURN = T_DARK + P.BLACK;
      const T_HOLD = T_RETURN + P.FADE_IN;
      const T_JACKPOT = T_HOLD + P.HOLD;
      cam.focus = { x: at.x, y: at.y };
      cam.lift = 0;
      {
        // 0) はじめは、いつもの「絶消」とまったく同じに見せる
        flashT = now;
        dark = { t0: now, until: now + 60000, fadeOut: 300 };
        addBolts(s.x, s.y, 7, now + 60, 140, 420, 2);
        addSparks(s.x, s.y, 40, 380, ['#ff2a2a', '#ffffff', '#ffb0b0'], 0.8);
        rings.push({ x: s.x, y: s.y, t0: now, life: 0.35, size: 90, color: '#ff2030' });
        cam.zoomTo = 0.35;
        cam.zoomSpeed = 10;
        shake(10, 0.35);
        soundZesshouHit();
        zText.hidden = false;
        resetZText();
        void zText.offsetWidth;
        zText.classList.add('in');
        kick();
      }
      later(T_STOP, () => {
        // 1) 異変：白い閃光と高い「キン」。色が抜けて、すべてが（絶消の文字も稲妻も）止まる
        const t = performance.now();
        flashT = t;
        rings.push({ x: s.x, y: s.y, t0: t, life: 0.5, size: 160, color: '#ffffff' });
        addSparks(s.x, s.y, 30, 260, ['#ffffff', '#d8d8d8'], 0.9);
        cam.zoomTo = 0.4;
        cam.zoomSpeed = 14;
        zText.classList.add('frozen');
        bolts.forEach((bo) => { bo.frozen = true; });
        const ring = (P.STOP + P.FADE_OUT) / 1000;
        tone(2637, 0, ring, 'sine', 0.16);
        tone(3951, 0, ring * 0.7, 'sine', 0.05);
        tone(196, 0, ring, 'sine', 0.12, 150); // 低い響きが残って、だんだん消えていく
        noise(0, 0.12, 0.4, 5000, 1.5);
        stage.classList.add('timestop');
        kick();
      });
      later(T_FADE, () => {
        // 2) 音と光がゆっくり消えていく
        setMaster(0.0001, P.FADE_OUT / 1000);
        voidEl.hidden = false;
        voidEl.style.opacity = '0';
        voidAnim = { t0: performance.now(), ms: P.FADE_OUT, from: 0, to: 1, linear: true, el: true };
        document.body.style.setProperty('--purge-body-ms', `${P.FADE_OUT}ms`);
        document.body.classList.add('purge-world');
      });
      later(T_DARK, () => {
        // 3) 何もない闇（無音）。そのあいだに机の上を消し去る
        // 止まった絶消の画面（文字・稲妻・カメラの寄り）はそのまま残し、闇が明けたら同じ構図で見えてくる
        stage.classList.remove('timestop');
        stage.classList.add('purging', 'purge-mono');
        particles = [];
        rings = [];
        flashT = -1;
        voidAnim = null;
        voidEl.style.opacity = '1';
        view.setVoid(1);
        onDark();
      });
      later(T_RETURN, () => {
        // 4) 鼓動とともに、音と光がゆっくり戻ってくる（まだ色は戻らない）
        setMaster(1, P.FADE_IN / 1000);
        soundReturn(P.FADE_IN / 1000, P.HOLD / 1000);
        voidAnim = { t0: performance.now(), ms: P.FADE_IN, from: 1, to: 0, el: true };
        document.body.style.setProperty('--purge-body-ms', `${P.FADE_IN}ms`);
        document.body.classList.remove('purge-world');
      });
      later(T_HOLD, () => {
        // 5) 一瞬すべてが止まる（ため）。最後に吸いこむような上がり音
        voidEl.hidden = true;
        voidEl.style.opacity = '';
        voidAnim = null;
        view.setVoid(0);
        const h = P.HOLD / 1000;
        tone(90, Math.max(0, h - 0.3), 0.3, 'sawtooth', 0.14, 1800);
        noise(Math.max(0, h - 0.28), 0.26, 0.22, 3000, 0.6);
      });
      later(T_JACKPOT, () => {
        // 6) 確変！ 止まっていた絶消が祓滅にひっくり返り、色が一気に戻って、画面いっぱいのフィーバー
        document.body.style.removeProperty('--purge-body-ms');
        stage.classList.remove('purging', 'purge-mono');
        stage.classList.add('purge-color');
        later(1000, () => stage.classList.remove('purge-color'));
        flashT = performance.now();
        kick();
        jackpot(() => later(300, onRelease));
      });
    }

    // 演出をすべて止めて元に戻す（もう一度・選び直しのとき）
    function clear() {
      timers.forEach(clearTimeout);
      timers = [];
      particles = [];
      bolts = [];
      rings = [];
      dark = null;
      flashT = -1;
      cam = { shake: 0, shakeT: 0, focus: null, lift: 0, zoom: 0, zoomTo: 0, zoomSpeed: 4 };
      zText.hidden = true;
      resetZText();
      winText.hidden = true;
      shaveText.hidden = true;
      libText.hidden = true;
      voidEl.hidden = true;
      voidEl.style.opacity = '';
      fRun = false;
      fParts = [];
      fever.hidden = true;
      fever.className = 'fever';
      stage.classList.remove('timestop', 'purging', 'purge-mono', 'purge-color');
      if (master) setMaster(1);
      document.body.classList.remove('purge-world');
      document.body.style.removeProperty('--purge-body-ms');
      voidAnim = null;
      view.setVoid(0);
      if (audio && audio.state === 'suspended') audio.resume();
      weakBoost = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    return { attachWeak, clearWeak, setWeakBoost, zesshou, victory, shave, liberate, purge, clear, tone, noise };
  };
})();
