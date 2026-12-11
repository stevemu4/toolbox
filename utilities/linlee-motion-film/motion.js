(() => {
  const { bpm, chapters, accents } = globalThis.MOTION;
  const beat = 60 / bpm;
  const duration = chapters.at(-1).new;
  const originalSeek = window.seek;
  const scenes = [...document.querySelectorAll('.scene')];
  const query = new URLSearchParams(location.search);
  const preview = !query.has('render');
  const localAssets = location.protocol === 'file:' && query.get('assets');
  const assetBase = localAssets && localAssets.startsWith('file:///') ? localAssets : location.href;
  function loadImage(name) {
    const image = new Image();
    image.src = new URL(name, assetBase).href;
    return {image, ready: image.decode().catch(() => { throw Error('无法读取图像素材 ' + name); })};
  }
  const stops = chapters.flatMap(chapter => [[chapter.new, chapter.old], ...chapter.inner]);
  const clamp = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x));
  const smooth = p => { const x = clamp(p); return x * x * (3 - 2 * x); };
  const at = (values, t) => values.findLastIndex(point => point <= t);
  const canvasScale = Math.max(2, Math.min(4, window.devicePixelRatio * 2));
  const canvas = (className, width, height) => {
    const node = document.createElement('canvas');
    node.className = className;
    node.width = width * canvasScale;
    node.height = height * canvasScale;
    node.setAttribute('aria-hidden', 'true');
    return node;
  };
  const field = canvas('motion-field', 960, 540);
  const swipe = canvas('motion-swipe', 960, 540);
  document.body.prepend(field);
  document.body.append(swipe);
  const back = field.getContext('2d', { alpha: false });
  const front = swipe.getContext('2d');
  const w = 960;
  const h = 540;
  back.scale(canvasScale, canvasScale);
  front.scale(canvasScale, canvasScale);
  const {image: duck, ready: duckReady} = loadImage('linlee-duck-source.png');
  const duckCuts = [9.6, 52.8, 96];
  const poses = globalThis.DUCK_POSES;
  const mascotReady = Promise.all(Object.values(poses).map(pose => {
    const {image, ready} = loadImage(pose.file);
    pose.image = image;
    return ready;
  }));
  const mascotCuts = [4.8, 32, 65.6, 76.8, 89.6];
  const transitionPoses = ['wave', 'calculate', 'typing', 'present', 'celebrate'];
  const cameoCues = [
    { start: .75, end: 3.85, x: 82, y: 501, height: 134, side: -1, pose: 'wave' },
    { start: 11.9, end: 14.2, x: 850, y: 460, height: 144, side: 1, pose: 'search' },
    { start: 25.6, end: 28.5, x: 66, y: 520, height: 100, side: -1, pose: 'search' },
    { start: 42.8, end: 45.6, x: 870, y: 496, height: 112, side: 1, pose: 'calculate' },
    { start: 58.8, end: 61.3, x: 420, y: 484, height: 100, side: 0, pose: 'present' },
    { start: 71.9, end: 75, x: 850, y: 499, height: 112, side: 1, pose: 'typing' },
    { start: 84, end: 88, x: 873, y: 506, height: 94, side: 1, pose: 'present' },
    { start: 98.1, end: 101.85, x: 824, y: 514, height: 150, side: 1, pose: 'celebrate' },
  ];
  window.READY = false;
  const startTimes = chapters.map(chapter => chapter.new);
  let previousChapter = -1;
  let previousBackdrop = '';
  const texture = canvas('', w, h);
  const base = texture.getContext('2d');
  base.scale(canvasScale, canvasScale);
  const importantHits = [...startTimes, ...accents].sort((a, b) => a - b);
  const traces = [
    [12, '#calcard'], [14.7, '#insights'], [23.5, '#c66'], [36.2, '#chart'],
    [44.8, '.stepc:last-of-type'], [57.6, '.slide:nth-of-type(5)'],
    [69.9, '.cc:nth-child(3)'], [86.9, '.node:nth-of-type(6)'],
  ].map(([time, selector]) => ({ time, element: document.querySelector(selector) })).filter(cue => cue.element);

  function backdrop(dark) {
    const linear = base.createLinearGradient(0, 0, w, h);
    const palette = dark ? ['#071913', '#0d3027', '#081a1b'] : ['#f4f8f1', '#eaf3e8', '#dcecdf'];
    palette.forEach((color, index) => linear.addColorStop(index * .5, color));
    base.fillStyle = linear;
    base.fillRect(0, 0, w, h);
    base.fillStyle = dark ? '#77dba528' : '#426e4f22';
    for (let y = 17; y < h; y += 23) {
      for (let x = 20; x < w; x += 23) base.fillRect(x, y, 1, 1);
    }
    base.strokeStyle = dark ? '#7adea828' : '#678d6c22';
    base.lineWidth = .6;
    base.beginPath();
    for (let x = -200; x < w + 50; x += 82) {
      base.moveTo(x, h);
      base.lineTo(x + 250, 0);
    }
    base.stroke();
  }

  function drawField(t, chapter, dark) {
    if (previousBackdrop !== String(dark)) {
      backdrop(dark);
      previousBackdrop = String(dark);
    }
    back.drawImage(texture, 0, 0, w, h);
    const elapsed = t - startTimes[chapter];
    const strength = Math.exp(-6.8 * (t - importantHits[at(importantHits, t)]));
    const x = w * (.59 + .24 * Math.sin(t * .17));
    const y = h * (.42 + .19 * Math.cos(t * .19));
    const glow = back.createRadialGradient(x, y, 8, x, y, dark ? 420 : 360);
    glow.addColorStop(0, dark ? `rgba(60,220,133,${.13 + strength * .16})` : `rgba(96,196,117,${.09 + strength * .08})`);
    glow.addColorStop(1, 'rgba(55,183,118,0)');
    back.fillStyle = glow;
    back.fillRect(0, 0, w, h);

    if (dark) {
      const radius = 140 + 19 * Math.sin(t * .82);
      for (let i = 0; i < 4; i++) {
        back.beginPath();
        back.ellipse(480, 258, radius + i * 44, 68 + i * 31, -.17, t * .42 + i, t * .42 + i + Math.PI * 1.47);
        back.strokeStyle = `rgba(123,237,166,${.15 - i * .024 + strength * .07})`;
        back.lineWidth = .8;
        back.stroke();
      }
    }
    for (let i = 0; i < 26; i++) {
      const px = ((i * 151.7 + t * (dark ? 12 : 5)) % (w + 28)) - 14;
      const py = ((i * 109.3 + 9 * Math.sin(t * .9 + i)) % (h - 22)) + 11;
      const size = i % 6 === 0 ? 1.9 : .85;
      back.fillStyle = dark ? (i % 6 === 0 ? '#b3fca393' : '#6ccf945c') : '#55a16d45';
      back.fillRect(px, py, size * 2, size);
    }

    if (chapter === 2 && t >= 11.6 && t < 14.75) {
      const visibility = smooth((t - 11.6) / .55) * (1 - smooth((t - 14.15) / .6));
      const x = 646, y = 290;
      back.save();
      back.globalAlpha = visibility;
      for (let i = 0; i < 5; i++) {
        back.beginPath();
        back.ellipse(x, y, 77 + i * 27, 58 + i * 24, -.21, -.4 + t * (i % 2 ? -.7 : .6), 4.2 + t * (i % 2 ? -.7 : .6));
        back.strokeStyle = i % 2 ? '#47866856' : '#4caa786a';
        back.lineWidth = i % 2 ? 1 : 2;
        back.stroke();
      }
      const beam = smooth((t - 12.1) / 1.85);
      back.strokeStyle = '#43a66c';
      back.lineWidth = 2;
      back.beginPath();
      back.moveTo(386, 298);
      back.lineTo(386 + 130 * beam, 298);
      back.lineTo(386 + 260 * beam, 298 - 8 * beam);
      back.stroke();
      back.fillStyle = '#2a9b5d';
      back.beginPath();
      back.arc(386 + 260 * beam, 298 - 8 * beam, 3.8 + 1.6 * strength, 0, Math.PI * 2);
      back.fill();
      back.restore();
    }

    if (chapter >= 2 && chapter <= 6) {
      const length = startTimes[chapter + 1] - startTimes[chapter];
      back.fillStyle = '#3f916f55';
      back.fillRect(51, 103, 280, 2);
      back.fillStyle = '#2e9e5c';
      back.fillRect(51, 103, 280 * clamp(elapsed / length), 2);
    }
  }

  function drawDuckTransition(t) {
    const index = duckCuts.findIndex(cut => Math.abs(t - cut) < .44);
    if (index < 0 || !duck.complete || !duck.naturalWidth) return;
    const p = (t - duckCuts[index] + .44) / .88;
    const enter = 1 - (1 - clamp(p / .27)) ** 3;
    const leave = smooth((p - .68) / .32);
    const direction = index === 1 ? -1 : 1;
    const x = w / 2 + direction * (-650 * (1 - enter) + 650 * leave);
    const y = h / 2 + 30 * (1 - enter) - 48 * leave;
    const pop = .75 + .25 * enter + .075 * Math.sin(Math.PI * clamp(p / .52));
    const radius = 128 * pop * (1 - .14 * leave);
    const rotation = direction * (-.42 * (1 - enter) + .065 * Math.sin(p * Math.PI * 2) + .44 * leave);
    const opacity = smooth(p / .09) * (1 - smooth((p - .91) / .09));
    front.save();
    front.globalAlpha = opacity;
    // Short yellow trails make the logo travel with the existing diagonal wipe.
    front.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const length = (82 - i * 20) * Math.sin(Math.PI * p);
      front.strokeStyle = i === 1 ? '#ffd400' : '#a4e993';
      front.lineWidth = i === 1 ? 4 : 2;
      front.beginPath();
      front.moveTo(x - direction * (radius + 21), y + (i - 1) * 30);
      front.lineTo(x - direction * (radius + 21 + length), y + (i - 1) * 30);
      front.stroke();
    }
    front.translate(x, y);
    front.rotate(rotation);
    front.shadowColor = '#03271588';
    front.shadowBlur = 28 * canvasScale;
    front.shadowOffsetY = 10 * canvasScale;
    front.fillStyle = '#009c36';
    front.beginPath();
    front.arc(0, 0, radius, 0, Math.PI * 2);
    front.fill();
    front.shadowColor = 'transparent';
    front.shadowBlur = 0;
    front.shadowOffsetY = 0;
    front.save();
    front.beginPath();
    front.arc(0, 0, radius, 0, Math.PI * 2);
    front.clip();
    // The supplied PNG stays unchanged. This circular viewport excludes the
    // screenshot's black corners and retains the original duck and yellow ring.
    front.drawImage(duck, 432, 98, 896, 896, -radius, -radius, radius * 2, radius * 2);
    front.restore();
    front.strokeStyle = '#ffd400';
    front.lineWidth = 2;
    front.globalAlpha *= .65 * Math.sin(Math.PI * p);
    front.beginPath();
    front.arc(0, 0, radius + 11 + 18 * p, -.75 + p, 1.5 + p);
    front.stroke();
    front.beginPath();
    front.arc(0, 0, radius + 11 + 18 * p, 2.4 + p, 3.6 + p);
    front.stroke();
    front.restore();
  }

  function drawMascot(x, bottom, height, rotation = 0, stretch = 1, poseName = 'wave', local = 0) {
    const pose = poses[poseName];
    const frame = pose.frames[pose.frames.length > 1 ? Math.floor(local * 5) % pose.frames.length : 0];
    const [sx, sy, sw, sh] = frame;
    const width = height * sw / sh;
    let dx = 0, dy = 0, tilt = 0;
    if (poseName === 'search') {
      dx = height * .026 * Math.sin(local * 3.6);
      tilt = .045 * Math.sin(local * 3.6);
      dy = -height * .025 * Math.max(0, Math.sin(local * 7.2));
    } else if (poseName === 'calculate') {
      tilt = .025 * Math.sin(local * 4.6);
      dy = -height * .012 * Math.max(0, Math.sin(local * 13.8));
    } else if (poseName === 'typing') {
      dy = height * .012 * Math.sin(local * 19);
      tilt = .016 * Math.sin(local * 15);
    } else if (poseName === 'present') {
      tilt = .035 * Math.sin(local * 4.4);
    } else if (poseName === 'celebrate') {
      const jump = Math.max(0, Math.sin(local * Math.PI * 2 / .92));
      dy = -height * .18 * jump;
      tilt = .075 * Math.sin(local * Math.PI * 2 / .92);
    }
    front.save();
    front.translate(x + dx, bottom + dy);
    front.rotate(rotation + tilt);
    front.scale(1 / stretch, stretch);
    front.drawImage(pose.image, sx, sy, sw, sh, -width / 2, -height, width, height);
    if (poseName === 'calculate') {
      const p = (local * 2.2) % 1;
      front.strokeStyle = `rgba(149,238,161,${(1-p)*.8})`;
      front.lineWidth = height * .008;
      front.beginPath();front.arc(width * .08, -height * .49, height * (.024 + p * .035), 0, Math.PI * 2);front.stroke();
    }
    if (poseName === 'typing') {
      front.fillStyle = '#7bd393';
      for (let i = 0; i < 3; i++) {
        const p = (local * 1.4 + i / 3) % 1;
        front.save();
        front.globalAlpha *= 1 - p;
        front.fillRect(-width * .39 + i * width * .12, -height * (.48 + .12 * p), width * .07, height * .009);
        front.restore();
      }
    }
    front.restore();
    if (poseName === 'celebrate') {
      front.save();
      for (let i = 0; i < 12; i++) {
        const p = (local * .65 + i * .0833) % 1;
        const angle = -Math.PI + i * Math.PI * 2 / 12;
        const px = x + Math.cos(angle) * height * (.35 + .28 * p);
        const py = bottom - height * .7 + Math.sin(angle) * height * (.45 + .22 * p) + height * .3 * p * p;
        front.save(); front.globalAlpha *= (1 - p) * .8;
        front.translate(px, py); front.rotate(i + local * 3);
        front.fillStyle = ['#fbd348', '#7be69d', '#f8f5d0'][i % 3];
        front.fillRect(-1, -1, height * .027, height * .012);
        front.restore();
      }
      front.restore();
    }
  }

  function drawMascotTransition(t) {
    const index = mascotCuts.findIndex(cut => Math.abs(t - cut) < .44);
    if (index < 0) return;
    const p = (t - mascotCuts[index] + .44) / .88;
    const entry = 1 - (1 - clamp(p / .27)) ** 3;
    const exit = smooth((p - .67) / .33);
    const side = index % 2 ? -1 : 1;
    const x = 480 + side * (-650 * (1 - entry) + 650 * exit);
    const bottom = 425 + 90 * (1 - entry) - 72 * exit - 8 * Math.sin(p * Math.PI);
    const height = 304 * (.86 + .14 * entry) * (1 - .12 * exit);
    front.save();
    front.globalAlpha = smooth(p / .08) * (1 - smooth((p - .93) / .07));
    const burst = Math.sin(Math.PI * p);
    for (let i = 0; i < 5; i++) {
      const angle = -.9 + i * 1.35;
      const radius = 148 + 22 * p;
      const sx = x + Math.cos(angle) * radius;
      const sy = bottom - height * .52 + Math.sin(angle) * radius;
      const size = (i % 2 ? 6 : 4) * burst;
      front.strokeStyle = i % 2 ? '#ffdc36' : '#b7ec9c';
      front.lineWidth = 2;
      front.beginPath();
      front.moveTo(sx - size, sy); front.lineTo(sx + size, sy);
      front.moveTo(sx, sy - size); front.lineTo(sx, sy + size);
      front.stroke();
    }
    drawMascot(x, bottom, height, side * (-.23 * (1 - entry) + .045 * Math.sin(p * 6.28) + .24 * exit),
      1 + .035 * Math.sin(Math.PI * p * 2), transitionPoses[index], p * .88);
    front.restore();
  }

  function drawCameos(t) {
    const cue = cameoCues.find(c => t >= c.start && t < c.end);
    if (!cue) return;
    const local = t - cue.start;
    const enter = 1 - (1 - clamp(local / .46)) ** 3;
    const exit = smooth((t - cue.end + .34) / .34);
    const bob = 2 * Math.sin(local * Math.PI * 2 * 132 / 60);
    const x = cue.x + cue.side * 160 * (1 - enter + exit);
    const y = cue.y + 105 * (1 - enter) + 120 * exit + bob;
    front.save();
    front.globalAlpha = smooth(local / .14) * (1 - exit);
    const angle = cue.side * (-.16 * (1 - enter) + .025 * Math.sin(local * 3) + .12 * exit);
    drawMascot(x, y, cue.height, angle, 1 + .025 * Math.sin(local * 8) * Math.exp(-local * 2), cue.pose, local);
    front.restore();
  }

  function drawSwipe(t, chapter) {
    front.clearRect(0, 0, w, h);
    drawCameos(t);
    const trace = traces.find(cue => t >= cue.time && t - cue.time < .65);
    if (trace) {
      const p = (t - trace.time) / .65;
      const stage = document.body.getBoundingClientRect();
      const rect = trace.element.getBoundingClientRect();
      const x = (rect.left - stage.left) * w / stage.width - 3;
      const y = (rect.top - stage.top) * h / stage.height - 3;
      const rw = rect.width * w / stage.width + 6;
      const rh = rect.height * h / stage.height + 6;
      if (rw > 10 && rh > 10) {
        front.save();
        front.globalAlpha = .9 * Math.sin(Math.PI * p) ** .65;
        front.strokeStyle = '#47c780';
        front.lineWidth = 2;
        front.setLineDash([65 + p * 100, Math.max(100, (rw + rh) * 2 - 100)]);
        front.lineDashOffset = -smooth(p) * (rw + rh) * 2;
        front.beginPath();
        front.roundRect(x, y, rw, rh, 11);
        front.stroke();
        front.restore();
      }
    }
    const near = [chapter, chapter + 1].find(i => i > 0 && i < chapters.length - 1 && Math.abs(t - startTimes[i]) < .3);
    if (near !== undefined) {
      const rel = t - startTimes[near];
      const palette = ['#0e3128', '#228955', '#a3ef97', '#194f40'];
      for (let i = 0; i < palette.length; i++) {
        const p = smooth((rel + .26 - i * .016) / .51);
        const x = -w * 1.16 + p * w * 2.36;
        const width = w * (i === 0 ? 1.06 : .36 - i * .035);
        front.fillStyle = palette[i];
        front.globalAlpha = i === 0 ? .96 : .86 - i * .12;
        front.beginPath();
        front.moveTo(x - 108, 0);
        front.lineTo(x + width - 108, 0);
        front.lineTo(x + width + 108, h);
        front.lineTo(x + 108, h);
        front.closePath();
        front.fill();
      }
      front.globalAlpha = 1;
    }
    drawDuckTransition(t);
    drawMascotTransition(t);
    if (t < .3 || t > duration - .42) {
      front.fillStyle = `rgba(5,20,15,${t < .3 ? 1 - smooth(t / .3) : smooth((t - duration + .42) / .42)})`;
      front.fillRect(0, 0, w, h);
    }
  }

  function retimed(value) {
    const t = clamp(value, 0, duration);
    const chapter = Math.min(chapters.length - 2, at(startTimes, t));
    const i = Math.min(stops.length - 2, stops.findLastIndex(stop => stop[0] <= t));
    const [start, originalStart] = stops[i];
    const [end, originalEnd] = stops[i + 1];
    const oldTime = originalStart + ((t - start) / (end - start)) * (originalEnd - originalStart);
    const dark = [0, 1, 8].includes(chapter);
    if (chapter !== previousChapter) {
      document.body.dataset.dark = String(dark);
      scenes.forEach((scene, sceneIndex) => { scene.hidden = Math.abs(sceneIndex - chapter) > 1; });
      previousChapter = chapter;
    }
    const cam = scenes[chapter].querySelector('.cam');
    const local = t - startTimes[chapter];
    const last = importantHits[at(importantHits, t)];
    cam.style.scale = String(1 + .016 * Math.exp(-5 * local) + .003 * Math.exp(-7 * (t - last)));
    cam.style.translate = `${(chapter % 2 ? -1 : 1) * 10 * Math.exp(-6 * local)}px ${8 * Math.exp(-5 * local)}px`;
    originalSeek(oldTime);
    drawField(t, chapter, dark);
    drawSwipe(t, chapter);
  }

  // 加入场变化时仍用原工程的秒数，最终出片时通过上面的锚点统一重排。
  scenes.slice(2, 7).forEach(scene => {
    const header = scene.querySelector('.hd .big');
    A(header, [
      { opacity: 0, transform: 'translateX(-40px) scale(.84)', clipPath: 'inset(0 96% 0 0)' },
      { opacity: 1, transform: 'translateX(5px) scale(1.07)', clipPath: 'inset(0)', offset: .68 },
      { opacity: 1, transform: 'translateX(0) scale(1)', clipPath: 'inset(0)' },
    ], Number(scene.dataset.in) + .1, .82);
  });
  A('#cal u', [
    { boxShadow: '0 0 0 0 #50b46500' },
    { boxShadow: '0 0 0 8px #50b46538', offset: .35 },
    { boxShadow: '0 0 0 16px #50b46500' },
  ], 20.3, .62, { stagger: .08, fill: 'none' });
  A('.slide', [
    { transform: 'perspective(1150px) rotateY(-8deg) translateY(34px) scale(.94)' },
    { transform: 'perspective(1150px) rotateY(0deg) translateY(0) scale(1)' },
  ], 70.2, .67, { stagger: .2, fill: 'none' });
  A('.col', [
    { clipPath: 'inset(0 0 100% 0 round 22px)' },
    { clipPath: 'inset(0 round 22px)' },
  ], 108.8, .72, { stagger: .4, fill: 'none' });

  window.motionDuration = duration;
  window.seek = retimed;
  Promise.all([document.fonts.ready, duckReady, mascotReady]).then(() => {
    retimed(preview ? .72 : 0);
    window.READY = true;
    if (preview) addPlayer();
  }).catch(error => {
    window.motionError = error.message;
    if (preview) {
      const notice = document.createElement('p');
      notice.className = 'asset-error';
      notice.setAttribute('role','alert');
      notice.textContent = error.message + '。请解压原 4K 源工程的图像素材后刷新。';
      document.body.append(notice);
    }
  });

  function addPlayer() {
    const audio = new Audio(new URL('A_music.m4a', assetBase).href);
    audio.preload = 'auto';
    const bar = document.createElement('div');
    bar.className = 'motion-player';
    bar.innerHTML = '<button type="button">播放</button><input type="range" min="0" step="0.01" value="0" aria-label="预览时间"><output></output>';
    document.body.append(bar);
    const button = bar.querySelector('button');
    const input = bar.querySelector('input');
    const label = bar.querySelector('output');
    input.max = duration;
    let t = .72;
    let playing = false;
    let start = 0;
    let frame = 0;
    const fmt = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
    const show = value => { t = value; input.value = t; label.value = `${fmt(t)} / ${fmt(duration)}`; retimed(t); };
    const stop = () => { playing = false; audio.pause(); cancelAnimationFrame(frame); button.textContent = '播放'; };
    const tick = now => {
      if (!playing) return;
      show(Math.min(duration, audio.paused ? (now - start) / 1000 : audio.currentTime));
      if (t >= duration - .001 || audio.ended) stop();
      else frame = requestAnimationFrame(tick);
    };
    button.onclick = () => {
      if (playing) { stop(); return; }
      if (t >= duration - .02 || input.dataset.started !== '1') t = 0;
      input.dataset.started = '1';
      audio.currentTime = t;
      playing = true;
      start = performance.now() - t * 1000;
      button.textContent = '暂停';
      audio.play().catch(() => {});
      frame = requestAnimationFrame(tick);
    };
    input.oninput = () => { stop(); input.dataset.started = '1'; show(+input.value); audio.currentTime = t; };
    const fit = () => {
      const scale = Math.min(innerWidth / 1920, innerHeight / 1080);
      document.body.style.transformOrigin = 'top left';
      document.body.style.transform = `translate(${(innerWidth - 1920 * scale) / 2}px, 0) scale(${scale})`;
      bar.style.left = `${(1920 - bar.offsetWidth) / 2}px`;
      bar.style.bottom = `${18 / scale}px`;
      bar.style.transform = `scale(${1 / scale})`;
    };
    window.addEventListener('resize', fit);
    show(t);
    fit();
  }
})();
