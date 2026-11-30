// 対戦前の消しゴム選択画面（#8）
// 各プレイヤーが消しゴムを選んで「対戦スタート」を押すと、
// 'keshigomu:start' イベントで main.js に選んだ種類を伝える。
// 対戦相手（ふたりで対戦／CPUのキャラ）もここで選ぶ（#20）。

(() => {
  'use strict';

  const TYPES = window.ERASER_TYPES;
  const PLAYER_COLORS = ['#e05a47', '#3f7fd1'];
  const STAT_LABELS = { weight: 'おもさ', slide: 'すべり', bounce: 'はずみ' };
  const PREVIEW_SCALE = 0.55;

  const selectEl = document.getElementById('select');
  const stageEl = document.getElementById('stage');
  const turnEl = document.getElementById('turn');
  const startBtn = document.getElementById('start');
  const reselectBtn = document.getElementById('reselect');

  const picks = ['normal', 'normal'];
  const CHARS = window.CPU_CHARS;
  const ONLINE = { online: true }; // オンライン対戦（#23）を選んだときの印
  let opponent = null; // null = ふたりで対戦、ONLINE = オンライン対戦、それ以外は CPU のキャラ
  const opponentsEl = document.getElementById('opponents');
  const p1Title = document.getElementById('p1-title');
  const p2Title = document.getElementById('p2-title');
  const p2Picker = document.querySelector('.picker.p2');
  const onlinePanel = document.getElementById('online-panel');
  // ルール説明（#27）：選択画面では選んだあそびかたのルールを出し、試合中は「ルール」ボタンで重ねて出す
  const rulesBodies = document.querySelectorAll('#rules .rules-body');
  const rulesOverlay = document.getElementById('rules-overlay');
  const rulesCardBody = rulesOverlay.querySelector('.rules-card-body');
  let playingMode = 'classic';
  document.getElementById('rules-btn').addEventListener('click', () => {
    const src = document.querySelector(`#rules .rules-body[data-rules="${playingMode}"]`);
    rulesCardBody.innerHTML = src.innerHTML;
    rulesOverlay.hidden = false;
  });
  const closeRules = () => { rulesOverlay.hidden = true; };
  document.getElementById('rules-close').addEventListener('click', closeRules);
  rulesOverlay.addEventListener('click', (evt) => { if (evt.target === rulesOverlay) closeRules(); });

  // あそびかた（#25）：'classic' はじき落とし / 'jintori' 陣取り（消す）
  let mode = 'classic';
  const modeButtons = document.querySelectorAll('.mode');
  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      mode = btn.dataset.mode;
      // 陣取りはまだオンライン対戦に対応していないので、選んでいたら「ふたりで対戦」に戻す
      if (mode === 'jintori' && opponent === ONLINE) {
        opponent = null;
        window.dispatchEvent(new CustomEvent('keshigomu:opponent', { detail: { online: false } }));
      }
      refresh();
    });
  });

  // 対戦相手のボタン（ふたりで対戦／CPUのキャラ3人）
  const opponentButtons = [];
  function addOpponent(c) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opponent';
    if (c === ONLINE) {
      btn.innerHTML = `
        <span class="opp-face opp-online" aria-hidden="true">
          <svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="22" fill="none" stroke="#fff" stroke-width="4"/>
          <ellipse cx="32" cy="32" rx="10" ry="22" fill="none" stroke="#fff" stroke-width="3.5"/>
          <path d="M10 32 H54 M14 21 H50 M14 43 H50" stroke="#fff" stroke-width="3.5" fill="none"/></svg>
        </span>
        <span class="opp-level">ネットで対戦</span>
        <span class="opp-name">オンライン対戦</span>
        <span class="opp-desc">離れた所にいる友だちと、4けたの合言葉で対戦する。</span>`;
    } else if (c) {
      btn.innerHTML = `
        <span class="opp-face">${c.avatar}</span>
        <span class="opp-level">レベル${c.level}</span>
        <span class="opp-name">${c.name}</span>
        <span class="opp-desc">${c.desc}</span>`;
    } else {
      btn.innerHTML = `
        <span class="opp-face opp-two" aria-hidden="true">2P</span>
        <span class="opp-level">1台で交代</span>
        <span class="opp-name">ふたりで対戦</span>
        <span class="opp-desc">となりの人と交代ではじき合う。</span>`;
    }
    btn.addEventListener('click', () => {
      opponent = c;
      // CPUのキャラは得意な消しゴムを最初から選んでおく（変えてもよい）
      if (c && c !== ONLINE) picks[1] = c.eraser;
      window.dispatchEvent(new CustomEvent('keshigomu:opponent', { detail: { online: c === ONLINE } }));
      refresh();
    });
    opponentButtons.push({ btn, c });
    opponentsEl.appendChild(btn);
  }
  addOpponent(null);
  CHARS.forEach(addOpponent);
  addOpponent(ONLINE);

  function statDots(n) {
    return '●'.repeat(n) + '○'.repeat(3 - n);
  }

  // 各プレイヤーの選択肢ボタンを作る
  document.querySelectorAll('.picker').forEach((picker) => {
    const player = Number(picker.dataset.player);
    const list = picker.querySelector('.choices');

    TYPES.forEach((t) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'choice';
      btn.dataset.id = t.id;
      btn.setAttribute('aria-pressed', 'false');

      const preview = document.createElement('span');
      preview.className = `preview deco-${t.deco}`;
      preview.style.width = `${t.w * PREVIEW_SCALE}px`;
      preview.style.height = `${t.h * PREVIEW_SCALE}px`;
      preview.style.borderRadius = `${t.chamfer * PREVIEW_SCALE}px`;
      preview.style.backgroundColor = PLAYER_COLORS[player];

      const stats = Object.entries(STAT_LABELS)
        .map(([key, label]) => `<span>${label} ${statDots(t.stats[key])}</span>`)
        .join('');

      btn.innerHTML = `
        <span class="preview-box"></span>
        <span class="choice-name">${t.name}</span>
        <span class="choice-desc">${t.desc}</span>
        <span class="choice-stats">${stats}</span>`;
      btn.querySelector('.preview-box').appendChild(preview);

      btn.addEventListener('click', () => {
        picks[player] = t.id;
        refresh();
      });
      list.appendChild(btn);
    });
  });

  function refresh() {
    opponentButtons.forEach(({ btn, c }) => {
      btn.setAttribute('aria-pressed', String(c === opponent));
      if (c === ONLINE) btn.hidden = mode === 'jintori';
    });
    modeButtons.forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode)));
    rulesBodies.forEach((el) => { el.hidden = el.dataset.rules !== mode; });
    const isOnline = opponent === ONLINE;
    p1Title.textContent = opponent ? 'あなた' : 'プレイヤー1';
    p2Title.textContent = opponent && !isOnline ? `${opponent.name}（CPU）` : 'プレイヤー2';
    // オンライン対戦：自分の消しゴムだけ選び、「対戦スタート」の代わりに部屋をつくる／合言葉で入る
    p2Picker.hidden = isOnline;
    startBtn.hidden = isOnline;
    onlinePanel.hidden = !isOnline;
    document.querySelectorAll('.picker').forEach((picker) => {
      const player = Number(picker.dataset.player);
      picker.querySelectorAll('.choice').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(btn.dataset.id === picks[player]));
      });
    });
  }

  function showSelect() {
    selectEl.hidden = false;
    stageEl.hidden = true;
    turnEl.hidden = true;
    rulesOverlay.hidden = true;
    refresh();
  }

  // detail を渡すとそのまま使う（オンライン対戦では net.js が両者の消しゴムと弱点を決めて渡す）
  function startMatch(detail) {
    selectEl.hidden = true;
    stageEl.hidden = false;
    turnEl.hidden = false;
    const jintori = !detail && mode === 'jintori'; // オンライン対戦（detail あり）は、はじき落としだけ
    playingMode = jintori ? 'jintori' : 'classic';
    window.dispatchEvent(new CustomEvent('keshigomu:start', { detail: detail || { picks: picks.slice(), cpu: opponent, mode } }));
  }

  startBtn.addEventListener('click', () => startMatch());

  // net.js が使う窓口
  window.keshigomuSelect = {
    get myPick() { return picks[0]; },
    startMatch,
  };
  reselectBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('keshigomu:select'));
    showSelect();
  });

  showSelect();
})();
