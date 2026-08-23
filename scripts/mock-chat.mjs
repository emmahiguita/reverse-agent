import http from 'node:http';

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Mock Chat</title></head>
<body>
  <main id="messages" data-testid="chat-messages"></main>
  <textarea id="composer" data-testid="chat-composer" aria-label="Message"></textarea>
  <button id="send" data-testid="send-button">Send</button>
  <script>
    const messages = document.querySelector('#messages');
    const composer = document.querySelector('#composer');
    const send = document.querySelector('#send');
    let step = 0;
    const esc = (s) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    function add(cls, text) { const d=document.createElement('pre'); d.className=cls; d.dataset.testid=cls==='assistant'?'assistant-message':'user-message'; d.textContent=text; messages.appendChild(d); }
    function respond(text) {
      const g=document.createElement('span'); g.id='generating'; g.dataset.testid='generation-indicator'; g.textContent='generating'; document.body.appendChild(g);
      setTimeout(() => { g.remove(); add('assistant', text); }, 60);
    }
    function submit() {
      const text=composer.value; if(!text.trim()) return; add('user', text); composer.value='';
      if(text.includes('Acknowledge this protocol')) {
        respond('<agent_final>BRIDGE_READY</agent_final>'); return;
      }
      if(text.includes('USER_TASK:')) {
        step=1;
        respond('<agent_tool>\\n'+JSON.stringify({protocol:'reverse-agent/1.0',type:'tool_call',id:'mock-read-1',tool:'read_file',arguments:{path:'package.json',startLine:1,endLine:8}}, null, 2)+'\\n</agent_tool>');
        return;
      }
      if(text.includes('<tool_result>') && step===1) {
        step=2;
        respond('<agent_final>Mock end-to-end bridge verified: browser -> tool call -> local file read -> tool result -> final response.</agent_final>');
        return;
      }
      respond('<agent_final>Unexpected mock input</agent_final>');
    }
    send.addEventListener('click', submit);
    composer.addEventListener('keydown', e => { if(e.key==='Enter' && !e.shiftKey){ e.preventDefault(); submit(); }});
  </script>
</body></html>`;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});
server.listen(8799, '127.0.0.1', () => console.log('Mock chat: http://127.0.0.1:8799'));
