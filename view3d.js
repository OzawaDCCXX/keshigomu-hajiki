// 3D風の見た目（#14）
// 物理演算は main.js の Matter.js（2D、真上から見た座標）のまま。
// ここでは Three.js（ブラウザで3Dを描くライブラリ）で、その座標を斜め上から見た机の上に描く。
//   Matter の座標 (x, y)  →  Three.js の座標 (x - 幅/2, 高さ, y - 高さ/2)
//   机の天板の上面が高さ 0。1 = Matter の 1px。

(() => {
  'use strict';

  const DESK_THICK = 24;   // 天板の厚さ
  const FLOOR_Y = -260;    // 床の高さ（机の上面からの距離）
  const FALL_G = 2400;     // 落ちるときの重力（1秒あたり）
  const SKIN = 0xf6c9a2;   // 手の肌の色

  // ---- 絵（テクスチャ）をキャンバスで作る ----
  function canvasTexture(w, h, draw) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    return tex;
  }

  // 毎回同じ模様になるように、決まった順で数を出す乱数
  function seeded(seed) {
    let s = seed;
    return () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
  }

  function woodTexture() {
    const rnd = seeded(7);
    return canvasTexture(1024, 512, (g, w, h) => {
      g.fillStyle = '#a8703f';
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 220; i++) {
        const y = rnd() * h;
        const dark = rnd() < 0.6;
        g.strokeStyle = dark
          ? `rgba(90,50,22,${0.06 + rnd() * 0.14})`
          : `rgba(222,170,115,${0.06 + rnd() * 0.12})`;
        g.lineWidth = 1 + rnd() * 3;
        const phase = rnd() * 10;
        g.beginPath();
        g.moveTo(0, y);
        for (let x = 0; x <= w; x += 32) g.lineTo(x, y + Math.sin(x / 140 + phase) * 5);
        g.stroke();
      }
      // 板のつなぎ目
      g.strokeStyle = 'rgba(70,40,18,0.35)';
      g.lineWidth = 2;
      [h / 3, (h * 2) / 3].forEach((y) => {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(w, y);
        g.stroke();
      });
    });
  }

  function floorTexture() {
    const tex = canvasTexture(256, 256, (g, w, h) => {
      g.fillStyle = '#b89f7a';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#a88f6a';
      g.fillRect(0, 0, w / 2, h / 2);
      g.fillRect(w / 2, h / 2, w / 2, h / 2);
      g.strokeStyle = 'rgba(120,100,70,0.35)';
      g.lineWidth = 2;
      g.strokeRect(0, 0, w, h);
    });
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(24, 24);
    return tex;
  }

  function roundedRectShape(w, h, r) {
    const s = new THREE.Shape();
    const x = -w / 2;
    const y = -h / 2;
    r = Math.min(r, w / 2, h / 2);
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }

  // 消しゴムの厚さ（種類の大きさから決める）
  function eraserDepth(type) {
    return Math.round(Math.max(14, Math.min(24, type.h * 0.5)));
  }

  window.createKeshigomuView = function createKeshigomuView(canvas, cfg) {
    const { WIDTH, HEIGHT, DESK, PLAYERS } = cfg;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(WIDTH, HEIGHT, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xeadfcb);
    scene.fog = new THREE.Fog(0xeadfcb, 1600, 3200);

    // ---- 画面の向き（#54） ----
    // 横長の画面（ふつう）：机の長い辺が横。手前（画面の下）が Matter の +y
    // 縦長の画面（スマホ縦持ち）：カメラを90度回し、机の長い辺を縦にする。
    //   手前（画面の下）は near のプレイヤーの側（プレイヤー1は左 = -x、プレイヤー2は右 = +x）
    // screen は画面（重ねるキャンバス）の座標の大きさ。project() はこの大きさで返す
    const PORTRAIT_SCREEN = { w: 560, h: 800 };
    const screen = { w: WIDTH, h: HEIGHT, portrait: false, near: 0 };
    // 手前（カメラ側）へ向かう向き。3Dの座標（x, z が Matter の x, y にあたる）
    const nearDir = new THREE.Vector3(0, 0, 1);

    // 机を手前の斜め上から見下ろすカメラ
    const camera = new THREE.PerspectiveCamera(32, WIDTH / HEIGHT, 10, 5000);
    const CAMERA_POS = new THREE.Vector3();
    const CAMERA_TARGET = new THREE.Vector3();
    function placeCamera() {
      // 机が広くなっても全体が入るよう、手前から見た机の横幅に合わせて引く（幅660のときの位置が基準）
      // 縦向きは机の奥行きが長いので、真上寄りから見て奥の消しゴムも小さくなりすぎないようにする
      const k = screen.portrait ? 1.45 : DESK.w / 660;
      const back = screen.portrait ? 300 : 610;
      const up = screen.portrait ? 1030 : 700;
      CAMERA_POS.copy(nearDir).multiplyScalar(back * k);
      CAMERA_POS.y = up * k;
      CAMERA_TARGET.copy(nearDir).multiplyScalar((screen.portrait ? 25 : 40) * k);
      CAMERA_TARGET.y = -40 * k;
    }
    function resetCamera() {
      camera.position.copy(CAMERA_POS);
      camera.lookAt(CAMERA_TARGET);
    }
    placeCamera();
    resetCamera();

    // portrait：縦長の画面にするか / near：縦長のとき手前に来るプレイヤー（0 か 1）
    function setLayout(portrait, near = 0) {
      portrait = !!portrait;
      near = portrait ? near : 0;
      if (screen.portrait === portrait && screen.near === near) return false;
      screen.portrait = portrait;
      screen.near = near;
      screen.w = portrait ? PORTRAIT_SCREEN.w : WIDTH;
      screen.h = portrait ? PORTRAIT_SCREEN.h : HEIGHT;
      if (portrait) nearDir.set(near === 1 ? 1 : -1, 0, 0);
      else nearDir.set(0, 0, 1);
      renderer.setSize(screen.w, screen.h, false);
      camera.aspect = screen.w / screen.h;
      camera.updateProjectionMatrix();
      placeCamera();
      resetCamera();
      return true;
    }

    // 重ねるキャンバスの画素数を画面の大きさに合わせる（変わったときだけ。変えたら true）
    function fitCanvas(c, dpr) {
      const w = Math.round(screen.w * dpr);
      const h = Math.round(screen.h * dpr);
      if (c.width === w && c.height === h) return false;
      c.width = w;
      c.height = h;
      return true;
    }

    // ---- 光 ----
    const hemi = new THREE.HemisphereLight(0xfff8ec, 0x8a7458, 0.75);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 0.7);
    sun.position.set(-260, 800, 320);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -700, right: 700, top: 700, bottom: -700, near: 100, far: 2000 });
    sun.shadow.bias = -0.0008;
    sun.shadow.radius = 4;
    scene.add(sun);

    // ---- 床 ----
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTexture(), roughness: 0.95 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = FLOOR_Y;
    floor.receiveShadow = true;
    scene.add(floor);

    // ---- 机（天板と脚） ----
    const wood = woodTexture();
    const topMat = new THREE.MeshStandardMaterial({ map: wood, roughness: 0.7 });
    const edgeMat = new THREE.MeshStandardMaterial({ color: 0x7b4f2a, roughness: 0.8 });
    const deskTop = new THREE.Mesh(
      new THREE.BoxGeometry(DESK.w, DESK_THICK, DESK.h),
      [edgeMat, edgeMat, topMat, edgeMat, edgeMat, edgeMat], // 上面だけ木目
    );
    deskTop.position.y = -DESK_THICK / 2;
    deskTop.castShadow = true;
    deskTop.receiveShadow = true;
    scene.add(deskTop);

    const legMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.5, roughness: 0.45 });
    const legH = -FLOOR_Y - DESK_THICK;
    const legGeo = new THREE.CylinderGeometry(9, 9, legH, 16);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(sx * (DESK.w / 2 - 40), -DESK_THICK - legH / 2, sz * (DESK.h / 2 - 40));
      leg.castShadow = true;
      scene.add(leg);
    });
    // 天板の下の物入れ（学校の机らしさ）
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(DESK.w - 120, 70, DESK.h - 80),
      new THREE.MeshStandardMaterial({ color: 0x8c9196, metalness: 0.3, roughness: 0.6 }),
    );
    box.position.y = -DESK_THICK - 35;
    box.castShadow = true;
    scene.add(box);

    // ---- 消しゴム ----
    let eraserViews = [];

    function topTexture(type, color, label) {
      const S = 4; // 解像度の倍率
      const tex = canvasTexture(type.w * S, type.h * S, (g) => {
        g.scale(S, S);
        g.translate(type.w / 2, type.h / 2);
        g.fillStyle = color;
        g.fillRect(-type.w / 2, -type.h / 2, type.w, type.h);
        window.drawEraserDeco(g, type, 1);
        g.fillStyle = '#fff';
        g.font = 'bold 20px system-ui, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(label, 0, 1);
      });
      // 形の座標 (x, y) をそのまま貼り付け位置にする
      tex.flipY = false;
      tex.repeat.set(1 / type.w, 1 / type.h);
      tex.offset.set(0.5, 0.5);
      return tex;
    }

    function makeEraserView(body, index) {
      const type = body.plugin.type;
      const color = PLAYERS[index].color;
      const depth = eraserDepth(type);
      const b = 2.5; // ふちの丸み
      const geo = new THREE.ExtrudeGeometry(
        roundedRectShape(type.w - 2 * b, type.h - 2 * b, Math.max(type.chamfer - b, 1)),
        { depth: depth - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 2, curveSegments: 6 },
      );
      // 形は x-y 平面にあるので、寝かせて上面が上を向くようにする（中心が原点）
      geo.rotateX(Math.PI / 2);
      geo.translate(0, depth / 2 - b, 0);

      const sideColor = new THREE.Color(color).multiplyScalar(0.82);
      const mesh = new THREE.Mesh(geo, [
        new THREE.MeshStandardMaterial({ map: topTexture(type, color, String(index + 1)), roughness: 0.85 }),
        new THREE.MeshStandardMaterial({ color: sideColor, roughness: 0.9 }),
      ]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      const group = new THREE.Group();
      group.add(mesh);

      // 紙のケース（スリーブ）は側面まで巻いてある箱で描く
      if (type.deco === 'sleeve') {
        const sw = type.w * 0.34;
        const sleeve = new THREE.Mesh(
          new THREE.BoxGeometry(sw, depth + 1.5, type.h + 1.5),
          new THREE.MeshStandardMaterial({ color: 0xf6f3ec, roughness: 0.8 }),
        );
        sleeve.position.x = type.w * 0.12 + sw / 2;
        sleeve.castShadow = true;
        group.add(sleeve);
      }

      scene.add(group);
      // 陣取りモードの黒ずみ（#27）のために、元の色を覚えておく
      const mats = mesh.material;
      // 作り直すときに解放するもの（#106）。ここで作ったものだけを持つ
      const owned = [geo, ...mats, mats[0].map];
      group.children.forEach((c) => { if (c !== mesh) owned.push(c.geometry, c.material); });
      return { body, group, depth, fall: null, mats, owned, baseTop: mats[0].color.clone(), baseSide: mats[1].color.clone(), black: -1 };
    }

    // 試合を作り直すたびに古い消しゴムの形・材質・絵を GPU から解放する（#106）
    function disposeEraserView(v) {
      scene.remove(v.group);
      v.owned.forEach((o) => o && o.dispose());
    }

    function setErasers(bodies) {
      eraserViews.forEach(disposeEraserView);
      eraserViews = bodies.map(makeEraserView);
    }

    const BLACK_TINT = new THREE.Color(0x1c1b22);
    const tmpQ = new THREE.Quaternion();
    const yawQ = new THREE.Quaternion();
    const UP = new THREE.Vector3(0, 1, 0);

    // Matter の位置・向きを3Dの消しゴムに写す。机から落ちたら床まで落とす
    function syncErasers(now) {
      eraserViews.forEach((v) => {
        const b = v.body;
        if (b.plugin.fallen && !v.fall) {
          // 落ちはじめの位置と勢いを覚えておき、ここからは見た目だけで落とす
          const out = { x: b.position.x - DESK.x, y: b.position.y - DESK.y };
          let dir = { x: b.velocity.x, y: b.velocity.y };
          if (Math.hypot(dir.x, dir.y) < 0.5) dir = out;
          const len = Math.hypot(dir.x, dir.y) || 1;
          v.fall = {
            t0: now,
            x: b.position.x,
            y: b.position.y,
            vx: b.velocity.x * 60 * 0.6, // 1フレームあたり → 1秒あたり（少し控えめ）
            vy: b.velocity.y * 60 * 0.6,
            angle: b.angle,
            axis: new THREE.Vector3(dir.y / len, 0, -dir.x / len), // 進む向きに対して横の軸で前に転がる
          };
        }
        // 陣取りモードで消しカスを吸収すると大きくなる（main.js の plugin.scale）。見た目は少しずつ追いつかせる
        // 鉛筆の黒鉛で黒ずむ（陣取りモードの plugin.black：0 真っ白 〜 1 真っ黒）
        const bk = b.plugin.black || 0;
        if (Math.abs(bk - v.black) > 0.004) {
          v.black = bk;
          v.mats[0].color.copy(v.baseTop).lerp(BLACK_TINT, bk * 0.88);
          v.mats[1].color.copy(v.baseSide).lerp(BLACK_TINT, bk * 0.88);
        }
        const target = b.plugin.scale || 1;
        v.scale = v.scale ? v.scale + (target - v.scale) * 0.25 : target;
        v.group.scale.setScalar(v.scale);
        if (!v.fall) {
          v.group.position.set(b.position.x - WIDTH / 2, (v.depth * v.scale) / 2, b.position.y - HEIGHT / 2);
          v.group.quaternion.setFromAxisAngle(UP, -b.angle);
          return;
        }
        const f = v.fall;
        const drop = -FLOOR_Y; // 床までの高さ
        const tLand = Math.sqrt((2 * drop) / FALL_G);
        const t = Math.min((now - f.t0) / 1000, tLand);
        const k = t / tLand; // 0（落ちはじめ）〜1（床に着いた）
        v.group.position.set(
          f.x + f.vx * t - WIDTH / 2,
          (v.depth * v.scale) / 2 - 0.5 * FALL_G * t * t,
          f.y + f.vy * t - HEIGHT / 2,
        );
        // 机のふちから前のめりに半回転して、裏返しで床に着く
        yawQ.setFromAxisAngle(UP, -f.angle);
        tmpQ.setFromAxisAngle(f.axis, -Math.PI * k);
        v.group.quaternion.copy(tmpQ).multiply(yawQ);
      });
    }

    // ---- 小学生の手（球とカプセルの組み合わせ） ----
    // 手の向き：+x が はじく向き、y が上、z が横。原点は机の上
    const skinMat = new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.65 });
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0xe05a47, roughness: 0.85 });
    const handMats = [skinMat, sleeveMat];

    function capsule(radius, len) {
      // x 方向に 0〜len の長さで伸びるカプセル（関節で重なるよう両端を少しはみ出させる）
      const geo = new THREE.CapsuleGeometry(radius, len, 6, 12);
      geo.rotateZ(-Math.PI / 2);
      geo.translate(len / 2, 0, 0);
      const m = new THREE.Mesh(geo, skinMat);
      m.castShadow = true;
      return m;
    }

    const hand = new THREE.Group();
    const KNUCKLE = { x: -4, y: 30, z: -12 };
    const SEG = 15;

    // 手のひら（こぶし）
    const palm = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), skinMat);
    palm.scale.set(30, 14, 27);
    palm.position.set(-28, 30, 0);
    palm.castShadow = true;
    hand.add(palm);

    // にぎった中指・薬指・小指
    [[-1, 7.2], [10, 6.8], [20, 6]].forEach(([z, r]) => {
      const f = capsule(r, 12);
      f.rotation.z = -1.9;
      f.position.set(-2, 30, z);
      hand.add(f);
    });

    // 人さし指（はじく指）：つけ根と先の2つの関節
    const index1 = new THREE.Group();
    index1.position.set(KNUCKLE.x, KNUCKLE.y, KNUCKLE.z);
    index1.add(capsule(6.5, SEG));
    const index2 = new THREE.Group();
    index2.position.x = SEG;
    index2.add(capsule(6.2, SEG));
    index1.add(index2);
    hand.add(index1);

    // 親指：曲げた人さし指の先を押さえる
    const thumb = new THREE.Group();
    thumb.position.set(-26, 22, -24);
    const thumbMesh = capsule(7, 22);
    thumb.add(thumbMesh);
    thumb.rotation.set(0, -0.45, -0.3);
    hand.add(thumb);

    // 手首と、プレイヤーの色の長そで
    const wrist = new THREE.Mesh(new THREE.CylinderGeometry(15, 16, 26, 16), skinMat);
    wrist.rotation.z = Math.PI / 2;
    wrist.position.set(-62, 32, 0);
    hand.add(wrist);
    const arm = new THREE.Group();
    arm.position.set(-70, 32, 0);
    arm.rotation.z = 0.6; // 後ろ上へ伸びる
    const sleeveGeo = new THREE.CylinderGeometry(21, 24, 110, 20);
    sleeveGeo.translate(0, 55, 0);
    const sleeve = new THREE.Mesh(sleeveGeo, sleeveMat);
    sleeve.castShadow = true;
    arm.add(sleeve);
    const cuff = new THREE.Mesh(new THREE.TorusGeometry(21, 4, 8, 20), sleeveMat);
    cuff.rotation.x = Math.PI / 2;
    arm.add(cuff);
    hand.add(arm);

    hand.visible = false;
    scene.add(hand);

    // 曲げ具合 curl（1 = 親指で押さえて曲げている / 0 = はじいて伸びた）
    const POSE = {
      curled: [-1.1, -1.4],
      open: [-0.5, -0.25],
    };
    // 指を伸ばしたときの指先の前後位置（ここが消しゴムの後ろのふちに来るよう手を置く）
    const TIP_REACH = KNUCKLE.x + SEG * Math.cos(POSE.open[0])
      + SEG * Math.cos(POSE.open[0] + POSE.open[1]) + 6;

    // 消しゴムの中心から、向き dir の逆側のふちまでの距離
    function backExtent(type, angle, dir) {
      const c = Math.cos(-angle);
      const s = Math.sin(-angle);
      const lx = Math.abs(dir.x * c - dir.y * s);
      const ly = Math.abs(dir.x * s + dir.y * c);
      return Math.min(lx > 1e-6 ? type.w / 2 / lx : Infinity, ly > 1e-6 ? type.h / 2 / ly : Infinity);
    }

    // pose: { x, y（消しゴムの中心）, angle, type, dir, curl, lift, alpha, player } / null で隠す
    function setHand(pose) {
      if (!pose) {
        hand.visible = false;
        return;
      }
      hand.visible = true;
      const gap = backExtent(pose.type, pose.angle, pose.dir) + TIP_REACH + 1;
      const hx = pose.x - pose.dir.x * gap;
      const hy = pose.y - pose.dir.y * gap;
      hand.position.set(hx - WIDTH / 2, pose.lift * 120, hy - HEIGHT / 2);
      hand.rotation.set(0, -Math.atan2(pose.dir.y, pose.dir.x), 0);

      const c = Math.max(0, Math.min(1, pose.curl));
      index1.rotation.z = POSE.open[0] + (POSE.curled[0] - POSE.open[0]) * c;
      index2.rotation.z = POSE.open[1] + (POSE.curled[1] - POSE.open[1]) * c;
      // 親指は指が伸びると少し下がる
      thumb.rotation.z = -0.3 - (1 - c) * 0.25;

      sleeveMat.color.set(PLAYERS[pose.player].color);
      const alpha = Math.max(0, Math.min(1, pose.alpha));
      handMats.forEach((m) => {
        m.transparent = alpha < 1;
        m.opacity = alpha;
      });
    }

    // ---- 画面とのやりとり ----
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    const ndc = new THREE.Vector2();

    // 画面上の位置（clientX, clientY）→ 机の上（高さ h）の Matter 座標。外れたら null
    function pick(clientX, clientY, h = 0) {
      const rect = canvas.getBoundingClientRect();
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      plane.constant = -h;
      if (!raycaster.ray.intersectPlane(plane, hit)) return null;
      return { x: hit.x + WIDTH / 2, y: hit.z + HEIGHT / 2 };
    }

    const proj = new THREE.Vector3();
    // Matter 座標 (x, y) と高さ h → 画面（screen.w × screen.h）上の位置
    function project(x, y, h = 0) {
      proj.set(x - WIDTH / 2, h, y - HEIGHT / 2).project(camera);
      return { x: ((proj.x + 1) / 2) * screen.w, y: ((1 - proj.y) / 2) * screen.h };
    }

    // ---- 演出を足すための差し込み口 ----
    // addFrameHook(fn)：毎フレーム、描く直前に fn(now, view) を呼ぶ。カメラは毎フレームいつもの位置に
    //   戻してから呼ぶので、fn の中で camera を動かせば揺らしたり寄せたりできる。戻り値を呼ぶと外れる。
    // eraserObject(i)：i 番目の消しゴムの THREE.Group。中心が原点で、x・z が Matter の消しゴム内の
    //   x・y（回転前）にあたり、y が上（上面は y = 厚さ/2）。ここに子を足すと一緒に動く・落ちる。
    const frameHooks = [];
    function addFrameHook(fn) {
      frameHooks.push(fn);
      return () => {
        const i = frameHooks.indexOf(fn);
        if (i >= 0) frameHooks.splice(i, 1);
      };
    }

    // ---- 絶消（#39）の「何もない世界」：k = 0〜1 で、床も背景も闇に沈み、机と消しゴムだけが上からの光に浮かぶ ----
    const BG = new THREE.Color(0xeadfcb);
    const VOID = new THREE.Color(0x000000);
    const spot = new THREE.SpotLight(0xfff6e8, 0, 2400, Math.PI / 5, 0.55, 1);
    spot.position.set(0, 1200, 120);
    spot.target.position.set(0, 0, 0);
    scene.add(spot, spot.target);
    function setVoid(k) {
      k = Math.max(0, Math.min(1, k));
      scene.background.copy(BG).lerp(VOID, k);
      scene.fog.color.copy(scene.background);
      floorMat.color.setScalar(1 - k);
      hemi.intensity = 0.75 * (1 - 0.8 * k);
      sun.intensity = 0.7 * (1 - 0.6 * k);
      spot.intensity = 1.6 * k;
    }

    const api = {
      setVoid,
      setErasers, setHand, render, pick, project, eraserDepth, addFrameHook,
      eraserObject: (i) => (eraserViews[i] ? eraserViews[i].group : null),
      scene, camera, renderer,
      cameraHome: CAMERA_POS, cameraTarget: CAMERA_TARGET, // いつものカメラ位置と見ている点（変更しないこと）
      // 画面の向き（#54）。screen は { w, h, portrait, near }、nearDir は手前へ向かう向き（変更しないこと）
      screen, nearDir, setLayout, fitCanvas,
    };

    // 3Dの絵の画素数を、画面に出ている机の大きさに合わせる（#103）。
    // 大きい画面で机が 900px より大きく出ても、引きのばしてぼやけないようにする（重くなりすぎないよう 2.5 倍まで）
    const BASE_RATIO = Math.min(window.devicePixelRatio || 1, 2);
    function fitPixelRatio() {
      const shown = canvas.clientWidth * (window.devicePixelRatio || 1) / screen.w;
      const ratio = Math.round(Math.min(Math.max(BASE_RATIO, shown), 2.5) * 20) / 20; // 少しの伸び縮みでは作り直さない
      if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
    }

    function render(now) {
      fitPixelRatio();
      syncErasers(now);
      resetCamera();
      frameHooks.forEach((fn) => fn(now, api));
      renderer.render(scene, camera);
    }

    return api;
  };
})();
