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
    zText.innerHTML = '<span class="zesshou-slash"></span><span class="zesshou-word">絶消</span>';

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

    // 祓滅（#39）：時が止まり、光も音も消えた闇と、そのあとに出る文字
    const voidEl = document.createElement('div');
    voidEl.className = 'purge-void';
    voidEl.hidden = true;
    const purgeText = document.createElement('div');
    purgeText.className = 'purge';
    purgeText.hidden = true;
    purgeText.innerHTML = '<span class="purge-rays"></span><span class="purge-word">祓滅</span><span class="purge-sub">PURGE</span>';

    stage.append(canvas, zText, winText, shaveText, libText, purgeText);
    document.body.append(voidEl);

    // フォントは最初の絶消までに読み込んでおく（読み込み前だと普通の字で出てしまう）
    if (document.fonts && document.fonts.load) {
      document.fonts.load(`100px ${ZESSHOU_FONT}`, '絶消').catch(() => {});
      document.fonts.load('100px "Dela Gothic One"', '黒滅祓').catch(() => {});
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
      zText.classList.remove('out');
      zText.classList.remove('in');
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

    // ---- 祓滅（#39・#44） ----
    // 当たった瞬間に時が止まり、音と光がじわじわ消えていく。無音の闇のあと、閃光と轟音とともに
    // 「祓滅」が叩きつけられる（パチンコの大当たりのような派手さ）。闇のあいだに onDark で机の上を消し去り、
    // 文字が引いたら onRelease（先生の大褒め → 時が動き出す）
    const PURGE_STOP = 500;     // 当たってから消えはじめるまで
    const PURGE_FADE = 2200;    // 音と光がじわじわ消えていく長さ
    const PURGE_BLACK = 900;    // 何もない闇（無音）
    const PURGE_SHOW = 2600;    // 「祓滅」ドーン！を見せる長さ
    let voidAnim = null;
    view.addFrameHook((now) => {
      if (!voidAnim) return;
      const k = Math.min(1, (now - voidAnim.t0) / voidAnim.ms);
      const e = voidAnim.linear ? k : k * k * (3 - 2 * k);
      view.setVoid(voidAnim.from + (voidAnim.to - voidAnim.from) * e);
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
    function purge({ at, onDark, onRelease }) {
      const now = performance.now();
      const s = view.project(at.x, at.y, 10);
      // 1) 当たった瞬間：白い閃光と高い「キン」。色が抜けて、すべてが止まる
      flashT = now;
      rings.push({ x: s.x, y: s.y, t0: now, life: 0.5, size: 160, color: '#ffffff' });
      addSparks(s.x, s.y, 30, 260, ['#ffffff', '#d8d8d8'], 0.9);
      cam.focus = { x: at.x, y: at.y };
      cam.lift = 0;
      cam.zoomTo = 0.4;
      cam.zoomSpeed = 14;
      tone(2637, 0, 3.0, 'sine', 0.16);
      tone(3951, 0, 2.2, 'sine', 0.05);
      tone(196, 0, 3.0, 'sine', 0.12, 150); // 低い響きが残って、だんだん消えていく
      noise(0, 0.12, 0.4, 5000, 1.5);
      stage.classList.add('timestop');
      kick();
      later(PURGE_STOP, () => {
        // 2) 音と光がじわじわ消えていく
        setMaster(0.0001, PURGE_FADE / 1000);
        voidEl.hidden = false;
        voidEl.className = 'purge-void fading';
        voidAnim = { t0: performance.now(), ms: PURGE_FADE, from: 0, to: 1, linear: true };
        document.body.classList.add('purge-world');
      });
      later(PURGE_STOP + PURGE_FADE, () => {
        // 3) 何もない闇。そのあいだに机の上を消し去る
        voidEl.className = 'purge-void';
        stage.classList.remove('timestop');
        stage.classList.add('purging');
        particles = [];
        bolts = [];
        rings = [];
        dark = null;
        flashT = -1;
        cam.zoom = 0;
        cam.zoomTo = 0;
        voidAnim = null;
        view.setVoid(1);
        onDark();
      });
      later(PURGE_STOP + PURGE_FADE + PURGE_BLACK - 260, () => {
        // ため：無音の中から、吸いこむような上がり音
        setMaster(1);
        tone(90, 0, 0.28, 'sawtooth', 0.14, 1600);
        noise(0, 0.26, 0.2, 3000, 0.6);
      });
      later(PURGE_STOP + PURGE_FADE + PURGE_BLACK, () => {
        // 4) ドーン！ 閃光・轟音とともに「祓滅」が叩きつけられ、音と光が一気に戻る
        const t = performance.now();
        const c = view.project(WIDTH / 2, HEIGHT / 2, 0);
        voidEl.hidden = true;
        document.body.classList.add('purge-return');
        document.body.classList.remove('purge-world');
        later(1500, () => document.body.classList.remove('purge-return'));
        stage.classList.add('purge-mono', 'purge-strobe'); // ドーンの瞬間は白黒で
        later(700, () => stage.classList.remove('purge-strobe'));
        voidAnim = { t0: t + 250, ms: 900, from: 1, to: 0 };
        flashT = t;
        later(140, () => { flashT = performance.now(); });
        later(300, () => { flashT = performance.now(); });
        purgeText.hidden = false;
        purgeText.classList.remove('in', 'out');
        void purgeText.offsetWidth;
        purgeText.classList.add('in');
        const COLS = ['#ffffff', '#d8d8d8', '#9a9a9a', '#ffffff', '#5a5a5a', '#ffffff', '#c0c0c0'];
        COLS.forEach((col, i) => {
          rings.push({ x: c.x, y: c.y, t0: t + i * 60, life: 0.7 + i * 0.08, size: 220 + i * 110, color: col });
        });
        addSparks(c.x, c.y, 220, 1000, COLS, 1.5);
        addConfetti(c.x, c.y, 0, -560, 560, 140);
        addConfetti(30, HEIGHT - 20, 440, -600, 170, 70);
        addConfetti(WIDTH - 30, HEIGHT - 20, -440, -600, 170, 70);
        later(450, () => {
          addConfetti(WIDTH / 2, -20, 0, 200, 420, 90);
          addSparks(c.x, c.y, 90, 700, COLS, 1.2);
          rings.push({ x: c.x, y: c.y, t0: performance.now(), life: 0.8, size: 700, color: '#ffd84a' });
        });
        shake(24, 0.9);
        // 「ドン！」「ドドン！」と、大当たりのファンファーレ
        const boom = (d) => { tone(55, d, 0.9, 'sine', 0.7, 32); noise(d, 0.35, 0.7, 900, 0.6); noise(d, 0.15, 0.4, 4000, 1); };
        boom(0);
        boom(0.32);
        boom(0.46);
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.6 + i * 0.1, 0.3, 'square', 0.07));
        [1046.5, 1318.5, 1568.0, 2093.0].forEach((f) => tone(f, 1.05, 1.2, 'triangle', 0.08));
        tone(130.8, 1.05, 1.4, 'sawtooth', 0.08);
        noise(1.05, 1.2, 0.3, 6000, 0.5);
        for (let i = 0; i < 14; i++) tone(1800 + Math.random() * 2600, 0.6 + i * 0.07, 0.18, 'sine', 0.05);
        kick();
        later(PURGE_SHOW, () => {
          // 5) 色が戻る：パッと色づき、色とりどりの紙吹雪。少し置いて先生の大褒めへ
          const t2 = performance.now();
          purgeText.classList.add('out');
          later(600, () => { purgeText.hidden = true; });
          stage.classList.remove('purging', 'purge-mono');
          stage.classList.add('purge-color');
          later(1000, () => stage.classList.remove('purge-color'));
          flashT = t2;
          const COLORS = ['#ff3b6b', '#ffd84a', '#6fd3ff', '#9bff8a', '#c49bff', '#ff9a3c'];
          COLORS.forEach((col, i) => {
            rings.push({ x: c.x, y: c.y, t0: t2 + i * 50, life: 0.7, size: 300 + i * 120, color: col });
          });
          addSparks(c.x, c.y, 120, 800, COLORS, 1.2);
          addConfetti(30, HEIGHT - 20, 440, -600, 170, 60);
          addConfetti(WIDTH - 30, HEIGHT - 20, -440, -600, 170, 60);
          [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => tone(f, i * 0.05, 1.3, 'triangle', 0.08));
          noise(0, 0.6, 0.25, 7000, 0.6);
          kick();
          later(550, onRelease);
        });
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
      winText.hidden = true;
      shaveText.hidden = true;
      libText.hidden = true;
      purgeText.hidden = true;
      voidEl.hidden = true;
      stage.classList.remove('timestop', 'purging', 'purge-strobe', 'purge-mono', 'purge-color');
      if (master) setMaster(1);
      document.body.classList.remove('purge-world', 'purge-return');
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
