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
  const helpEl = document.getElementById('help');
  const startBtn = document.getElementById('start');
  const reselectBtn = document.getElementById('reselect');

  const picks = ['normal', 'normal'];
  const CHARS = window.CPU_CHARS;
  let opponent = null; // null = ふたりで対戦、それ以外は CPU のキャラ
  const opponentsEl = document.getElementById('opponents');
  const p1Title = document.getElementById('p1-title');
  const p2Title = document.getElementById('p2-title');

  // 対戦相手のボタン（ふたりで対戦／CPUのキャラ3人）
  const opponentButtons = [];
  function addOpponent(c) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opponent';
    if (c) {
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
      if (c) picks[1] = c.eraser;
      refresh();
    });
    opponentButtons.push({ btn, c });
    opponentsEl.appendChild(btn);
  }
  addOpponent(null);
  CHARS.forEach(addOpponent);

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
    opponentButtons.forEach(({ btn, c }) => btn.setAttribute('aria-pressed', String(c === opponent)));
    p1Title.textContent = opponent ? 'あなた' : 'プレイヤー1';
    p2Title.textContent = opponent ? `${opponent.name}（CPU）` : 'プレイヤー2';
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
    helpEl.hidden = true;
    refresh();
  }

  function startMatch() {
    selectEl.hidden = true;
    stageEl.hidden = false;
    turnEl.hidden = false;
    helpEl.hidden = false;
    window.dispatchEvent(new CustomEvent('keshigomu:start', { detail: { picks: picks.slice(), cpu: opponent } }));
  }

  startBtn.addEventListener('click', startMatch);
  reselectBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('keshigomu:select'));
    showSelect();
  });

  showSelect();
})();
