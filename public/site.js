(() => {
  'use strict';

  const canvas = document.getElementById('word-canvas');
  const slider = document.getElementById('word-step');
  const positionText = document.getElementById('word-position');
  const rankText = document.getElementById('word-result');

  if (canvas && slider && positionText && rankText && canvas.getContext('2d')) {
    const n = 5;
    const word = 'b' + ('a'.repeat(n - 1) + 'b').repeat(n - 2);
    const states = [Array.from({length:n}, (_, index) => index)];
    const advance = (state, letter) => letter === 'a' ? (state + 1) % n : state === n - 1 ? 0 : state;
    for (const letter of word) states.push(states.at(-1).map(state => advance(state, letter)));

    const colors = ['#f5d4ad','#d1c3fc','#99d5d1','#f0b6de','#acbffb'];
    const background = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const art = background.getContext('2d');
    let w = 0, h = 0, resolution = 1, pending = false, step = Number(slider.value);

    function project(time, state) {
      const phase = state / n * 2 * Math.PI - 1.1;
      const depth = Math.cos(phase);
      return {
        x: w * (.085 + .83 * time / word.length) + depth * w * .047,
        y: h * (.59 - .16 * time / word.length) + Math.sin(phase) * h * .285 - depth * h * .055,
        depth,
      };
    }

    function ring(context, time) {
      context.beginPath();
      for (let k=0; k<=65; k++) {
        const p = project(time, n * k / 65);
        if (k===0) context.moveTo(p.x,p.y);
        else context.lineTo(p.x,p.y);
      }
      context.stroke();
    }

    function drawBase() {
      art.setTransform(resolution,0,0,resolution,0,0);
      art.clearRect(0,0,w,h);
      art.lineCap = 'round';
      art.lineWidth = .7;
      for (let t=0; t<=word.length; t++) {
        art.strokeStyle = t===0 || t===word.length ? '#c9c6e267' : '#bcb5d935';
        ring(art,t);
      }
      for (let state=0; state<n; state++) {
        art.beginPath();
        const left=project(0,state), right=project(word.length,state);
        art.moveTo(left.x,left.y);
        art.lineTo(right.x,right.y);
        art.strokeStyle='#c3bfde32';
        art.stroke();
      }

      // Merge coincident strands after a letter identifies their states. Depth determines draw order.
      for (let t=0; t<word.length; t++) {
        const startStates = states[t];
        const segments = [];
        for (const state of new Set(startStates)) {
          const starts = startStates.flatMap((s, i)=>s===state?[i]:[]);
          const moves = advance(state, word[t])!==state;
          const color = starts.length === 1 ? colors[starts[0]] : '#e2d8ff';
          for (let j=0;j<20;j++) {
            const u = j/20, v = (j+1)/20;
            const from = project(t+u,state+(moves?u:0));
            const to = project(t+v,state+(moves?v:0));
            segments.push({from,to,color,multiplicity:starts.length});
          }
        }
        segments.sort((a,b)=>a.from.depth-b.from.depth);
        for (const segment of segments) {
          const {from,to,color,multiplicity} = segment;
          art.strokeStyle = color;
          art.globalAlpha = .51 + .24 * (1 + from.depth) / 2 + .04*multiplicity;
          art.lineWidth = 1.05 + .22*multiplicity + .35*(1+from.depth);
          art.beginPath(); art.moveTo(from.x,from.y); art.lineTo(to.x,to.y); art.stroke();
        }
        art.globalAlpha=1;
      }

      // Mark the genuine state transitions at the ends of the diagram.
      for (const t of [0,word.length]) {
        for (const state of new Set(states[t])) {
          const p=project(t,state);
          art.beginPath(); art.arc(p.x,p.y,2.6,0,2*Math.PI);
          art.fillStyle=t===0?colors[state]:'#fff0cb'; art.fill();
          art.strokeStyle='#2b2b49'; art.lineWidth=.8; art.stroke();
        }
      }
    }

    function paint() {
      pending=false;
      ctx.setTransform(1,0,0,1,0,0);
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(background,0,0);
      ctx.setTransform(resolution,0,0,resolution,0,0);
      ctx.lineWidth=1;
      ctx.strokeStyle='#f0eaff99';
      ring(ctx,step);
      const active=[...new Set(states[step])];
      for (const state of active) {
        const p=project(step,state);
        ctx.beginPath(); ctx.arc(p.x,p.y,4.25,0,2*Math.PI);
        ctx.fillStyle='#282646'; ctx.fill();
        ctx.lineWidth=1.7; ctx.strokeStyle='#f5f2ff'; ctx.stroke();
        ctx.beginPath(); ctx.arc(p.x,p.y,1.6,0,2*Math.PI);
        ctx.fillStyle='#fff3dd'; ctx.fill();
      }
    }

    function schedule() {
      if (!pending) {
        pending=true;
        requestAnimationFrame(paint);
      }
    }

    function resize() {
      const bounds=canvas.getBoundingClientRect();
      const ratio=Math.min(2,window.devicePixelRatio||1);
      if (!bounds.width || !bounds.height || (w===bounds.width&&h===bounds.height&&resolution===ratio)) return;
      w=bounds.width; h=bounds.height; resolution=ratio;
      canvas.width=background.width=Math.round(w*ratio);
      canvas.height=background.height=Math.round(h*ratio);
      drawBase();
      schedule();
    }

    function setStep() {
      step=Math.max(0,Math.min(word.length,Math.round(Number(slider.value))));
      const image=[...new Set(states[step])].sort((a,b)=>a-b);
      positionText.textContent=step+' / '+word.length;
      rankText.textContent=image.length+(image.length===1?' state':' states');
      slider.setAttribute('aria-valuetext',step+' letters, image {'+image.join(', ')+'}');
      slider.title=(word.slice(0,step)||'ε')+' · {'+image.join(', ')+'}';
      schedule();
    }
    slider.disabled=false;
    setStep();
    resize();
    if ('ResizeObserver' in window) new ResizeObserver(resize).observe(canvas);
    else window.addEventListener('resize',resize,{passive:true});
    slider.addEventListener('input',setStep);
  }

  document.addEventListener('click', async event => {
    const button = event.target.closest('button[data-copy-for]');
    if (!button) return;
    const source=document.getElementById(button.dataset.copyFor);
    const feedback=button.closest('.code-block')?.querySelector('[data-copy-feedback]');
    if (!source) return;
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent='Copied';
      if (feedback) feedback.textContent='Code copied to clipboard.';
    } catch {
      const range=document.createRange();
      range.selectNodeContents(source);
      const selection=window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      button.textContent='Selected';
      if (feedback) feedback.textContent='Code selected. Use the copy shortcut.';
    }
    clearTimeout(button.restoreTimer);
    button.restoreTimer=setTimeout(()=>{button.textContent='Copy'; if (feedback) feedback.textContent='';},2200);
  });
})();

