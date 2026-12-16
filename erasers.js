// 消しゴムの種類（#8 消しゴムのバリエーション）
// 大きさ・重さ・滑りやすさ・跳ね返りがそれぞれ違う。
// 数値を変えると動きの違いを調整できる。
//   density      … 密度（大きさ×密度＝重さ。重いほど押し負けにくい）
//   frictionAir  … 空気抵抗（小さいほどよく滑って遠くまで行く）
//   restitution  … 跳ね返り（0〜1。大きいほどぶつかったときによく弾む）
//   glideAir     … （省略可）はじいてから最初に何かに当たるまでの空気抵抗。
//                  当たった瞬間にふだんの frictionAir に戻る（ジャンボの「届けば重い」、#64）
//   stats        … 選択画面に出す目安（1〜3）

window.ERASER_TYPES = [
  {
    id: 'normal',
    name: 'ふつう',
    desc: 'クセのない定番の消しゴム。',
    w: 74, h: 38, chamfer: 7,
    density: 0.004, frictionAir: 0.045, restitution: 0.35,
    deco: 'sleeve',
    stats: { weight: 2, slide: 2, bounce: 2 },
  },
  {
    id: 'mini',
    name: 'ミニ',
    desc: '小さく軽い。よく滑るが押し負けやすい。',
    w: 52, h: 28, chamfer: 6,
    density: 0.003, frictionAir: 0.044, restitution: 0.35, // 0.03 だと全力で机の幅ほど滑り、自滅しやすすぎた（#70）
    deco: 'none',
    stats: { weight: 1, slide: 3, bounce: 2 },
  },
  {
    id: 'jumbo',
    name: 'ジャンボ',
    desc: '大きく重い。当たると強いがすぐ止まる。',
    w: 100, h: 52, chamfer: 9,
    density: 0.005, frictionAir: 0.065, restitution: 0.2,
    glideAir: 0.045, // 0.065 のままだと相手に届く前に失速し、全力でも相手がほぼ動かなかった（#64）
    deco: 'sleeve',
    stats: { weight: 3, slide: 1, bounce: 1 },
  },
  {
    id: 'bouncy',
    name: 'ボヨン',
    desc: 'ゴムがやわらかく、当たるとよく弾む。',
    w: 64, h: 42, chamfer: 18,
    density: 0.0035, frictionAir: 0.045, restitution: 0.9,
    deco: 'dots',
    stats: { weight: 2, slide: 2, bounce: 3 },
  },
  {
    id: 'long',
    name: 'ほそなが',
    desc: '細長くて回りやすい。当たり方で大化け。',
    w: 118, h: 26, chamfer: 6,
    density: 0.004, frictionAir: 0.048, restitution: 0.35, // 細長く回るぶん、ふつうより少しだけ止まりやすく（#70）
    deco: 'stripes',
    stats: { weight: 2, slide: 2, bounce: 2 },
  },
];

// 消しゴムの模様を描く（ctx は消しゴムの中心・向きに合わせてある前提）
window.drawEraserDeco = function drawEraserDeco(ctx, type, alpha) {
  const { w, h } = type;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (type.deco === 'sleeve') {
    // 紙のケース（スリーブ）を右半分に巻いた見た目
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(w * 0.12, -h / 2 + 1.5, w * 0.34, h - 3);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(w * 0.12, -h / 2 + 1.5, 2, h - 3);
  } else if (type.deco === 'dots') {
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    for (let x = -w / 2 + 12; x < w / 2 - 6; x += 14) {
      for (let y = -h / 2 + 10; y < h / 2 - 4; y += 12) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (type.deco === 'stripes') {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    for (let x = -w / 2 + 10; x < w / 2 - 8; x += 18) {
      ctx.fillRect(x, -h / 2 + 2, 6, h - 4);
    }
  }
  ctx.restore();
};
