(() => {
  'use strict';

const splitLines = value => String(value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const recordId = /^lf-[tcp]-(?:[a-f0-9]{4}|[a-f0-9]{20})$/;

  async function apiRequest(path, options) {
    const response = await fetch(path, {...options, redirect:'error', cache:'no-store'});
    const entry = await response.json();
    if (!response.ok) throw new Error(entry.error?.message || 'The registry could not complete this request.');
    return entry;
  }

  function enableForm(form, action) {
    if (!form) return;
    const button = form.querySelector('button[type="submit"]');
    const feedback = form.querySelector('[data-form-feedback]');
    button.disabled = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      form.setAttribute('aria-busy','true');
      feedback.textContent = 'Contacting the registry…';
      try {
        await action(new FormData(form));
        feedback.textContent = '';
      } catch (error) {
        feedback.textContent = error instanceof TypeError ? 'Connection interrupted. Your form is still here. Try again.' : error.message;
      } finally {
        form.removeAttribute('aria-busy');
        button.disabled = false;
      }
    });
  }

  const form = document.getElementById('contribution-form');
  let lastBody, retryKey;
  enableForm(form, async values => {
    const kind = form.dataset.kind;
    const item = {kind};
    for (const name of ['title','field','author','abstract','statement','significance']) item[name]=values.get(name);
    if (kind==='conjecture') item.nextStep=values.get('nextStep');
    else {
      item.proof=values.get('proof');
      item.claims=splitLines(values.get('claims'));
      const parents=splitLines(values.get('parents'));
      if (parents.length) item.parents=parents.map(id=>({id}));
      if (kind==='paper') item.paper=values.get('paper');
    }
    const cited=splitLines(values.get('citations'));
    if (cited.length) item.edges=cited.map(target=>({type:'cites',target}));
    item.licenseAccepted=values.has('licenseAccepted');
    const body=JSON.stringify(item);
    if (lastBody!==body) {
      retryKey=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
      lastBody=body;
    }
    const receipt=await apiRequest('/api/v1/submissions',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':retryKey},body});
    document.getElementById('receipt-json').textContent=JSON.stringify({id:receipt.id,receipt:receipt.receipt},null,2);
    const panel=document.getElementById('receipt-panel');
    form.hidden=true;
    panel.hidden=false;
    panel.focus();
  });

  const statusForm=document.getElementById('status-form');
  enableForm(statusForm,async values=>{
    const panel=document.getElementById('status-result');
    panel.hidden=true;
    const id=String(values.get('id')).trim(), receipt=String(values.get('receipt')).trim();
    if (!recordId.test(id)||!/^[0-9a-f]{64}$/.test(receipt)) throw new Error('Enter the ID and 64-character receipt from your submission.');
    const record=await apiRequest('/api/v1/submissions/'+id,{headers:{Authorization:'Bearer '+receipt}});
    const labels={queued:'Queued for review',approved:'Approved for verification',verifying:'Lean verification in progress',needs_review:'Needs reviewer attention',rejected:'Rejected',published:'Published'};
    panel.querySelector('[data-status-text]').textContent=labels[record.status]||record.status;
    const reason=record.verification?.reason || record.review?.reason;
    panel.querySelector('[data-status-detail]').textContent=reason? 'Latest note: '+reason:'';
    const link=panel.querySelector('[data-published-link]');
    link.hidden=record.status!=='published';
    if(!link.hidden) link.href='/records/'+id;
    panel.hidden=false;
    panel.setAttribute('tabindex','-1');
    panel.focus();
  });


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

