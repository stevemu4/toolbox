// 极简时间轴引擎：所有动画都是暂停的 WAAPI 动画，seek(t) 把整页定位到第 t 秒。
// 改字：直接改 a.html / b.html 里的文字；改时间：改 data-in / data-out 或脚本里的秒数。
const EASE = 'cubic-bezier(.22,.8,.2,1)';
const E = { anims: [], hooks: [] };
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const els = x => typeof x === 'string' ? $$(x) : (Array.isArray(x) ? x : [x]);

function A(x, kfs, t0, d = .6, o = {}) {
  els(x).forEach((e, i) => {
    const a = e.animate(kfs, {
      delay: (t0 + (o.stagger || 0) * i) * 1000, duration: d * 1000,
      fill: o.fill || 'both', easing: o.ease || EASE, iterations: o.iter || 1
    });
    a.pause(); E.anims.push(a);
  });
}
const FX = {
  up:    [{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'translateY(0)' }],
  fade:  [{ opacity: 0 }, { opacity: 1 }],
  left:  [{ opacity: 0, transform: 'translateX(60px)' }, { opacity: 1, transform: 'translateX(0)' }],
  right: [{ opacity: 0, transform: 'translateX(-60px)' }, { opacity: 1, transform: 'translateX(0)' }],
  pop:   [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'scale(1)' }],
  drop:  [{ opacity: 0, transform: 'translateY(-60px)' }, { opacity: 1, transform: 'translateY(0)' }],
  flip:  [{ opacity: 0, transform: 'perspective(900px) rotateX(-70deg)' }, { opacity: 1, transform: 'perspective(900px) rotateX(0)' }],
  wipe:  [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }],
};
const IN = (x, t, fx = 'up', d = .6, o) => A(x, FX[fx], t, d, o);
// 之后发生的状态变化一律用 TO（fill: forwards），不会影响开始前的状态
const TO = (x, props, t, d = .35, o = {}) => A(x, [props], t, d, { ...o, fill: 'forwards' });
const OUT = (x, t, d = .4) => A(x, [{ opacity: 0 }], t, d, { fill: 'forwards', ease: 'ease-in' });

function scanIn() {
  $$('[data-in]').forEach(e => {
    const sc = e.classList.contains('scene');
    IN(e, +e.dataset.in, e.dataset.fx || (sc ? 'fade' : 'up'), +(e.dataset.d || (sc ? .5 : .6)));
    if (sc && e.dataset.out) {
      const cam = $('.cam', e);
      if (cam) A(cam, [{ transform: 'scale(1)' }, { transform: 'scale(1.02)' }], +e.dataset.in, +e.dataset.out - e.dataset.in + .4, { ease: 'linear' });
    }
  });
}
function scanOut() {
  $$('[data-out]').forEach(e => OUT(e, +e.dataset.out, .4));
  $$('[data-count]').forEach(e => {
    const n = +e.dataset.count, t0 = +e.dataset.t, d = +(e.dataset.d || 1.5);
    E.hooks.push(t => { const p = Math.min(1, Math.max(0, (t - t0) / d)); e.textContent = Math.round((1 - Math.pow(1 - p, 3)) * n); });
  });
  $$('[data-type]').forEach(e => {
    const full = e.textContent, t0 = +e.dataset.t, d = +(e.dataset.d || 1);
    E.hooks.push(t => {
      const k = Math.round(Math.min(1, Math.max(0, (t - t0) / d)) * full.length);
      e.innerHTML = '<span>' + full.slice(0, k) + '</span><span style="opacity:0">' + full.slice(k) + '</span>';
    });
  });
}
function seek(t) {
  for (const a of E.anims) a.currentTime = t * 1000;
  for (const h of E.hooks) h(t);
}
// 右上角「找 算 讲 写 跟」进度条
function stepsBar(ranges, tIn, tOut) {
  const sp = $$('.steps span');
  IN('.steps', tIn, 'fade', .5);
  ranges.forEach(([s, e], i) => {
    TO(sp[i], { background: '#449A43', color: '#fff', borderColor: '#449A43', transform: 'scale(1.14)' }, s, .4);
    TO(sp[i], { background: '#E5F2E8', color: '#449A43', borderColor: '#E5F2E8', transform: 'scale(1)' }, e, .4);
  });
  OUT('.steps', tOut, .4);
}
// 心跳线
function hb(w = 300, delay = 0) {
  const m = w / 2 - 40;
  const d = `M0 30 H${m} l12 -22 l14 44 l12 -32 l10 10 H${w}`;
  return `<svg class="hb" width="${w}" height="60" viewBox="0 0 ${w} 60" data-hb="${delay}"><path class="base" d="${d}"/><path class="run" d="${d}"/></svg>`;
}
function hbStart() {
  $$('svg[data-hb]').forEach(s => A($('.run', s), [{ strokeDashoffset: 510 }, { strokeDashoffset: 0 }], +s.dataset.hb, 2, { ease: 'linear', iter: Infinity }));
}
window.seek = seek;
