// オンライン対戦（#23）
// 離れた場所にいる2人が、それぞれの端末から対戦する。
//   ・通信の仲介は Supabase Realtime（ブロードキャスト＝部屋にいる人へメッセージを配る仕組み、
//     プレゼンス＝今だれが部屋にいるかを知らせる仕組み）。データベースの表は使わない
//   ・部屋をつくった人（ホスト）がプレイヤー1（赤）、合言葉で入った人（ゲスト）がプレイヤー2（青）
//   ・送るのは操作（引っぱる位置・向き・パワー・回転）だけで、両方の画面で同じ物理計算をする
//   ・打ち終わりごとに、はじいた側が最終位置を送り、受け取った側はその位置に合わせる（main.js）
//   ・弱点の位置と先手はホストが決めて送る
// 動作確認用に、URLに ?net=local を付けると同じブラウザのタブ同士で通信する（BroadcastChannel）。

(() => {
  'use strict';

  // ---- Supabase の接続先 ----
  // anon key（公開用の鍵。ブラウザに置いてよい）。秘密の鍵（service_role など）はここに置かない。
  // プロジェクトは task-board と相乗りで、Realtime のブロードキャストだけを使う（表は作らない）
  const SUPABASE_URL = 'https://jnlonodpetfsbuqwirbt.supabase.co';
  const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpubG9ub2RwZXRmc2J1cXdpcmJ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5NzU5MjMsImV4cCI6MjExMTU1MTkyM30.fTo0aMMXVaOP7vz0yJB-UqWN8lL1nCdfjklR_q8YLBQ';
  const SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/dist/umd/supabase.js';

  const ROOM_PREFIX = 'keshigomu-room-';
  const FIND_HOST_MS = 6000;    // 合言葉の部屋にホストが見つからなければあきらめるまで
  const RECONNECT_MS = 20000;   // 相手が見えなくなってから、切断とみなすまで
  const AIM_INTERVAL = 80;      // 引っぱる位置を送る間隔（ミリ秒）

  const useLocal = new URLSearchParams(location.search).get('net') === 'local';

  // ---- 画面の要素 ----
  const panelEl = document.getElementById('online-panel');
  const createBtn = document.getElementById('online-create');
  const joinBtn = document.getElementById('online-join');
  const codeInput = document.getElementById('online-code');
  const codeShowEl = document.getElementById('online-code-show');
  const codeBoxEl = document.getElementById('online-room');
  const statusEl = document.getElementById('online-status');
  const cancelBtn = document.getElementById('online-cancel');
  const formEl = document.getElementById('online-form');
  const noteEl = document.getElementById('online-note');
  const MODE_NAMES = { classic: 'はじき落とし', jintori: '陣取り' };
  const MODE_NOTICE_MS = 3500; // 入った側に、部屋のあそびかたを知らせる時間（#94）
  const modeEl = document.getElementById('net-mode');
  let modeNoticeTimer = 0;
  function showModeNotice(name) {
    clearTimeout(modeNoticeTimer);
    modeEl.textContent = '';
    modeEl.hidden = !name;
    if (!name) return;
    // あそびかたの名前は途中で折り返さない（せまい画面で「はじき／落とし」と割れないように）
    const b = document.createElement('b');
    b.textContent = name;
    modeEl.append('相手の部屋のあそびかた：', b);
    modeNoticeTimer = setTimeout(() => showModeNotice(''), MODE_NOTICE_MS);
  }
  const bannerEl = document.getElementById('net-status');

  const clientId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  // ---- 状態 ----
  let conn = null;        // いまの通信 { code, role, transport }
  let peer = null;        // 対戦相手の clientId
  let local = -1;         // 自分が受け持つプレイヤー（0 = ホスト, 1 = ゲスト）
  let inMatch = false;    // 対戦画面にいるか
  let round = 0;          // 何試合目か（もう一度で増える）
  let seq = 0;            // 送ったゲームメッセージの通し番号
  let lastSeen = 0;       // 受け取ったゲームメッセージの最後の通し番号
  let resend = {};        // 相手が再接続したときに送り直すメッセージ（kind → message）
  let findTimer = 0;
  let lostTimer = 0;
  let peerVisible = false;
  let lastAimSent = 0;
  let aimTimer = 0;

  function setStatus(text, kind) {
    statusEl.textContent = text || '';
    statusEl.dataset.kind = kind || '';
  }
  function showBanner(text) {
    bannerEl.textContent = text || '';
    bannerEl.hidden = !text;
  }

  // ---- 通信路 ----
  // どちらも { send(msg), leave() } を返し、handlers.onMessage / onPresence / onStatus を呼ぶ

  let sdkPromise = null;
  function loadSdk() {
    if (window.supabase) return Promise.resolve(window.supabase);
    if (!sdkPromise) {
      sdkPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = SDK_URL;
        s.onload = () => (window.supabase ? resolve(window.supabase) : reject(new Error('sdk')));
        s.onerror = () => { sdkPromise = null; reject(new Error('sdk')); };
        document.head.appendChild(s);
      });
    }
    return sdkPromise;
  }

  let sbClient = null;
  async function supabaseTransport(code, role, h) {
    const sb = await loadSdk();
    if (!sbClient) {
      sbClient = sb.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
        realtime: { params: { eventsPerSecond: 30 } },
      });
    }
    const ch = sbClient.channel(ROOM_PREFIX + code, {
      config: { broadcast: { self: false }, presence: { key: clientId } },
    });
    const joinedAt = Date.now();
    ch.on('broadcast', { event: 'm' }, ({ payload }) => h.onMessage(payload));
    ch.on('presence', { event: 'sync' }, () => {
      const state = ch.presenceState();
      const members = Object.keys(state).map((id) => ({ id, ...(state[id][0] || {}) }));
      h.onPresence(members);
    });
    let closed = false;
    ch.subscribe((status) => {
      if (closed) return;
      if (status === 'SUBSCRIBED') {
        ch.track({ role, at: joinedAt });
        h.onStatus('ok');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        h.onStatus('error');
      }
    });
    return {
      send(msg) { ch.send({ type: 'broadcast', event: 'm', payload: msg }); },
      leave() { closed = true; sbClient.removeChannel(ch); },
    };
  }

  // 同じブラウザのタブ同士で通信する（動作確認用）。プレゼンスは1秒ごとの「いるよ」で代用する
  function localTransport(code, role, h) {
    const bc = new BroadcastChannel(ROOM_PREFIX + code);
    const joinedAt = Date.now();
    const seen = new Map(); // id → { role, at, last }
    seen.set(clientId, { role, at: joinedAt, last: Infinity });
    const emit = () => {
      const now = Date.now();
      const members = [];
      seen.forEach((v, id) => { if (now - v.last < 2500 || id === clientId) members.push({ id, role: v.role, at: v.at }); });
      h.onPresence(members);
    };
    bc.onmessage = (e) => {
      const m = e.data;
      if (m.kind === 'here') {
        const known = seen.has(m.id) && Date.now() - seen.get(m.id).last < 2500;
        seen.set(m.id, { role: m.role, at: m.at, last: Date.now() });
        if (!known) { emit(); if (m.ask) bc.postMessage({ kind: 'here', id: clientId, role, at: joinedAt }); }
      } else if (m.kind === 'gone') {
        seen.delete(m.id);
        emit();
      } else if (m.kind === 'msg') {
        h.onMessage(m.payload);
      }
    };
    const beat = setInterval(() => { bc.postMessage({ kind: 'here', id: clientId, role, at: joinedAt }); emit(); }, 1000);
    setTimeout(() => {
      bc.postMessage({ kind: 'here', id: clientId, role, at: joinedAt, ask: true });
      h.onStatus('ok');
      emit();
    }, 50);
    return {
      send(msg) { bc.postMessage({ kind: 'msg', payload: msg }); },
      leave() { clearInterval(beat); bc.postMessage({ kind: 'gone', id: clientId }); bc.close(); },
    };
  }

  // ---- 部屋に入る・出る ----
  async function connect(code, role) {
    leave(false);
    const me = { code, role, transport: null, ready: false };
    conn = me;
    const handlers = {
      onMessage: (msg) => { if (conn === me) onMessage(msg); },
      onPresence: (members) => { if (conn === me) onPresence(members); },
      onStatus: (s) => {
        if (conn !== me) return;
        if (s === 'ok') {
          me.ready = true;
          if (inMatch) showBanner(peerVisible ? '' : '相手の接続を待っています…');
          else if (role === 'host') setStatus('相手が合言葉を入れるのを待っています…');
        } else if (inMatch) {
          showBanner('通信が切れました。つなぎ直しています…');
        } else {
          setStatus('サーバーにつながりませんでした。もう一度ためしてください。', 'error');
          resetPanel();
          leave(false);
        }
      },
    };
    try {
      me.transport = useLocal ? localTransport(code, role, handlers) : await supabaseTransport(code, role, handlers);
    } catch (e) {
      if (conn === me) {
        conn = null;
        setStatus('通信の準備ができませんでした。ネットにつながっているか確かめてください。', 'error');
        resetPanel();
      }
      return null;
    }
    if (conn !== me) { me.transport.leave(); return null; }
    return me;
  }

  function send(msg) {
    if (conn && conn.transport) conn.transport.send({ ...msg, from: clientId });
  }

  function leave(sayBye) {
    clearTimeout(findTimer);
    clearTimeout(lostTimer);
    clearTimeout(aimTimer);
    if (conn && conn.transport) {
      if (sayBye && peer) send({ t: 'bye', to: peer });
      conn.transport.leave();
    }
    conn = null;
    peer = null;
    peerVisible = false;
    local = -1;
    inMatch = false;
    resend = {};
    showBanner('');
    showModeNotice('');
  }

  // ---- 部屋をつくる（ホスト） ----
  async function createRoom() {
    const code = String(1000 + Math.floor(Math.random() * 9000));
    formEl.hidden = true;
    noteEl.hidden = true; // つくる側は自分のあそびかたなので、入る側向けの注意はいらない
    codeBoxEl.hidden = false;
    codeShowEl.textContent = code;
    setStatus('部屋を用意しています…');
    const c = await connect(code, 'host');
    if (!c) return;
  }

  // ---- 合言葉で入る（ゲスト） ----
  async function joinRoom() {
    const code = codeInput.value.replace(/[^0-9]/g, '');
    if (code.length !== 4) {
      setStatus('合言葉は4けたの数字です。', 'error');
      codeInput.focus();
      return;
    }
    formEl.hidden = true;
    codeBoxEl.hidden = false;
    codeShowEl.textContent = code;
    setStatus('部屋をさがしています…');
    const c = await connect(code, 'guest');
    if (!c) return;
    findTimer = setTimeout(() => {
      if (conn !== c || peer) return;
      leave(false);
      resetPanel();
      setStatus(`合言葉「${code}」の部屋が見つかりませんでした。数字を確かめてください。`, 'error');
    }, FIND_HOST_MS);
  }

  function resetPanel() {
    formEl.hidden = false;
    noteEl.hidden = false;
    codeBoxEl.hidden = true;
  }

  function cancelRoom() {
    leave(true);
    resetPanel();
    setStatus('');
  }

  // ---- だれがいるか ----
  let joinSent = false;
  function onPresence(members) {
    if (!conn) return;
    const others = members.filter((m) => m.id !== clientId);
    if (conn.role === 'host') {
      // 同じ合言葉の部屋が先にあったら、別の合言葉で作り直す
      const me = members.find((m) => m.id === clientId);
      const olderHost = others.find((m) => m.role === 'host' && (!me || m.at < me.at || (m.at === me.at && m.id < clientId)));
      if (olderHost && !peer) { createRoom(); return; }
    } else if (!peer && !joinSent) {
      const host = others.find((m) => m.role === 'host');
      if (host) {
        joinSent = true;
        setStatus('部屋が見つかりました。対戦を始めます…');
        send({ t: 'join', pick: window.keshigomuSelect.myPick });
      }
    }
    if (!peer) return;
    const visible = others.some((m) => m.id === peer);
    if (visible === peerVisible) return;
    peerVisible = visible;
    if (!inMatch) return;
    if (visible) {
      clearTimeout(lostTimer);
      showBanner('');
      // 相手が通信の途中で抜けていた間に届かなかったかもしれないので、最後の結果を送り直す
      Object.values(resend).forEach((m) => send(m));
    } else {
      showBanner('相手の接続を待っています…');
      clearTimeout(lostTimer);
      lostTimer = setTimeout(() => lost('相手との接続が切れました'), RECONNECT_MS);
    }
  }

  function lost(text) {
    showBanner('');
    window.dispatchEvent(new CustomEvent('keshigomu:netlost', { detail: { text } }));
    if (conn) { conn.transport.leave(); conn = null; }
    peer = null;
    inMatch = false;
  }

  // ---- 対戦を始める ----
  function randomWeakIndex() {
    return Math.floor(Math.random() * 5); // main.js の弱点の候補（最初は5か所、WEAK_START）のどれか
  }

  // next = true なら3本先取の続きの1本（#33）。穢れや勝ち数は main.js が引き継ぐ
  function hostStart(guestPick, next = false) {
    round++;
    const msg = {
      t: 'start', to: peer, round,
      picks: [window.keshigomuSelect.myPick, guestPick],
      weak: [randomWeakIndex(), randomWeakIndex()],
      first: (round - 1) % 2, // 試合ごとに先手を交代
      mode: window.keshigomuSelect.myMode, // あそびかたは部屋をつくった側のものにそろえる（#31）
      next,
    };
    send(msg);
    beginMatch(msg);
  }

  function beginMatch(msg) {
    clearTimeout(findTimer);
    inMatch = true;
    peerVisible = true;
    round = msg.round;
    resend = {};
    lastSeen = 0;
    seq = 0;
    setStatus('');
    resetPanel();
    showBanner('');
    // 入った側（ゲスト）は部屋をつくった側のあそびかたで遊ぶので、最初の1本で何になったかを知らせる（#94）
    if (local === 1 && !msg.next) {
      const name = MODE_NAMES[msg.mode] || MODE_NAMES.classic;
      showModeNotice(name);
    } else {
      showModeNotice('');
    }
    window.keshigomuSelect.startMatch({
      picks: msg.picks,
      cpu: null,
      mode: msg.mode || 'classic',
      next: !!msg.next,
      online: { local, weak: msg.weak, first: msg.first },
    });
  }

  let guestPick = 'normal';
  function onMessage(msg) {
    if (!msg || msg.from === clientId) return;
    if (msg.to && msg.to !== clientId) {
      // ほかの人あての開始の合図＝この部屋はもう2人そろっている
      if (msg.t === 'start' && conn.role === 'guest' && !peer) {
        leave(false);
        resetPanel();
        setStatus('その部屋はもう対戦が始まっています。', 'error');
      }
      return;
    }
    if (peer && msg.from !== peer && msg.t !== 'join') return;
    switch (msg.t) {
      case 'join':
        if (conn.role !== 'host') return;
        if (peer && msg.from !== peer) { send({ t: 'full', to: msg.from }); return; }
        if (peer) return;
        peer = msg.from;
        local = 0;
        guestPick = msg.pick;
        hostStart(guestPick);
        break;
      case 'full':
        leave(false);
        resetPanel();
        setStatus('その部屋はもう対戦が始まっています。', 'error');
        break;
      case 'start':
        if (conn.role !== 'guest') return;
        peer = msg.from;
        local = 1;
        beginMatch(msg);
        break;
      case 'rematch':
        // 同時に押されたときに2回始め直さないよう、今の試合あての頼みだけ受ける
        if (conn.role === 'host' && inMatch && msg.round === round) hostStart(guestPick, !!msg.next);
        break;
      case 'bye':
        if (inMatch) lost('相手が部屋を出ました');
        else { leave(false); resetPanel(); setStatus('相手が部屋を出ました。', 'error'); }
        break;
      case 'g':
        if (!inMatch || msg.r !== round || msg.seq <= lastSeen) return;
        lastSeen = msg.seq;
        window.keshigomuOnline.receive(msg.k, msg.d);
        break;
      default:
    }
  }

  // ---- main.js から使う窓口 ----
  window.keshigomuNet = {
    get active() { return inMatch; },
    // ゲームの操作を相手に送る。引っぱる位置（aim）は送りすぎないよう間引く
    send(kind, data) {
      if (!inMatch || !peer) return;
      if (kind === 'aim') {
        const now = performance.now();
        clearTimeout(aimTimer);
        if (data && now - lastAimSent < AIM_INTERVAL) {
          aimTimer = setTimeout(() => window.keshigomuNet.send(kind, data), AIM_INTERVAL - (now - lastAimSent));
          return;
        }
        lastAimSent = now;
      } else {
        clearTimeout(aimTimer);
      }
      const msg = { t: 'g', to: peer, r: round, seq: ++seq, k: kind, d: data };
      if (kind === 'shot' || kind === 'settle' || kind === 'liberate') resend[kind] = msg;
      send(msg);
    },
    // 「もう一度」：ホストならすぐ始め、ゲストならホストに頼む
    rematch(next = false) {
      if (!inMatch || !peer) return;
      if (local === 0) hostStart(guestPick, next);
      else send({ t: 'rematch', to: peer, round, next });
    },
  };

  // ---- 画面の操作 ----
  createBtn.addEventListener('click', () => { joinSent = false; createRoom(); });
  joinBtn.addEventListener('click', () => { joinSent = false; joinRoom(); });
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { joinSent = false; joinRoom(); } });
  codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.replace(/[^0-9]/g, '').slice(0, 4); });
  cancelBtn.addEventListener('click', cancelRoom);

  // 選択画面に戻ったら部屋を出る（相手には「出ました」と伝える）
  window.addEventListener('keshigomu:select', () => {
    if (conn) leave(true);
    resetPanel();
    setStatus('');
  });
  // オンライン以外の相手を選んだら部屋を出る
  window.addEventListener('keshigomu:opponent', (e) => {
    if (!e.detail.online && conn) { leave(true); resetPanel(); setStatus(''); }
  });
  // ページを離れたら部屋を出る。ブラウザの「戻る」などでページがそのまま復元されたとき（bfcache）は、
  // もう部屋にいないので、対戦が終わったことを知らせる（#139）
  let leftOnHide = ''; // 離れたときの状態：'match' 対戦中 / 'room' 部屋待ち・入室中 / '' オンラインではない
  window.addEventListener('pagehide', () => {
    leftOnHide = !conn ? '' : inMatch ? 'match' : 'room';
    if (conn) leave(true);
  });
  window.addEventListener('pageshow', (evt) => {
    const was = leftOnHide;
    leftOnHide = '';
    if (!evt.persisted || !was) return;
    resetPanel();
    if (was === 'match') lost('ページを離れたので対戦が終わりました');
    else setStatus('ページを離れたので部屋を出ました。もう一度ためしてください。', 'error');
  });

  window.keshigomuNetDebug = { get conn() { return conn; }, get peer() { return peer; }, get local() { return local; }, clientId };
  panelEl.dataset.ready = 'true';
})();
