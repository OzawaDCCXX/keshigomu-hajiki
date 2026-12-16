// 陣取り（消す）モード（#25）
// 机いっぱいに鉛筆の落書きや宿題が描いてあり、消しゴムが通った跡が消える。
// 消した面積は「動いた消しゴムの持ち主」の陣地。一度消した所は奪い返せない。
// 消した量に応じて消しカスが出て、誰でも拾える。拾うと大きく重くなり、強く当てられると飛び散って縮む。
// 制限ターンが終わったときに消した面積が多いほうの勝ち（落としたら即勝ちは今までどおり）。
//
// ここは陣取りの「盤面」（落書き・陣地・消しカス）と、先生の採点の演出を受け持つ。
// ターンの進め方や勝ち負けは main.js が決め、必要なときにここの関数を呼ぶ。

(() => {
  'use strict';

  const CELL = 4;            // 陣地のマス目の大きさ（Matter 座標の px）。面積はこのマスの数で数える
  const TEX = 2;             // 落書きの絵の細かさ（1px あたりの画素数）
  const KASU_CELLS = 110;    // これだけのマスを消すごとに消しカスが1つ出る
  const KASU_MAX = 500;      // 机の上に置ける消しカスの数の上限
  const GROW = 0.035;        // 消しカス1つで面積が何割ふえるか
  const MAX_SCALE = 1.7;     // 大きさの上限（たて・よこの倍率）
  const AIR_PER_SCALE = 1.5; // 大きくなった分だけ空気抵抗を強める（滑る距離が短くなる）
  const SPLIT_MIN = 5;       // これより強く当てられたら、吸収したカスが飛び散る（ぶつかる速さ）
  const SHAVE_SLOW = 3;      // これ以上のカスを、大きい相手から飛び散らせたらスロー演出
  const SLOW_SCALE = 0.2;    // スローのときの時間の進み（1 = ふつう）
  const SLOW_MS = 1000;      // スローの長さ（ミリ秒、実際の時間）
  const GRADE_MS = 1750;     // 先生の採点の長さ
  const PEN_RED = '#e0201b';
  // ---- 黒ずみと白滅（#27） ----
  const BLACK_FULL = 3600;   // これだけのマスを自分で消すと消しゴムが真っ黒になる（ふつうの全力1発でおよそ半分）
  // 黒いほど黒鉛でよく滑る割合（真っ黒で空気抵抗が 1-この値 倍＝滑る距離が約1.06倍）。0 にすると変化なし。
  // 0.25（約1.3倍）だと穢れ満タンで自分のはじきで落ちやすすぎた（#70）
  const BLACK_SLIDE = 0.06;
  const LIB_ERASE_R = 150;   // 白滅で一気に消える円の半径
  const LIB_PUSH_R = 280;    // この距離までの相手を吹き飛ばす
  const LIB_PUSH = 22;       // 真横で受けたときの吹き飛ぶ速さ（遠いほど弱い）
  const LIB_FREEZE = 900;    // 放つ前に時間が止まる長さ（ミリ秒）
  // ---- 陣取りの黒滅：相手を削る ----
  const ZESSHOU_SPILL = 0.8; // 吸収していたカスのうち吐き出す割合
  const ZESSHOU_CHIP = 14;   // 本体が削れて出るカスの数
  const ZESSHOU_WEAR = 0.12; // 本体が削れて小さくなる量（倍率）
  const MAX_WEAR = 0.36;     // 削れる量の上限

  // 毎回同じ絵になるように、決まった順で数を出す乱数
  function seeded(seed) {
    let s = seed;
    return () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
  }

  window.createJintori = function createJintori(cfg) {
    const { engine, view, fx, stage, WIDTH, HEIGHT, DESK, PLAYERS } = cfg; // WIDTH・HEIGHT は机の世界（Matter）の大きさ
    const SCREEN = view.screen; // 画面（重ねるキャンバス）の大きさ。スマホ縦持ちでは縦長になる（#54）
    const { Body, Bodies, Composite, Events, Vector } = Matter;
    const LEFT = DESK.x - DESK.w / 2;
    const TOP = DESK.y - DESK.h / 2;
    const COLS = Math.round(DESK.w / CELL);
    const ROWS = Math.round(DESK.h / CELL);
    const TOTAL = COLS * ROWS;

    let active = false;   // 机に落書きがあり、消すと黒ずむ（はじき落としでも陣取りでも）
    let full = false;     // 陣取りの決まり（陣地の色・消しカス・大きさ・採点・制限ターン）も使う（#29）
    const owner = new Int8Array(TOTAL);   // -1 = まだ消していない / 0・1 = そのプレイヤーの陣地
    let cells = [0, 0];                   // 陣地のマスの数
    let shown = [0, 0];                   // 表示中の得点（カウントアップ用、%）
    let gain = [0, 0];                    // このターンにふえたマスの数
    let gainX = [0, 0];
    let gainY = [0, 0];
    let acc = [0, 0];                     // 消しカスになる前の消した量
    let kasu = [];                        // 机の上の消しカス
    let shotsDone = 0;
    let turnsEach = 8;
    let slow = null;                      // スロー演出 { until }
    let grading = null;                   // 採点の演出
    let timers = [];
    let black = [0, 0];                   // 消しゴムの黒ずみ（0 真っ白 〜 1 真っ黒）
    let bodies = [];                      // 今の試合の消しゴム
    let seriesText = '';                  // はじき落としの3本先取の勝ち数の表示

    // ---- 落書きの絵（キャンバス） ----
    const doodle = document.createElement('canvas');   // 鉛筆の落書き（消すと透明になる）
    doodle.width = DESK.w * TEX;
    doodle.height = DESK.h * TEX;
    const dctx = doodle.getContext('2d');
    const tint = document.createElement('canvas');     // 陣地の色（うすく）
    tint.width = doodle.width;
    tint.height = doodle.height;
    const tctx = tint.getContext('2d');
    const shown3d = document.createElement('canvas');  // 机に貼る絵（陣地の色の上に落書きを重ねる）
    shown3d.width = doodle.width;
    shown3d.height = doodle.height;
    const sctx = shown3d.getContext('2d');
    let dirty = true;

    const tex = new THREE.CanvasTexture(shown3d);
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.anisotropy = 4;
    const sheet = new THREE.Mesh(
      new THREE.PlaneGeometry(DESK.w, DESK.h),
      new THREE.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false, roughness: 0.9 }),
    );
    sheet.rotation.x = -Math.PI / 2;
    sheet.position.set(DESK.x - WIDTH / 2, 0.3, DESK.y - HEIGHT / 2);
    sheet.receiveShadow = true;
    sheet.renderOrder = 1;
    sheet.visible = false;
    view.scene.add(sheet);

    // 鉛筆の線：少しふるえさせて手描きっぽくする
    function pencil(g, rnd, pts, width = 2.4, alpha = 0.8) {
      g.save();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (let pass = 0; pass < 2; pass++) {
        g.strokeStyle = `rgba(48,48,58,${alpha * (pass ? 0.45 : 0.85)})`;
        g.lineWidth = width * TEX * (pass ? 0.6 : 1);
        g.beginPath();
        pts.forEach((p, i) => {
          const j = pass ? 0.9 : 0.4;
          const x = (p.x + (rnd() - 0.5) * j) * TEX;
          const y = (p.y + (rnd() - 0.5) * j) * TEX;
          if (i) g.lineTo(x, y);
          else g.moveTo(x, y);
        });
        g.stroke();
      }
      g.restore();
    }
    function circlePts(cx, cy, rx, ry, n = 28, a0 = 0, turns = 1) {
      const pts = [];
      for (let i = 0; i <= n; i++) {
        const a = a0 + (i / n) * Math.PI * 2 * turns;
        pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
      }
      return pts;
    }
    function write(g, rnd, text, x, y, size, rot = 0) {
      g.save();
      g.translate(x * TEX, y * TEX);
      g.rotate(rot);
      g.font = `bold ${size * TEX}px "Hiragino Maru Gothic ProN", "Yu Gothic", "Hiragino Sans", system-ui, sans-serif`;
      g.textBaseline = 'middle';
      g.fillStyle = 'rgba(48,48,58,0.78)';
      g.fillText(text, 0, 0);
      g.fillStyle = 'rgba(48,48,58,0.25)';
      g.fillText(text, 0.8 * TEX, 0.6 * TEX);
      g.restore();
    }

    // 落書きいろいろ（机の上の座標は左上が 0,0）
    const DOODLES = [
      // 算数の宿題
      (g, r, x, y) => {
        ['3＋5＝8', '12－7＝5', '4×6＝24', '18÷3＝6'].forEach((s, i) => write(g, r, s, x, y + i * 26, 19, -0.03));
      },
      (g, r, x, y) => {
        ['1/2＋1/4＝3/4', '25×4＝100', '7×8＝56'].forEach((s, i) => write(g, r, s, x, y + i * 26, 18, 0.04));
      },
      // 漢字の練習
      (g, r, x, y) => {
        ['山', '川', '森', '空'].forEach((s, i) => write(g, r, s, x + i * 34, y, 28, (r() - 0.5) * 0.2));
        write(g, r, 'がっこう', x, y + 34, 16);
      },
      // にこにこの顔
      (g, r, x, y) => {
        pencil(g, r, circlePts(x, y, 30, 28));
        pencil(g, r, circlePts(x - 10, y - 7, 3, 4, 10));
        pencil(g, r, circlePts(x + 10, y - 7, 3, 4, 10));
        const m = [];
        for (let i = 0; i <= 12; i++) m.push({ x: x - 14 + i * (28 / 12), y: y + 8 + Math.sin((i / 12) * Math.PI) * 9 });
        pencil(g, r, m);
      },
      // ほし
      (g, r, x, y) => {
        const pts = [];
        for (let i = 0; i <= 5; i++) {
          const a = -Math.PI / 2 + i * (Math.PI * 4 / 5);
          pts.push({ x: x + Math.cos(a) * 30, y: y + Math.sin(a) * 30 });
        }
        pencil(g, r, pts, 2.6);
      },
      // ねこ
      (g, r, x, y) => {
        pencil(g, r, circlePts(x, y, 30, 25));
        pencil(g, r, [{ x: x - 26, y: y - 12 }, { x: x - 22, y: y - 38 }, { x: x - 6, y: y - 24 }]);
        pencil(g, r, [{ x: x + 26, y: y - 12 }, { x: x + 22, y: y - 38 }, { x: x + 6, y: y - 24 }]);
        pencil(g, r, circlePts(x - 10, y - 4, 3, 3, 8));
        pencil(g, r, circlePts(x + 10, y - 4, 3, 3, 8));
        [-1, 1].forEach((s) => {
          pencil(g, r, [{ x: x + s * 14, y: y + 6 }, { x: x + s * 42, y: y + 2 }], 1.6);
          pencil(g, r, [{ x: x + s * 14, y: y + 10 }, { x: x + s * 42, y: y + 14 }], 1.6);
        });
      },
      // いえ
      (g, r, x, y) => {
        pencil(g, r, [{ x: x - 32, y: y }, { x: x - 32, y: y + 40 }, { x: x + 32, y: y + 40 }, { x: x + 32, y: y }, { x: x - 32, y: y }]);
        pencil(g, r, [{ x: x - 40, y: y + 2 }, { x: x, y: y - 30 }, { x: x + 40, y: y + 2 }]);
        pencil(g, r, [{ x: x - 8, y: y + 40 }, { x: x - 8, y: y + 18 }, { x: x + 8, y: y + 18 }, { x: x + 8, y: y + 40 }]);
      },
      // くるま
      (g, r, x, y) => {
        pencil(g, r, [{ x: x - 44, y: y + 10 }, { x: x - 44, y: y - 6 }, { x: x - 22, y: y - 8 }, { x: x - 12, y: y - 26 }, { x: x + 18, y: y - 26 }, { x: x + 30, y: y - 8 }, { x: x + 44, y: y - 6 }, { x: x + 44, y: y + 10 }, { x: x - 44, y: y + 10 }]);
        pencil(g, r, circlePts(x - 24, y + 12, 9, 9, 16));
        pencil(g, r, circlePts(x + 24, y + 12, 9, 9, 16));
      },
      // うずまき
      (g, r, x, y) => {
        const pts = [];
        for (let i = 0; i <= 80; i++) {
          const a = (i / 80) * Math.PI * 7;
          const rr = 2 + i * 0.4;
          pts.push({ x: x + Math.cos(a) * rr, y: y + Math.sin(a) * rr });
        }
        pencil(g, r, pts, 2);
      },
      // まるばつ
      (g, r, x, y) => {
        [-1, 1].forEach((s) => {
          pencil(g, r, [{ x: x + s * 13, y: y - 38 }, { x: x + s * 13, y: y + 38 }]);
          pencil(g, r, [{ x: x - 38, y: y + s * 13 }, { x: x + 38, y: y + s * 13 }]);
        });
        pencil(g, r, circlePts(x - 26, y - 26, 8, 8, 14));
        pencil(g, r, [{ x: x - 6, y: y - 6 }, { x: x + 6, y: y + 6 }]);
        pencil(g, r, [{ x: x + 6, y: y - 6 }, { x: x - 6, y: y + 6 }]);
        pencil(g, r, circlePts(x + 26, y + 26, 8, 8, 14));
      },
      // ロケット
      (g, r, x, y) => {
        pencil(g, r, [{ x: x, y: y - 40 }, { x: x + 14, y: y - 14 }, { x: x + 14, y: y + 24 }, { x: x - 14, y: y + 24 }, { x: x - 14, y: y - 14 }, { x: x, y: y - 40 }]);
        pencil(g, r, circlePts(x, y - 6, 6, 6, 12));
        pencil(g, r, [{ x: x - 14, y: y + 10 }, { x: x - 26, y: y + 30 }, { x: x - 14, y: y + 24 }]);
        pencil(g, r, [{ x: x + 14, y: y + 10 }, { x: x + 26, y: y + 30 }, { x: x + 14, y: y + 24 }]);
        pencil(g, r, [{ x: x - 6, y: y + 28 }, { x: x, y: y + 44 }, { x: x + 6, y: y + 28 }], 1.8);
      },
      // ひらがな
      (g, r, x, y) => {
        write(g, r, 'あいうえお', x, y, 22, -0.05);
        write(g, r, 'かきくけこ', x, y + 28, 22, -0.02);
      },
      // 時間わり
      (g, r, x, y) => {
        write(g, r, 'げつ：こくご', x, y, 16);
        write(g, r, 'か：さんすう', x, y + 22, 16);
        write(g, r, 'すい：たいいく', x, y + 44, 16);
      },
    ];

    // ---- 本が進むほど大人っぽくなる文字（#36）----
    // 1本目は小学生の落書きだけ。2本目から中学・高校っぽい式やことばが混ざり、
    // 3本目からは物理の方程式や、ちょっと大人のことばが増えていく
    const CELL_W = DESK.w / 6; // 落書きのマス1つの幅。はみ出す式は小さく書いてとなりと重ならないようにする
    function lines(arr, size, step) {
      return (g, r, x, y) => {
        g.font = `bold ${size * TEX}px "Hiragino Maru Gothic ProN", "Yu Gothic", "Hiragino Sans", system-ui, sans-serif`;
        const w = Math.max(...arr.map((s) => g.measureText(s).width)) / TEX;
        const k = Math.min(1, (CELL_W - 14) / w);
        arr.forEach((s, i) => write(g, r, s, x, y + i * step * k, size * k, (r() - 0.5) * 0.06));
      };
    }
    // 長い文は10文字くらいずつで折り返す
    function prose(text, size = 13) {
      const out = [];
      let cur = '';
      const chars = [...text];
      chars.forEach((ch, i) => {
        cur += ch;
        // 句読点や閉じかっこが行の頭に来ないように、次の文字がそれなら折り返さない
        if (cur.length >= 10 && !'、。…」！？'.includes(chars[i + 1] || '')) { out.push(cur); cur = ''; }
      });
      if (cur) out.push(cur);
      return lines(out, size, size + 5);
    }
    const MID_TEXT = [
      lines(['E＝mc²'], 24, 0),
      lines(['F＝ma', 'p＝mv'], 20, 26),
      lines(['sin²θ＋cos²θ＝1'], 17, 0),
      lines(['(x＋1)²', '＝x²＋2x＋1'], 16, 22),
      lines(['a²＋b²＝c²'], 20, 0),
      prose('空にある星をひとつ欲しいと思いませんか？', 14),
    ];
    const ADULT_TEXT = [
      lines(['∇・E＝ρ/ε₀', '∇・B＝0', '∇×E＝－∂B/∂t', '∇×B＝μ₀J＋μ₀ε₀∂E/∂t'], 12, 17), // マクスウェル方程式
      lines(['iħ ∂ψ/∂t＝Ĥψ'], 18, 0),                     // シュレーディンガー方程式
      lines(['Gμν＋Λgμν', '＝(8πG/c⁴)Tμν'], 15, 20),      // アインシュタイン方程式
      (g, r, x, y) => { // オイラーの等式（iπ は右上に小さく）
        write(g, r, 'e', x, y, 22);
        write(g, r, 'iπ', x + 13, y - 9, 12);
        write(g, r, '＋1＝0', x + 30, y, 20);
      },
      lines(['S＝k log W'], 19, 0),                          // ボルツマンの式
      lines(['ΔxΔp ≧ ħ/2'], 18, 0),                          // 不確定性原理
      prose('心臓の音がうるさくて、もう、花火の音は聞こえない'),
      prose('「待ってる」なんて言わなければよかった。言ってしまったから、約束が生まれてしまったから…', 12),
      prose('一昨日と昨日と今日だけじゃありません。初めて逢ったときから、ずっと、あなたのことが好きです。', 12),
    ];
    // 文字の落書きを置きかえる割合と、置きかえ先（中学・高校 / 大人）の割合
    function textLevel(round) {
      if (round <= 1) return { swap: 0, adult: 0 };
      if (round === 2) return { swap: 0.6, adult: 0.25 };
      if (round === 3) return { swap: 0.85, adult: 0.6 };
      return { swap: 1, adult: 0.85 };
    }
    let round = 1;

    function drawDoodles() {
      const g = dctx;
      const W = doodle.width;
      const H = doodle.height;
      g.clearRect(0, 0, W, H);
      const rnd = seeded(20261130 + (round - 1) * 7919); // オンラインでも同じ本なら同じ落書き
      const lv = textLevel(round);
      const bags = { mid: [], adult: [] };
      const pick = (k, pool) => {
        if (!bags[k].length) bags[k] = pool.map((_, i) => i).sort(() => rnd() - 0.5);
        return pool[bags[k].pop()];
      };
      // 机全体のうすい鉛筆のよごれ（ここも消すときれいになる）
      g.fillStyle = 'rgba(60,60,72,0.3)';
      g.fillRect(0, 0, W, H);
      for (let i = 0; i < 1400; i++) {
        const x = rnd() * DESK.w;
        const y = rnd() * DESK.h;
        const a = -0.7 + (rnd() - 0.5) * 0.4;
        const len = 6 + rnd() * 18;
        g.strokeStyle = `rgba(50,50,60,${0.08 + rnd() * 0.12})`;
        g.lineWidth = (0.8 + rnd() * 1.4) * TEX;
        g.beginPath();
        g.moveTo(x * TEX, y * TEX);
        g.lineTo((x + Math.cos(a) * len) * TEX, (y + Math.sin(a) * len) * TEX);
        g.stroke();
      }
      // 落書きを格子状に、少しずらして並べる（真ん中のスタート位置のあたりも含めて全体に）。
      // 種類は全部を1回ずつ使ってから混ぜ直すので、同じ絵が近くに並びにくい
      const cols = 6;
      const rows = 4;
      let bag = [];
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const x = (col + 0.5) * (DESK.w / cols) + (rnd() - 0.5) * 40;
          const y = (row + 0.5) * (DESK.h / rows) + (rnd() - 0.5) * 30;
          if (!bag.length) bag = DOODLES.map((_, i) => i).sort(() => rnd() - 0.5);
          const idx = bag.pop();
          let fn = DOODLES[idx];
          const isText = [0, 1, 2, 11, 12].includes(idx); // 文字は左上から書くので、少し左上へずらす
          if (isText && rnd() < lv.swap) {
            // 大人っぽい文字はマスの左はしから書く（幅はマスにおさまるよう lines が縮める）
            const f = rnd() < lv.adult ? pick('adult', ADULT_TEXT) : pick('mid', MID_TEXT);
            f(g, rnd, col * CELL_W + 7, y - 26);
            continue;
          }
          fn(g, rnd, isText ? x - 50 : x, isText ? y - 26 : y);
        }
      }
      // 落書きのすき間のぐるぐる線
      for (let i = 0; i < 26; i++) {
        let x = rnd() * DESK.w;
        let y = rnd() * DESK.h;
        let a = rnd() * Math.PI * 2;
        const pts = [{ x, y }];
        for (let j = 0; j < 18; j++) {
          a += (rnd() - 0.5) * 1.2;
          x += Math.cos(a) * 6;
          y += Math.sin(a) * 6;
          pts.push({ x, y });
        }
        pencil(g, rnd, pts, 1.6, 0.6);
      }
    }

    // ---- 陣地とマス目 ----
    function tintColor(player) {
      return player === 0 ? 'rgba(224,90,71,0.26)' : 'rgba(40,110,230,0.4)';
    }

    function claim(c, r, player) {
      const i = r * COLS + c;
      if (owner[i] !== -1) return;
      owner[i] = player;
      cells[player]++;
      gain[player]++;
      gainX[player] += LEFT + (c + 0.5) * CELL;
      gainY[player] += TOP + (r + 0.5) * CELL;
      acc[player]++;
      black[player] = Math.min(1, black[player] + 1 / BLACK_FULL);
      if (!full) return; // はじき落としでは陣地の色を塗らない（落書きが消えて黒ずむだけ）
      tctx.fillStyle = tintColor(player);
      tctx.fillRect(c * CELL * TEX, r * CELL * TEX, CELL * TEX, CELL * TEX);
    }

    // 消しゴムが (x, y)・向き angle にあるときの形で、落書きを消して陣地にする
    function stamp(body, x, y, angle) {
      const t = body.plugin.type;
      const s = body.plugin.scale || 1;
      const hw = (t.w * s) / 2;
      const hh = (t.h * s) / 2;
      const player = body.plugin.player;
      // 落書きを消す（角の丸い四角の形に透明にする）
      dctx.save();
      dctx.translate((x - LEFT) * TEX, (y - TOP) * TEX);
      dctx.rotate(angle);
      dctx.globalCompositeOperation = 'destination-out';
      dctx.fillStyle = '#000';
      dctx.beginPath();
      dctx.roundRect(-hw * TEX, -hh * TEX, hw * 2 * TEX, hh * 2 * TEX, t.chamfer * s * TEX);
      dctx.fill();
      dctx.restore();
      // マス目の中心が消しゴムの形の中に入っていれば、そのマスを陣地にする
      const R = Math.hypot(hw, hh);
      const c0 = Math.max(0, Math.floor((x - R - LEFT) / CELL));
      const c1 = Math.min(COLS - 1, Math.floor((x + R - LEFT) / CELL));
      const r0 = Math.max(0, Math.floor((y - R - TOP) / CELL));
      const r1 = Math.min(ROWS - 1, Math.floor((y + R - TOP) / CELL));
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      for (let r = r0; r <= r1; r++) {
        const dy = TOP + (r + 0.5) * CELL - y;
        for (let c = c0; c <= c1; c++) {
          const dx = LEFT + (c + 0.5) * CELL - x;
          const lx = dx * cos + dy * sin;
          const ly = -dx * sin + dy * cos;
          if (Math.abs(lx) <= hw && Math.abs(ly) <= hh) claim(c, r, player);
        }
      }
      dirty = true;
    }

    // ---- CPUの先読み用：はじいた道で新しく消せる広さを数える（#100） ----
    // 本番の stamp と同じ形で、まだ誰も消していないマスを数える（盤面は変えない）。
    // 何十通りも試すので、マスは2つおきに見て4倍して数える
    const simMark = new Uint16Array(TOTAL);
    let simGen = 0;
    let simGain = [0, 0];
    function simStart(list) {
      simGain = [0, 0];
      if (!full) return;
      if (++simGen > 65535) { simMark.fill(0); simGen = 1; }
      list.forEach((b) => { b.plugin.sp = { x: b.position.x, y: b.position.y, a: b.angle }; });
    }
    function simStamp(body, x, y, angle) {
      const t = body.plugin.type;
      const s = body.plugin.scale || 1;
      const hw = (t.w * s) / 2;
      const hh = (t.h * s) / 2;
      const player = body.plugin.player;
      const R = Math.hypot(hw, hh);
      const c0 = Math.max(0, Math.floor((x - R - LEFT) / CELL)) & ~1;
      const c1 = Math.min(COLS - 1, Math.floor((x + R - LEFT) / CELL));
      const r0 = Math.max(0, Math.floor((y - R - TOP) / CELL)) & ~1;
      const r1 = Math.min(ROWS - 1, Math.floor((y + R - TOP) / CELL));
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      for (let r = r0; r <= r1; r += 2) {
        const dy = TOP + (r + 0.5) * CELL - y;
        for (let c = c0; c <= c1; c += 2) {
          const i = r * COLS + c;
          if (owner[i] !== -1 || simMark[i] === simGen) continue;
          const dx = LEFT + (c + 0.5) * CELL - x;
          const lx = dx * cos + dy * sin;
          const ly = -dx * sin + dy * cos;
          if (Math.abs(lx) <= hw && Math.abs(ly) <= hh) {
            simMark[i] = simGen;
            simGain[player] += 4;
          }
        }
      }
    }
    function simStep(list) {
      if (!full) return;
      list.forEach((b) => {
        const p = b.plugin;
        const prev = p.sp;
        p.sp = { x: b.position.x, y: b.position.y, a: b.angle };
        if (!prev || p.fallen || !onDesk(b.position.x, b.position.y)) return;
        const dx = b.position.x - prev.x;
        const dy = b.position.y - prev.y;
        const da = b.angle - prev.a;
        const d = Math.hypot(dx, dy);
        if (d < 0.05 && Math.abs(da) < 0.002) return;
        const n = Math.max(1, Math.ceil(Math.max(d / 5, Math.abs(da) / 0.15)));
        for (let i = 1; i <= n; i++) {
          const k = i / n;
          simStamp(b, prev.x + dx * k, prev.y + dy * k, prev.a + da * k);
        }
      });
    }
    // 先読みで新しく消えた広さ（%）
    function simArea() { return [pct(simGain[0]), pct(simGain[1])]; }

    function onDesk(x, y) {
      return x >= LEFT && x <= LEFT + DESK.w && y >= TOP && y <= TOP + DESK.h;
    }

    // ---- 大きさ（消しカスの吸収） ----
    function scaleFor(n) {
      return Math.min(MAX_SCALE, Math.sqrt(1 + n * GROW));
    }
    function setScale(body, s) {
      const p = body.plugin;
      const f = s / (p.scale || 1);
      if (Math.abs(f - 1) > 1e-4) Body.scale(body, f, f); // 重さ（質量）も面積に合わせてふえる
      p.scale = s;
      updateAir(body);
      const w = p.weakBase;
      if (w) p.weak = { x: w.x * s, y: w.y * s, r: w.r * s }; // 弱点も大きくなる（光の輪は3Dで一緒に大きくなる）
    }
    // ふだんの空気抵抗：大きいほど強く（滑る距離が短い）、黒いほど弱くなる（黒鉛でよく滑る）
    function updateAir(body) {
      const p = body.plugin;
      p.black = black[p.player];
      p.air = p.type.frictionAir * (1 + ((p.scale || 1) - 1) * AIR_PER_SCALE) * (1 - p.black * BLACK_SLIDE);
      // はじかれてまだ何にも当たっていないジャンボは、当たるまでの小さい空気抵抗のまま（#64、main.js の glideAirOf）
      const floor = p.gliding && p.type.glideAir ? p.air * (p.type.glideAir / p.type.frictionAir) : p.air;
      body.frictionAir = Math.max(body.frictionAir, floor);
    }
    // 大きさ＝吸収したカスで大きく、削られた分（wear）だけ小さく、絶消を放った反動（shrink）でさらに小さく
    function sizeOf(p) {
      return Math.max(0.6, scaleFor(p.kasu || 0) - (p.wear || 0)) * (p.shrink || 1);
    }
    function addKasu(body, n) {
      body.plugin.kasu = Math.max(0, (body.plugin.kasu || 0) + n);
      setScale(body, sizeOf(body.plugin));
    }

    // ---- 消しカス ----
    // block：このターンのうちは拾えない消しゴム（飛び散らせた本人がすぐ吸い直さないように）
    function newKasu(x, y, vx, vy, ready, vz = 0, block = null) {
      if (kasu.length >= KASU_MAX) return;
      kasu.push({
        x, y, vx, vy, z: vz > 0 ? 2 : 0, vz, ready, block,
        rot: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 0.3,
        len: 7 + Math.random() * 7, rad: 2.4 + Math.random() * 1.6,
      });
    }

    // 消したそばに、消しゴムの横へこぼれるように出す（そのターンのうちは拾えない）
    function dropFrom(body) {
      const v = body.velocity;
      const sp = Math.hypot(v.x, v.y);
      const dir = sp > 0.1 ? { x: v.x / sp, y: v.y / sp } : { x: Math.cos(body.angle), y: Math.sin(body.angle) };
      const side = Math.random() < 0.5 ? -1 : 1;
      const perp = { x: -dir.y * side, y: dir.x * side };
      const t = body.plugin.type;
      const s = body.plugin.scale || 1;
      const off = (Math.hypot(t.w, t.h) * s) / 2 * 0.62 + 4 + Math.random() * 10;
      const back = Math.random() * 16;
      newKasu(
        body.position.x + perp.x * off - dir.x * back,
        body.position.y + perp.y * off - dir.y * back,
        perp.x * (0.3 + Math.random() * 0.9) + dir.x * Math.random() * 0.6,
        perp.y * (0.3 + Math.random() * 0.9) + dir.y * Math.random() * 0.6,
        false,
      );
    }

    // body から n 個のカスを、向き dir のまわりへ飛び散らせる（すぐに拾えるが、飛び散らせた本人はこのターンは拾えない）
    function burst(body, n, dir, speed) {
      for (let i = 0; i < n; i++) {
        const a = Math.atan2(dir.y, dir.x) + (Math.random() - 0.5) * 2.6;
        const sp = speed * (0.4 + Math.random() * 0.8);
        newKasu(
          body.position.x + (Math.random() - 0.5) * 10,
          body.position.y + (Math.random() - 0.5) * 10,
          Math.cos(a) * sp, Math.sin(a) * sp, true, 2 + Math.random() * 5, body,
        );
      }
    }

    // 1回の物理の更新ごとにカスを動かす（スロー演出のときはゆっくり動く）
    function stepKasu() {
      const ts = engine.timing.timeScale;
      kasu = kasu.filter((k) => {
        k.x += k.vx * ts;
        k.y += k.vy * ts;
        k.rot += k.spin * ts;
        const on = onDesk(k.x, k.y);
        if (k.z > 0 || k.vz !== 0 || !on) {
          k.vz -= 0.35 * ts;
          k.z += k.vz * ts;
          if (on && k.z <= 0 && k.vz < 0) {
            k.z = 0;
            k.vz = -k.vz * 0.3;
            if (k.vz < 0.8) k.vz = 0;
          }
        }
        const fr = Math.pow(k.z > 0.5 ? 0.99 : 0.88, ts);
        k.vx *= fr;
        k.vy *= fr;
        k.spin *= fr;
        return k.z > -260;
      });
    }

    // 動いている消しゴムに触れたカスを吸収する
    function pickUp(erasers) {
      erasers.forEach((b) => {
        if (b.plugin.fallen || (b.speed < 0.15 && Math.abs(b.angularVelocity) < 0.003)) return;
        const t = b.plugin.type;
        const s = b.plugin.scale || 1;
        const hw = (t.w * s) / 2 + 2;
        const hh = (t.h * s) / 2 + 2;
        const cos = Math.cos(b.angle);
        const sin = Math.sin(b.angle);
        let got = 0;
        kasu = kasu.filter((k) => {
          if (!k.ready || k.z > 8 || k.block === b) return true;
          const dx = k.x - b.position.x;
          const dy = k.y - b.position.y;
          if (Math.abs(dx * cos + dy * sin) <= hw && Math.abs(-dx * sin + dy * cos) <= hh) {
            got++;
            return false;
          }
          return true;
        });
        if (got) {
          addKasu(b, got);
          fx.tone(500 + Math.min(600, b.plugin.kasu * 12), 0, 0.08, 'sine', 0.06);
        }
      });
    }

    // ---- 消しカスの3D表示（同じ形をたくさん描く InstancedMesh） ----
    const kasuGeo = new THREE.CylinderGeometry(1, 1, 1, 6);
    kasuGeo.rotateZ(Math.PI / 2); // 長さが x 方向の、ころっとした棒
    const kasuMesh = new THREE.InstancedMesh(
      kasuGeo,
      new THREE.MeshStandardMaterial({ color: 0xf1ede4, roughness: 1 }),
      KASU_MAX,
    );
    kasuMesh.castShadow = true;
    kasuMesh.frustumCulled = false; // 粒は机じゅうに散らばるので、画面外かどうかの判定はしない
    kasuMesh.count = 0;
    kasuMesh.visible = false;
    view.scene.add(kasuMesh);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const UP = new THREE.Vector3(0, 1, 0);

    // ---- 先生の採点・得点の表示（2D） ----
    const canvas = document.createElement('canvas');
    canvas.className = 'jin-canvas';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    view.fitCanvas(canvas, dpr);
    const ctx = canvas.getContext('2d');

    const hud = document.createElement('div');
    hud.className = 'jin-hud';
    hud.hidden = true;
    hud.innerHTML = `
      <span class="jin-score p1"><span class="jin-name"></span><b>0.0%</b></span>
      <span class="jin-left"></span>
      <span class="jin-score p2"><span class="jin-name"></span><b>0.0%</b></span>
      <span class="jin-bar"><i class="b1"></i><i class="b2"></i></span>
      <span class="jin-black p1"><span class="jin-black-label">穢れ</span><span class="jin-meter"><i></i></span></span>
      <span></span>
      <span class="jin-black p2"><span class="jin-meter"><i></i></span><span class="jin-black-label">穢れ</span></span>`;
    stage.append(canvas);
    // 得点表示は机の下の帯に置く（#85）。机の上の落書きや消しゴムを隠さない
    (document.getElementById('hud-band') || stage).append(hud);
    const hudScores = hud.querySelectorAll('.jin-score b');
    const hudNames = hud.querySelectorAll('.jin-name');
    const hudLeft = hud.querySelector('.jin-left');
    const hudBlack = hud.querySelectorAll('.jin-black');
    const bar1 = hud.querySelector('.b1');
    const bar2 = hud.querySelector('.b2');

    function pct(n) { return (n / TOTAL) * 100; }
    function updateHud() {
      hudNames[0].textContent = PLAYERS[0].name;
      hudNames[1].textContent = PLAYERS[1].name;
      hudScores[0].textContent = `${shown[0].toFixed(1)}%`;
      hudScores[1].textContent = `${shown[1].toFixed(1)}%`;
      bar1.style.width = `${shown[0]}%`;
      bar2.style.width = `${shown[1]}%`;
      const left = Math.max(0, turnsEach * 2 - shotsDone);
      hudLeft.textContent = !full ? seriesText : left > 0 ? `のこり ${left} 回` : '最後の採点';
      updateBlackHud();
    }
    function updateBlackHud() {
      hudBlack.forEach((el, i) => {
        el.querySelector('i').style.width = `${black[i] * 100}%`;
        el.classList.toggle('full', black[i] >= 1);
        el.querySelector('.jin-black-label').textContent = black[i] >= 1 ? '開放可能' : '穢れ';
      });
    }

    // 花丸の道すじ（画面の座標）：まん中のうずまき → まわりの花びら
    function hanamaruPath(c, R) {
      const pts = [];
      for (let i = 0; i <= 50; i++) {
        const u = i / 50;
        const a = Math.PI + u * Math.PI * 2 * 2.2;
        const r = R * (0.1 + 0.42 * u);
        pts.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r * 0.92 });
      }
      for (let i = 0; i <= 160; i++) {
        const a = Math.PI * 0.2 + (i / 160) * Math.PI * 2;
        pts.push({
          x: c.x + Math.cos(a) * R * 0.8 + Math.cos(a * 8) * R * 0.24,
          y: (c.y + Math.sin(a) * R * 0.8 + Math.sin(a * 8) * R * 0.24),
        });
      }
      return pts;
    }

    // 先生の手と赤ペン（ペン先が (x, y)）
    function drawTeacherHand(x, y, alpha) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.rotate(0.55);
      // そで（緑のカーディガン）
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#3f6b55';
      ctx.lineWidth = 44;
      ctx.beginPath();
      ctx.moveTo(30, -78);
      ctx.lineTo(40, -260);
      ctx.stroke();
      ctx.strokeStyle = '#f4f0e6';
      ctx.lineWidth = 46;
      ctx.beginPath();
      ctx.moveTo(30, -84);
      ctx.lineTo(31, -92);
      ctx.stroke();
      // ペン
      ctx.fillStyle = '#c91a16';
      ctx.fillRect(-6, -118, 12, 98);
      ctx.fillStyle = '#7a0d0a';
      ctx.fillRect(-6, -60, 12, 5);
      ctx.fillStyle = '#f2f2f2';
      ctx.beginPath();
      ctx.moveTo(-6, -20);
      ctx.lineTo(6, -20);
      ctx.lineTo(2, -4);
      ctx.lineTo(-2, -4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = PEN_RED;
      ctx.beginPath();
      ctx.moveTo(-2, -5);
      ctx.lineTo(2, -5);
      ctx.lineTo(0, 0);
      ctx.closePath();
      ctx.fill();
      // 手
      ctx.fillStyle = '#f3c9a5';
      ctx.strokeStyle = 'rgba(150,90,60,0.6)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(18, -62, 26, 22, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      [[-2, -36, 9, 6], [2, -46, 9, 6], [8, -54, 9, 6]].forEach(([ex, ey, rx, ry]) => {
        ctx.beginPath();
        ctx.ellipse(ex, ey, rx, ry, -0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
      ctx.beginPath(); // 親指
      ctx.ellipse(-10, -56, 12, 7, 1.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    function stampText(sum) {
      if (sum >= 3) return ['たいへん', 'よく', 'できました'];
      if (sum >= 1.2) return ['よく', 'できました', ''];
      return ['がんばり', 'ましょう', ''];
    }

    function drawStamp(x, y, lines, k) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.18);
      const s = 1 + (1 - k) * 0.9;
      ctx.scale(s, s);
      ctx.globalAlpha = Math.min(1, k * 1.5) * 0.92;
      ctx.strokeStyle = PEN_RED;
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, 36, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, 31, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = PEN_RED;
      ctx.font = 'bold 12px "Hiragino Maru Gothic ProN", "Yu Gothic", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const used = lines.filter(Boolean);
      used.forEach((l, i) => ctx.fillText(l, 0, (i - (used.length - 1) / 2) * 15));
      ctx.restore();
    }

    function ease(t) { return t < 0 ? 0 : t > 1 ? 1 : 1 - Math.pow(1 - t, 3); }

    function drawGrading(now) {
      view.fitCanvas(canvas, dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, SCREEN.w, SCREEN.h);
      if (!grading) return;
      const g = grading;
      const t = now - g.t0;
      // 花丸（ペンでなぞった分だけ）
      const drawK = Math.max(0, Math.min(1, (t - 330) / 620));
      const n = Math.floor(g.path.length * drawK);
      const fade = t > GRADE_MS - 250 ? Math.max(0, (GRADE_MS - t) / 250) : 1;
      if (n > 1) {
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.strokeStyle = PEN_RED;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          if (i) ctx.lineTo(g.path[i].x, g.path[i].y);
          else ctx.moveTo(g.path[i].x, g.path[i].y);
        }
        ctx.stroke();
        ctx.restore();
      }
      // ハンコ
      if (t > 1000) {
        const k = ease((t - 1000) / 160);
        ctx.save();
        ctx.globalAlpha = fade;
        drawStamp(g.c.x + g.R * 1.25, g.c.y + g.R * 0.45, g.stamp, k);
        ctx.restore();
        if (!g.thumped) {
          g.thumped = true;
          fx.noise(0, 0.12, 0.45, 300, 0.7);
          fx.tone(110, 0, 0.18, 'sine', 0.35, 60);
        }
      }
      // ふえた得点（プレイヤーの色で、カウントアップ）
      const up = ease((t - 550) / 650);
      if (t > 550) {
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.font = 'bold 22px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.lineWidth = 5;
        ctx.lineJoin = 'round';
        let line = 0;
        [0, 1].forEach((p) => {
          if (!g.gains[p]) return;
          const txt = `${PLAYERS[p].name} +${(g.gains[p] * up).toFixed(1)}%`;
          const y = g.c.y - g.R - 8 - line * 26;
          ctx.strokeStyle = 'rgba(255,255,255,0.95)';
          ctx.strokeText(txt, g.c.x, y);
          ctx.fillStyle = PLAYERS[p].color;
          ctx.fillText(txt, g.c.x, y);
          line++;
        });
        ctx.restore();
        shown = [0, 1].map((p) => g.from[p] + (g.to[p] - g.from[p]) * up);
        updateHud();
        // カウントアップの音（だんだん高く）
        const tick = Math.floor(up * 8);
        if (tick > g.ticks && up < 1) {
          g.ticks = tick;
          fx.tone(700 + tick * 90, 0, 0.05, 'square', 0.04);
        }
      }
      // 先生の手：右上から入ってきて、花丸をなぞり、右上へ帰る
      let tip;
      let alpha = 1;
      if (t < 330) {
        const k = ease(t / 330);
        const start = { x: SCREEN.w + 120, y: -60 };
        tip = { x: start.x + (g.path[0].x - start.x) * k, y: start.y + (g.path[0].y - start.y) * k };
      } else if (t < 950) {
        tip = g.path[Math.max(0, n - 1)];
      } else {
        const k = ease((t - 1150) / 450);
        const end = g.path[g.path.length - 1];
        tip = { x: end.x + (SCREEN.w + 160 - end.x) * k, y: end.y + (-80 - end.y) * k };
        alpha = 1 - Math.max(0, k - 0.6) / 0.4;
      }
      if (t < GRADE_MS) drawTeacherHand(tip.x, tip.y, alpha);
      if (t < GRADE_MS) requestAnimationFrame(drawGrading);
      else {
        grading = null;
        ctx.clearRect(0, 0, SCREEN.w, SCREEN.h);
      }
    }

    // ---- 毎フレームの3D更新 ----
    view.addFrameHook((now) => {
      if (!active) return;
      if (dirty) {
        sctx.clearRect(0, 0, shown3d.width, shown3d.height);
        sctx.drawImage(tint, 0, 0);
        sctx.drawImage(doodle, 0, 0);
        tex.needsUpdate = true;
        dirty = false;
      }
      kasu.forEach((k, i) => {
        pos.set(k.x - WIDTH / 2, k.rad + Math.max(k.z, -300), k.y - HEIGHT / 2);
        q.setFromAxisAngle(UP, -k.rot);
        scl.set(k.len, k.rad, k.rad);
        m4.compose(pos, q, scl);
        kasuMesh.setMatrixAt(i, m4);
      });
      kasuMesh.count = kasu.length;
      kasuMesh.instanceMatrix.needsUpdate = true;
      // スロー演出：時間の進みを遅くし、終わったらなめらかに戻す
      if (slow) {
        if (now < slow.until) engine.timing.timeScale = SLOW_SCALE;
        else {
          const k = Math.min(1, (now - slow.until) / 350);
          engine.timing.timeScale = SLOW_SCALE + (1 - SLOW_SCALE) * k;
          if (k >= 1) slow = null;
        }
      }
    });

    Events.on(engine, 'afterUpdate', () => {
      if (active) stepKasu();
    });

    // ---- main.js から呼ぶ窓口 ----
    // opts.full = false なら、はじき落とし用（落書きと黒ずみ・白滅だけ）
    function start(erasers, opts = {}) {
      active = true;
      full = opts.full !== false;
      hud.classList.toggle('lite', !full);
      turnsEach = opts.turnsEach || 8;
      owner.fill(-1);
      cells = [0, 0];
      shown = [0, 0];
      gain = [0, 0];
      acc = [0, 0];
      kasu = [];
      shotsDone = 0;
      slow = null;
      grading = null;
      skipGrade = null;
      engine.timing.timeScale = 1;
      timers.forEach(clearTimeout);
      timers = [];
      round = opts.round || 1;
      purged = false;
      drawDoodles();
      tctx.clearRect(0, 0, tint.width, tint.height);
      dirty = true;
      sheet.visible = true;
      setFences(full);
      kasuMesh.visible = full;
      hud.hidden = false;
      black = opts.black ? opts.black.slice() : [0, 0]; // 3本先取では穢れを次の本へ引き継ぐ（#33）
      bodies = erasers;
      erasers.forEach((b) => {
        b.plugin.kasu = 0;
        b.plugin.scale = 1;
        b.plugin.wear = 0;
        b.plugin.shrink = 1;
        b.plugin.black = 0;
        b.plugin.air = b.plugin.type.frictionAir;
      });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      updateHud();
    }

    function stop() {
      active = false;
      perfectAnim = null;
      inkAnim = null;
      ink.visible = false;
      full = false;
      bodies = [];
      sheet.visible = false;
      setFences(false);
      kasuMesh.visible = false;
      kasu = [];
      hud.hidden = true;
      slow = null;
      grading = null;
      engine.timing.timeScale = 1;
      timers.forEach(clearTimeout);
      timers = [];
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    // はじいた瞬間：このターンの記録を始める
    function beginTurn(erasers) {
      if (!active) return;
      gain = [0, 0];
      gainX = [0, 0];
      gainY = [0, 0];
      erasers.forEach((b) => {
        b.plugin.ep = { x: b.position.x, y: b.position.y, a: b.angle };
      });
    }

    // 動いている間、物理の1回の更新ごとに呼ぶ：通った跡を消し、カスを出し、カスを拾う
    function step(erasers) {
      if (!active) return;
      erasers.forEach((b) => {
        const p = b.plugin;
        const prev = p.ep || { x: b.position.x, y: b.position.y, a: b.angle };
        p.ep = { x: b.position.x, y: b.position.y, a: b.angle };
        if (p.fallen || !onDesk(b.position.x, b.position.y)) return;
        const dx = b.position.x - prev.x;
        const dy = b.position.y - prev.y;
        const da = b.angle - prev.a;
        const d = Math.hypot(dx, dy);
        if (d < 0.05 && Math.abs(da) < 0.002) return;
        const n = Math.max(1, Math.ceil(Math.max(d / 2.5, Math.abs(da) / 0.08)));
        for (let i = 1; i <= n; i++) {
          const k = i / n;
          stamp(b, prev.x + dx * k, prev.y + dy * k, prev.a + da * k);
        }
        while (full && acc[p.player] >= KASU_CELLS) {
          acc[p.player] -= KASU_CELLS;
          dropFrom(b);
        }
      });
      if (full) pickUp(erasers);
      erasers.forEach(updateAir); // 黒ずみが進んだら滑りも悪くなる
      updateBlackHud();
    }

    function startSlow(at, count) {
      slow = { until: performance.now() + SLOW_MS };
      engine.timing.timeScale = SLOW_SCALE;
      fx.shave({ at, count, ms: SLOW_MS });
    }

    // ぶつかったとき：はじかれた側（手番でない消しゴム）が強く当てられたら、カスが飛び散って縮む
    function onCollision(pairs, turn, erasers) {
      if (!full || !turn || turn.zesshou) return;
      const shooter = erasers[turn.player];
      const target = erasers[1 - turn.player];
      for (const pair of pairs) {
        const a = pair.bodyA.parent;
        const b = pair.bodyB.parent;
        if (!((a === shooter && b === target) || (a === target && b === shooter))) continue;
        if (turn.split || !(target.plugin.kasu > 0)) return;
        const rel = Vector.sub(shooter.velocity, target.velocity);
        const nrm = pair.collision.normal;
        const impact = Math.abs(rel.x * nrm.x + rel.y * nrm.y);
        if (impact < SPLIT_MIN) return;
        turn.split = true;
        const frac = Math.max(0.15, Math.min(0.55, (impact - 4) / 18));
        const n = Math.max(1, Math.round(target.plugin.kasu * frac));
        const bigBefore = target.plugin.scale || 1;
        addKasu(target, -n);
        const away = Vector.normalise(Vector.sub(target.position, shooter.position));
        burst(target, n, away, 3 + impact * 0.25);
        if (n >= SHAVE_SLOW && bigBefore >= 1.12) startSlow(target.position, n);
        else fx.tone(380, 0, 0.12, 'triangle', 0.1, 200);
        return;
      }
    }

    // 黒滅が決まったとき：相手はカスを大量に吐き出す（吸収した分の7割＋本体が削れた分）
    // 陣取りの黒滅は「相手を削る」技：吸収していたカスの大半と、削れた本体のカスを吐き出させ、本体も小さくする
    function onZesshou(attacker, target) {
      if (!full) return;
      const n = Math.ceil((target.plugin.kasu || 0) * ZESSHOU_SPILL);
      target.plugin.wear = Math.min(MAX_WEAR, (target.plugin.wear || 0) + ZESSHOU_WEAR);
      addKasu(target, -n);
      const away = Vector.normalise(Vector.sub(target.position, attacker.position));
      burst(target, n + ZESSHOU_CHIP, away, 7);
    }

    // ---- 絶消（#39）：穢れが満タンの相手に黒滅を決めると発動する一発逆転の大技 ----
    // 机の上の何もかも（落書き・鉛筆のよごれ・陣地・消しカス・定規の柵）と、ふたりの穢れを消し去る。
    // 残るのは机と消しゴムだけ。放った側は反動でかなり小さくなる
    const PURGE_SHRINK = 0.62;
    let purged = false;
    function wipeWorld() {
      purged = true;
      dctx.clearRect(0, 0, doodle.width, doodle.height);
      tctx.clearRect(0, 0, tint.width, tint.height);
      // 陣取りは陣地を0から取り直し（何もない机をもう一度消していく）。
      // はじき落としは消すものがもう無いので、この本のあいだは穢れもたまらない
      owner.fill(full ? -1 : 0);
      cells = [0, 0];
      shown = [0, 0];
      gain = [0, 0];
      gainX = [0, 0];
      gainY = [0, 0];
      acc = [0, 0];
      black = [0, 0];
      kasu = [];
      inkAnim = null;
      setFences(false);
      dirty = true;
    }
    // 消えたふたりの穢れは、絶消を放った側の得点になる（陣取り。穢れ満タン＝BLACK_FULL マス分）
    function purge(attacker, target) {
      const bonus = full ? Math.round((black[0] + black[1]) * BLACK_FULL) : 0;
      wipeWorld();
      cells[attacker.plugin.player] = bonus;
      lastBonus = { player: attacker.plugin.player, pct: pct(bonus) };
      bodies.forEach((b) => {
        b.plugin.kasu = 0;
        if (b === attacker) b.plugin.shrink = (b.plugin.shrink || 1) * PURGE_SHRINK;
        setScale(b, sizeOf(b.plugin));
        b.frictionAir = b.plugin.air;
      });
      updateHud();
      updateBlackHud();
    }
    let lastBonus = null;

    // ---- 絶消のあとの先生の大褒め：机いっぱいの花丸と「PERFECT!」のハンコ ----
    const PERFECT_MS = 3300;
    let perfectAnim = null;
    function perfect(done) {
      const b = lastBonus || { player: 0, pct: 0 };
      const c = view.project(DESK.x, DESK.y, 0);
      const R = 120;
      perfectAnim = {
        t0: performance.now(), c, R, path: hanamaruPath(c, R), bonus: b, done,
        from: shown.slice(), thumped: false, ticks: 0,
      };
      fx.tone(880, 0.3, 0.6, 'triangle', 0.06);
      fx.noise(0.3, 0.7, 0.14, 5000, 2);
      requestAnimationFrame(drawPerfect);
    }
    function drawPerfectStamp(x, y, k) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.12);
      const s = 1 + (1 - k) * 1.6;
      ctx.scale(s, s);
      ctx.globalAlpha = Math.min(1, k * 1.5) * 0.95;
      ctx.strokeStyle = PEN_RED;
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.roundRect(-128, -44, 256, 88, 14);
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-120, -36, 240, 72, 10);
      ctx.stroke();
      ctx.fillStyle = PEN_RED;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 44px system-ui, sans-serif';
      ctx.fillText('PERFECT!', 0, -6);
      ctx.font = 'bold 13px "Hiragino Maru Gothic ProN", "Yu Gothic", system-ui, sans-serif';
      ctx.fillText('たいへん よく できました', 0, 26);
      ctx.restore();
    }
    function drawPerfect(now) {
      const g = perfectAnim;
      if (!g) return;
      view.fitCanvas(canvas, dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, SCREEN.w, SCREEN.h);
      const t = now - g.t0;
      const fade = t > PERFECT_MS - 300 ? Math.max(0, (PERFECT_MS - t) / 300) : 1;
      // 机いっぱいの花丸（二重になぞる）
      const drawK = Math.max(0, Math.min(1, (t - 300) / 800));
      const n = Math.floor(g.path.length * drawK);
      if (n > 1) {
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.strokeStyle = PEN_RED;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        [[7, 0], [3, 5]].forEach(([w, off]) => {
          ctx.lineWidth = w;
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const q = g.path[i];
            if (i) ctx.lineTo(q.x + off, q.y - off);
            else ctx.moveTo(q.x + off, q.y - off);
          }
          ctx.stroke();
        });
        ctx.restore();
      }
      // PERFECT! のハンコ（ドン！）
      if (t > 1250) {
        const k = ease((t - 1250) / 180);
        ctx.save();
        ctx.globalAlpha = fade;
        drawPerfectStamp(g.c.x, g.c.y, k);
        ctx.restore();
        if (!g.thumped) {
          g.thumped = true;
          fx.noise(0, 0.18, 0.6, 260, 0.7);
          fx.tone(90, 0, 0.3, 'sine', 0.5, 45);
          [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => fx.tone(f, 0.08 + i * 0.09, 0.4, 'triangle', 0.16));
        }
      }
      // 消えた穢れがぜんぶ自分の得点に（陣取り）
      const b = g.bonus;
      if (full && b.pct > 0 && t > 1500) {
        const up = ease((t - 1500) / 1000);
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.font = 'bold 26px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.lineWidth = 6;
        ctx.lineJoin = 'round';
        const txt = `穢れ → ${PLAYERS[b.player].name} +${(b.pct * up).toFixed(1)}%`;
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.strokeText(txt, g.c.x, g.c.y - g.R - 8);
        ctx.fillStyle = PLAYERS[b.player].color;
        ctx.fillText(txt, g.c.x, g.c.y - g.R - 8);
        ctx.restore();
        shown = [0, 1].map((p) => (p === b.player ? b.pct * up : g.from[p]));
        updateHud();
        const tick = Math.floor(up * 10);
        if (tick > g.ticks && up < 1) {
          g.ticks = tick;
          fx.tone(700 + tick * 80, 0, 0.05, 'square', 0.04);
        }
      }
      // 先生の手：花丸をなぞって帰っていく
      let tip;
      let alpha = 1;
      if (t < 300) {
        const k = ease(t / 300);
        tip = { x: SCREEN.w + 120 + (g.path[0].x - SCREEN.w - 120) * k, y: -60 + (g.path[0].y + 60) * k };
      } else if (t < 1150) {
        tip = g.path[Math.max(0, n - 1)];
      } else {
        const k = ease((t - 1250) / 500);
        const end = g.path[g.path.length - 1];
        tip = { x: end.x + (SCREEN.w + 160 - end.x) * k, y: end.y + (-80 - end.y) * k };
        alpha = 1 - Math.max(0, k - 0.6) / 0.4;
      }
      if (t < 1900) drawTeacherHand(tip.x, tip.y, alpha);
      if (t < PERFECT_MS) requestAnimationFrame(drawPerfect);
      else {
        perfectAnim = null;
        ctx.clearRect(0, 0, SCREEN.w, SCREEN.h);
        shown = [pct(cells[0]), pct(cells[1])];
        updateHud();
        g.done();
      }
    }

    function canPurge(targetPlayer) {
      return active && black[targetPlayer] >= 1;
    }

    // ---- 白滅 ----
    function canLiberate(player) {
      return active && black[player] >= 1;
    }

    // 円の中を一気に消して陣地にする
    function eraseCircle(x, y, R, player) {
      dctx.save();
      dctx.globalCompositeOperation = 'destination-out';
      dctx.fillStyle = '#000';
      dctx.beginPath();
      dctx.arc((x - LEFT) * TEX, (y - TOP) * TEX, R * TEX, 0, Math.PI * 2);
      dctx.fill();
      dctx.restore();
      const c0 = Math.max(0, Math.floor((x - R - LEFT) / CELL));
      const c1 = Math.min(COLS - 1, Math.floor((x + R - LEFT) / CELL));
      const r0 = Math.max(0, Math.floor((y - R - TOP) / CELL));
      const r1 = Math.min(ROWS - 1, Math.floor((y + R - TOP) / CELL));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const dx = LEFT + (c + 0.5) * CELL - x;
          const dy = TOP + (r + 0.5) * CELL - y;
          if (dx * dx + dy * dy <= R * R) claim(c, r, player);
        }
      }
      dirty = true;
    }

    // player の消しゴムにためた黒を解き放つ。時間を止めて演出し、明けた瞬間にまわりを消し飛ばす。
    // 終わったら onDone を呼ぶ（main.js はここから消しゴムが止まるのを待つ）
    function liberate(player, erasers, freeze, onRelease) {
      const me = erasers[player];
      const them = erasers[1 - player];
      const at = { x: me.position.x, y: me.position.y };
      freeze(true);
      fx.liberate({
        at,
        radius: LIB_ERASE_R,
        freezeMs: LIB_FREEZE,
        onRelease: () => {
          eraseCircle(at.x, at.y, LIB_ERASE_R, player);
          inkAnim = { t0: performance.now(), x: at.x, y: at.y, R: LIB_ERASE_R }; // 穢れが広がってから晴れる
          black[player] = 0; // 黒を出しきって真っ白に戻る
          updateAir(me);
          const d = Vector.magnitude(Vector.sub(them.position, at));
          if (!them.plugin.fallen && d < LIB_PUSH_R) {
            const away = d > 1 ? Vector.normalise(Vector.sub(them.position, at)) : { x: 1, y: 0 };
            const k = 1 - d / LIB_PUSH_R;
            Body.setVelocity(them, Vector.mult(away, 6 + LIB_PUSH * k));
            // 回る向きは位置で決める（オンライン対戦で両方の画面がそろうよう乱数は使わない）
            Body.setAngularVelocity(them, (away.x * away.y < 0 ? -1 : 1) * 0.25 * k);
            if (full) {
              const n = Math.ceil((them.plugin.kasu || 0) * 0.5);
              addKasu(them, -n);
              burst(them, n + 6, away, 6);
            }
          }
          // 机の上のカスも吹き飛ぶ
          kasu.forEach((q) => {
            const dx = q.x - at.x;
            const dy = q.y - at.y;
            const dd = Math.hypot(dx, dy);
            if (dd < LIB_PUSH_R && dd > 0.1) {
              const f = (1 - dd / LIB_PUSH_R) * 9;
              q.vx += (dx / dd) * f;
              q.vy += (dy / dd) * f;
              q.vz = Math.max(q.vz, f * 0.5);
              q.z = Math.max(q.z, 1);
            }
          });
          // 消しゴム自身から黒鉛のカスが飛び散る
          for (let i = 0; i < (full ? 12 : 0); i++) {
            const a = Math.random() * Math.PI * 2;
            newKasu(at.x, at.y, Math.cos(a) * 5, Math.sin(a) * 5, true, 3 + Math.random() * 3, me);
          }
          freeze(false);
          onRelease();
        },
      });
    }

    // ---- 白滅の穢れのしみ（#32）：放った瞬間に墨のように広がり、晴れると消えた跡が出る ----
    const inkTex = (() => {
      const c = document.createElement('canvas');
      c.width = c.height = 512;
      const g = c.getContext('2d');
      const rnd = seeded(4242);
      g.translate(256, 256);
      const blob = (x, y, r, a) => {
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, `rgba(12,8,18,${a})`);
        gr.addColorStop(0.7, `rgba(20,12,32,${a * 0.9})`);
        gr.addColorStop(1, 'rgba(20,12,32,0)');
        g.fillStyle = gr;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      };
      blob(0, 0, 190, 0.95);
      // ふちのギザギザと飛び散ったしぶき
      for (let i = 0; i < 60; i++) {
        const a = rnd() * Math.PI * 2;
        const d = 150 + rnd() * 70;
        blob(Math.cos(a) * d, Math.sin(a) * d, 14 + rnd() * 38, 0.9);
      }
      for (let i = 0; i < 40; i++) {
        const a = rnd() * Math.PI * 2;
        const d = 215 + rnd() * 35;
        blob(Math.cos(a) * d, Math.sin(a) * d, 3 + rnd() * 8, 0.85);
      }
      return new THREE.CanvasTexture(c);
    })();
    const ink = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: inkTex, transparent: true, depthWrite: false, opacity: 0 }),
    );
    ink.rotation.x = -Math.PI / 2;
    ink.renderOrder = 3;
    ink.visible = false;
    view.scene.add(ink);
    let inkAnim = null; // { t0, x, y, R }
    view.addFrameHook((now) => {
      if (!inkAnim) return;
      const t = now - inkAnim.t0;
      const SPREAD = 260;
      const HOLD = 420;
      const FADE = 900;
      if (t > SPREAD + HOLD + FADE) {
        inkAnim = null;
        ink.visible = false;
        return;
      }
      const grow = Math.min(1, t / SPREAD);
      const size = inkAnim.R * 2.6 * (0.25 + 0.75 * (1 - Math.pow(1 - grow, 3)));
      ink.visible = true;
      ink.scale.set(size, size, 1);
      ink.position.set(inkAnim.x - WIDTH / 2, 0.7, inkAnim.y - HEIGHT / 2);
      ink.material.opacity = t < SPREAD + HOLD ? 0.92 : 0.92 * (1 - (t - SPREAD - HOLD) / FADE);
    });

    // 黒ずみの見た目（3D）：真っ黒になったら黒いオーラをまとう
    const auraTex = (() => {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d');
      const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, 'rgba(10,8,16,0.95)');
      grad.addColorStop(0.45, 'rgba(30,20,50,0.7)');
      grad.addColorStop(0.75, 'rgba(110,70,200,0.35)');
      grad.addColorStop(1, 'rgba(110,70,200,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      return new THREE.CanvasTexture(c);
    })();
    const auras = [0, 1].map(() => {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: auraTex, transparent: true, depthWrite: false }));
      sp.visible = false;
      sp.renderOrder = 2;
      view.scene.add(sp);
      return sp;
    });
    view.addFrameHook((now) => {
      auras.forEach((sp, i) => {
        const b = bodies[i];
        const on = active && b && !b.plugin.fallen && black[i] >= 1;
        sp.visible = !!on;
        if (!on) return;
        const t = b.plugin.type;
        const size = Math.hypot(t.w, t.h) * (b.plugin.scale || 1) * (1.9 + 0.25 * Math.sin(now / 180 + i));
        sp.scale.set(size, size, 1);
        sp.position.set(b.position.x - WIDTH / 2, 4, b.position.y - HEIGHT / 2);
        sp.material.opacity = 0.75 + 0.2 * Math.sin(now / 130 + i * 2);
      });
    });

    // ターンの終わり：先生の採点を見せてから done を呼ぶ
    function grade(done) {
      if (!full) { done(); return; }
      const gains = [0, 1].map((p) => pct(gain[p]));
      const sum = gain[0] + gain[1];
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        skipGrade = null;
        kasu.forEach((k) => { k.ready = true; k.block = null; }); // 出たカスは、次のターンから誰でも拾える
        shotsDone++;
        shown = [pct(cells[0]), pct(cells[1])];
        updateHud();
        done();
      };
      if (!sum) {
        finish();
        return;
      }
      const wx = (gainX[0] + gainX[1]) / sum;
      const wy = (gainY[0] + gainY[1]) / sum;
      const s = view.project(wx, wy, 0);
      const R = 30 + Math.min(22, (gains[0] + gains[1]) * 5);
      const c = {
        x: Math.max(R + 40, Math.min(SCREEN.w - R * 2 - 50, s.x)),
        y: Math.max(R + 70, Math.min(SCREEN.h - R - 70, s.y)),
      };
      grading = {
        t0: performance.now(), c, R, path: hanamaruPath(c, R), gains,
        stamp: stampText(gains[0] + gains[1]), from: shown.slice(), to: [pct(cells[0]), pct(cells[1])],
        ticks: 0, thumped: false,
      };
      fx.tone(880, 0.33, 0.5, 'triangle', 0.05); // キュッキュッ（ペンの音のかわり）
      fx.noise(0.35, 0.55, 0.12, 5000, 2);
      requestAnimationFrame(drawGrading);
      timers.push(setTimeout(finish, GRADE_MS));
      // 採点中のタップで飛ばす（#57）：花丸と手を消し、得点は最後の値にしてすぐ次へ
      skipGrade = () => {
        if (!grading) return;
        grading = null;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        finish();
      };
    }
    let skipGrade = null;

    // ---- 定規の柵（#35）：陣取りだけ。動かない壁で、まん中と四すみがあいていて、そこから落ちる ----
    const RULER_H = 20;      // 定規の高さ（見た目）
    const RULER_T = 6;       // 定規の厚さ（当たり判定。見た目は4）
    const RULERS = (() => {
      const L = LEFT;
      const R = LEFT + DESK.w;
      const T = TOP;
      const B = TOP + DESK.h;
      const cx = DESK.x;
      const cy = DESK.y;
      const off = 6; // 机のふちから少し内側
      return [
        { x: cx - 190, y: T + off, len: 260, rot: 0 }, { x: cx + 190, y: T + off, len: 260, rot: 0 },
        { x: cx - 190, y: B - off, len: 260, rot: 0 }, { x: cx + 190, y: B - off, len: 260, rot: 0 },
        { x: L + off, y: cy, len: 180, rot: Math.PI / 2 }, { x: R - off, y: cy, len: 180, rot: Math.PI / 2 },
      ];
    })();
    function rulerBodies() {
      return RULERS.map((r) => Bodies.rectangle(r.x, r.y, r.len, RULER_T, {
        isStatic: true, angle: r.rot, restitution: 0.5, friction: 0.1, label: 'ruler',
      }));
    }
    let fenceBodies = [];
    // 定規の見た目：透明なプラスチックに目盛りと数字
    const rulerTex = (() => {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 64;
      const g = c.getContext('2d');
      g.fillStyle = 'rgba(205,232,255,0.92)';
      g.fillRect(0, 0, 512, 64);
      g.fillStyle = '#23384d';
      for (let i = 0; i < 60; i++) g.fillRect(8 + i * 8.3, 0, 2, i % 10 === 0 ? 28 : i % 5 === 0 ? 20 : 12);
      g.font = 'bold 14px system-ui, sans-serif';
      for (let i = 0; i <= 5; i++) g.fillText(String(i * 5), 6 + i * 83, 46);
      return new THREE.CanvasTexture(c);
    })();
    const fenceGroup = new THREE.Group();
    fenceGroup.visible = false;
    RULERS.forEach((r) => {
      const side = new THREE.MeshStandardMaterial({ color: 0xbfe0ff, transparent: true, opacity: 0.85, roughness: 0.3 });
      const face = new THREE.MeshStandardMaterial({ map: rulerTex, transparent: true, opacity: 0.95, roughness: 0.3 });
      const m = new THREE.Mesh(new THREE.BoxGeometry(r.len, RULER_H, 4), [side, side, side, side, face, face]);
      m.position.set(r.x - WIDTH / 2, RULER_H / 2, r.y - HEIGHT / 2);
      m.rotation.y = -r.rot;
      m.castShadow = true;
      fenceGroup.add(m);
    });
    view.scene.add(fenceGroup);
    function setFences(on) {
      fenceBodies.forEach((b) => Composite.remove(engine.world, b));
      fenceBodies = on ? rulerBodies() : [];
      if (on) Composite.add(engine.world, fenceBodies);
      fenceGroup.visible = on;
    }

    // ---- オンライン対戦の位置合わせ（#31） ----
    // はじいた側の画面の結果を正とし、打ち終わりに陣地・消しカス・大きさ・このターンの得点を相手へ送る
    function r1(v) { return Math.round(v * 10) / 10; }
    function exportState() {
      // 陣地のマス目は「値:続く数」の並びに縮める（-1 は n、0 は a、1 は b）
      const sym = { '-1': 'n', 0: 'a', 1: 'b' };
      let runs = '';
      let prev = owner[0];
      let n = 0;
      for (let i = 0; i <= TOTAL; i++) {
        if (i < TOTAL && owner[i] === prev) { n++; continue; }
        runs += sym[prev] + n;
        if (i < TOTAL) { prev = owner[i]; n = 1; }
      }
      return {
        owner: runs,
        cells: cells.slice(),
        gain: gain.slice(), gainX: gainX.map(r1), gainY: gainY.map(r1),
        acc: acc.slice(),
        black: black.slice(),
        bodies: bodies.map((b) => ({ k: b.plugin.kasu || 0, w: b.plugin.wear || 0, s: b.plugin.shrink || 1 })),
        purged,
        kasu: kasu.filter((k) => k.z > -20).map((k) => [r1(k.x), r1(k.y), k.ready ? 1 : 0, k.block ? k.block.plugin.player : -1, r1(k.len), r1(k.rad), r1(k.rot)]),
      };
    }

    function importState(st, erasers) {
      if (!active || !st) return;
      if (st.purged && !purged) wipeWorld(); // 絶消のあとの机（こちらの画面でまだなら合わせる）
      // 陣地：こちらの画面と違うマスだけ直す（相手の陣地の色を塗り、まだ落書きが残っていれば消す）
      const val = { n: -1, a: 0, b: 1 };
      let i = 0;
      const re = /([nab])(\d+)/g;
      let m;
      while ((m = re.exec(st.owner))) {
        const v = val[m[1]];
        const end = i + Number(m[2]);
        for (; i < end && i < TOTAL; i++) {
          if (owner[i] === v) continue;
          owner[i] = v;
          const c = i % COLS;
          const r = (i - c) / COLS;
          tctx.clearRect(c * CELL * TEX, r * CELL * TEX, CELL * TEX, CELL * TEX);
          if (v >= 0) {
            if (full) {
              tctx.fillStyle = tintColor(v);
              tctx.fillRect(c * CELL * TEX, r * CELL * TEX, CELL * TEX, CELL * TEX);
            }
            dctx.clearRect(c * CELL * TEX, r * CELL * TEX, CELL * TEX, CELL * TEX);
          }
        }
      }
      dirty = true;
      cells = st.cells.slice();
      gain = st.gain.slice();
      gainX = st.gainX.slice();
      gainY = st.gainY.slice();
      acc = st.acc.slice();
      black = st.black.slice();
      erasers.forEach((b, j) => {
        const s = st.bodies[j];
        if (!s) return;
        b.plugin.wear = s.w;
        b.plugin.kasu = s.k;
        b.plugin.shrink = s.s || 1;
        setScale(b, sizeOf(b.plugin));
        updateAir(b);
        b.frictionAir = b.plugin.air;
      });
      kasu = st.kasu.map(([x, y, ready, blk, len, rad, rot]) => ({
        x, y, vx: 0, vy: 0, z: 0, vz: 0, ready: !!ready, block: blk >= 0 ? erasers[blk] : null,
        rot, spin: 0, len, rad,
      }));
      updateBlackHud();
    }

    return {
      exportState, importState,
      start, stop, beginTurn, step, simStart, simStep, simArea, onCollision, onZesshou, grade, updateHud, canLiberate, liberate, canPurge, purge, perfect,
      get purged() { return purged; },
      get black() { return black; },
      setBlack(p, v) { black[p] = v; bodies.forEach(updateAir); updateBlackHud(); }, // オンライン対戦の位置合わせと動作確認用
      get active() { return active; },
      get full() { return full; },
      // CPUの先読み用：今の柵と同じ当たり判定の定規（別の物理世界に置く）
      fenceClones() { return fenceBodies.length ? rulerBodies() : []; },
      setSeries(text) { seriesText = text; updateHud(); },
      get busy() { return !!slow; },
      // 先生の採点を飛ばす（採点中でなければ何もしない）。飛ばせたら true
      skipGrade() { if (!skipGrade) return false; skipGrade(); return true; },
      get shotsLeft() { return turnsEach * 2 - shotsDone; },
      get scores() { return [pct(cells[0]), pct(cells[1])]; },
      // 採点せずに決着したとき（落下）、上の表示を今の広さにそろえる（#72）
      syncHud() { shown = [pct(cells[0]), pct(cells[1])]; updateHud(); },
      get kasu() { return kasu; },
      addKasu, // 動作確認用
    };
  };
})();
