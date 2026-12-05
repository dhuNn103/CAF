/* Floating website booking chatbot. Loaded after the legacy app boot; hidden in staff preview/admin. */
(function () {
  'use strict';

  if (window.__restaurantBookingChatbotLoaded) return;
  window.__restaurantBookingChatbotLoaded = true;

  const style = document.createElement('style');
  style.textContent = `
    #booking-chatbot-launcher{position:fixed;right:24px;bottom:24px;z-index:9998;border:0;border-radius:999px;background:#1b382b;color:#fff;padding:14px 19px;display:flex;align-items:center;gap:10px;font:700 14px/1.2 Arial,sans-serif;box-shadow:0 10px 28px rgba(15,40,27,.25);cursor:pointer;transition:transform .2s,box-shadow .2s}
    #booking-chatbot-launcher:hover{transform:translateY(-2px);box-shadow:0 14px 32px rgba(15,40,27,.3)}
    #booking-chatbot-launcher .bc-icon{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.16);font-size:17px}
    #booking-chatbot-panel{position:fixed;right:24px;bottom:92px;z-index:9999;width:min(390px,calc(100vw - 28px));height:min(590px,calc(100dvh - 125px));background:#fff;border:1px solid #e4e9e5;border-radius:18px;box-shadow:0 22px 70px rgba(15,40,27,.24);display:none;overflow:hidden;flex-direction:column;font-family:Arial,sans-serif;color:#1f2937}
    #booking-chatbot-panel.is-open{display:flex}
    #booking-chatbot-header{background:#1b382b;color:#fff;padding:16px;display:flex;align-items:center;gap:11px;flex-shrink:0}
    #booking-chatbot-header .bc-avatar{width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.15);display:grid;place-items:center;font-size:20px}
    #booking-chatbot-header .bc-head-copy{flex:1;min-width:0}
    #booking-chatbot-header strong{display:block;font-size:15px}
    #booking-chatbot-header small{display:block;font-size:11px;color:#d3e4d8;margin-top:4px}
    #booking-chatbot-close{border:0;background:transparent;color:#fff;font-size:24px;cursor:pointer;padding:3px 6px;line-height:1}
    #booking-chatbot-messages{flex:1;overflow:auto;padding:15px 13px;background:#f7f9f7;display:flex;flex-direction:column;gap:10px;scroll-behavior:smooth}
    .bc-message{max-width:88%;padding:10px 12px;border-radius:14px;font-size:13px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
    .bc-message.assistant{align-self:flex-start;background:#fff;border:1px solid #e7ece8;border-bottom-left-radius:5px}
    .bc-message.user{align-self:flex-end;background:#1b382b;color:#fff;border-bottom-right-radius:5px}
    .bc-message.system{align-self:center;background:#edf4ef;color:#52645a;font-size:11px;text-align:center;max-width:95%}
    .bc-typing{color:#64748b;font-size:12px;padding:2px 4px}
    #booking-chatbot-suggestions{display:flex;gap:7px;flex-wrap:wrap;padding:9px 12px 0;background:#fff}
    .bc-suggestion{border:1px solid #cbd8ce;color:#28553a;background:#fff;border-radius:999px;padding:7px 10px;font-size:11px;cursor:pointer}
    #booking-chatbot-form{display:flex;align-items:flex-end;gap:8px;padding:11px 12px 13px;background:#fff;border-top:1px solid #edf0ed}
    #booking-chatbot-input{flex:1;min-width:0;max-height:95px;resize:none;border:1px solid #dce4dd;border-radius:13px;padding:11px 12px;font:13px/1.4 Arial,sans-serif;outline:none}
    #booking-chatbot-input:focus{border-color:#639477;box-shadow:0 0 0 3px rgba(99,148,119,.12)}
    #booking-chatbot-send{width:42px;height:42px;flex:0 0 42px;border:0;border-radius:12px;background:#1b382b;color:#fff;font-size:17px;cursor:pointer}
    #booking-chatbot-send:disabled,#booking-chatbot-input:disabled{opacity:.55;cursor:not-allowed}
    #booking-chatbot-reset{display:none;margin:0 12px 12px;padding:9px;border:1px solid #c9d8cd;border-radius:10px;background:#f4faf5;color:#1b382b;font-weight:700;cursor:pointer}
    @media(max-width:520px){#booking-chatbot-launcher{right:14px;bottom:14px;padding:11px 14px}#booking-chatbot-panel{right:8px;bottom:72px;width:calc(100vw - 16px);height:min(650px,calc(100dvh - 90px));border-radius:16px}}
    @media(prefers-reduced-motion:reduce){#booking-chatbot-launcher{transition:none}#booking-chatbot-messages{scroll-behavior:auto}}
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.innerHTML = `
    <button id="booking-chatbot-launcher" type="button" aria-label="Mở trợ lý đặt bàn">
      <span class="bc-icon" aria-hidden="true">✦</span><span>Chat đặt bàn</span>
    </button>
    <section id="booking-chatbot-panel" role="dialog" aria-label="Trợ lý đặt bàn" aria-modal="false">
      <header id="booking-chatbot-header">
        <div class="bc-avatar" aria-hidden="true">✦</div>
        <div class="bc-head-copy"><strong>Trợ lý đặt bàn AI</strong><small>Hỗ trợ đặt bàn trực tuyến</small></div>
        <button id="booking-chatbot-close" type="button" aria-label="Đóng">×</button>
      </header>
      <div id="booking-chatbot-messages" aria-live="polite"></div>
      <div id="booking-chatbot-suggestions">
        <button class="bc-suggestion" type="button" data-message="Tôi muốn đặt bàn">Đặt bàn ngay</button>
        <button class="bc-suggestion" type="button" data-message="Nhà hàng có những khu vực bàn nào?">Khu vực bàn</button>
      </div>
      <form id="booking-chatbot-form">
        <textarea id="booking-chatbot-input" rows="1" maxlength="800" placeholder="Nhập tin nhắn..." aria-label="Tin nhắn"></textarea>
        <button id="booking-chatbot-send" type="submit" aria-label="Gửi tin nhắn">➤</button>
      </form>
      <button id="booking-chatbot-reset" type="button">Đặt bàn mới</button>
    </section>`;
  document.body.appendChild(root);

  const launcher = document.getElementById('booking-chatbot-launcher');
  const panel = document.getElementById('booking-chatbot-panel');
  const closeButton = document.getElementById('booking-chatbot-close');
  const messagesBox = document.getElementById('booking-chatbot-messages');
  const form = document.getElementById('booking-chatbot-form');
  const input = document.getElementById('booking-chatbot-input');
  const sendButton = document.getElementById('booking-chatbot-send');
  const resetButton = document.getElementById('booking-chatbot-reset');

  let messages = [];
  let busy = false;
  let bookingComplete = false;
  let sessionId = createSessionId();

  function createSessionId() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (_) {}
    return 'webchat-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }

  function addMessage(role, content) {
    messages.push({ role, content: String(content || '') });
    const node = document.createElement('div');
    node.className = 'bc-message ' + role;
    node.textContent = String(content || '');
    messagesBox.appendChild(node);
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }

  function setTyping(show) {
    const existing = document.getElementById('booking-chatbot-typing');
    if (existing) existing.remove();
    if (!show) return;
    const node = document.createElement('div');
    node.id = 'booking-chatbot-typing';
    node.className = 'bc-typing';
    node.textContent = 'Trợ lý đang trả lời...';
    messagesBox.appendChild(node);
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }

  function setBusy(value) {
    busy = value;
    sendButton.disabled = value || bookingComplete;
    input.disabled = value || bookingComplete;
    if (!value && !bookingComplete) input.focus();
  }

  async function sendMessage(rawText) {
    const message = String(rawText || '').trim();
    if (!message || busy || bookingComplete) return;
    const history = messages.slice(-12).map(item => ({ role: item.role, content: item.content }));
    addMessage('user', message);
    input.value = '';
    input.style.height = 'auto';
    setBusy(true);
    setTyping(true);

    try {
      const response = await fetch('/api/chatbot/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, history, sessionId })
      });
      const payload = await response.json().catch(() => ({}));
      setTyping(false);
      if (!response.ok || !payload.success) {
        addMessage('assistant', payload.error || 'Trợ lý đang gặp sự cố. Bạn vui lòng thử lại hoặc dùng biểu mẫu đặt bàn trên website.');
        return;
      }
      addMessage('assistant', payload.reply || 'Nhà hàng đã nhận được thông tin của bạn.');
      if (payload.booking && payload.booking.id) {
        bookingComplete = true;
        input.disabled = true;
        sendButton.disabled = true;
        resetButton.style.display = 'block';
        const suggestionBox = document.getElementById('booking-chatbot-suggestions');
        if (suggestionBox) suggestionBox.style.display = 'none';
      }
    } catch (_) {
      setTyping(false);
      addMessage('assistant', 'Không thể kết nối máy chủ lúc này. Bạn vui lòng thử lại hoặc sử dụng biểu mẫu đặt bàn trên website.');
    } finally {
      setBusy(false);
      if (bookingComplete) {
        input.disabled = true;
        sendButton.disabled = true;
      }
    }
  }

  function resetChat() {
    messages = [];
    bookingComplete = false;
    sessionId = createSessionId();
    messagesBox.innerHTML = '';
    const suggestionBox = document.getElementById('booking-chatbot-suggestions');
    if (suggestionBox) suggestionBox.style.display = 'flex';
    resetButton.style.display = 'none';
    input.disabled = false;
    sendButton.disabled = false;
    addMessage('assistant', 'Xin chào! Tôi là trợ lý đặt bàn của nhà hàng. Bạn muốn đặt bàn hay cần tư vấn thông tin gì ạ?');
    input.focus();
  }

  launcher.addEventListener('click', () => {
    const opening = !panel.classList.contains('is-open');
    panel.classList.toggle('is-open', opening);
    launcher.setAttribute('aria-expanded', String(opening));
    if (opening) input.focus();
  });
  closeButton.addEventListener('click', () => {
    panel.classList.remove('is-open');
    launcher.setAttribute('aria-expanded', 'false');
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    sendMessage(input.value);
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 95) + 'px';
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage(input.value);
    }
  });
  document.querySelectorAll('#booking-chatbot-suggestions [data-message]').forEach(button => {
    button.addEventListener('click', () => sendMessage(button.getAttribute('data-message')));
  });
  resetButton.addEventListener('click', resetChat);

  resetChat();

  function syncVisibility() {
    const publicWebsite = document.body.classList.contains('home-page') && !document.body.classList.contains('has-preview');
    launcher.style.display = publicWebsite ? 'flex' : 'none';
    if (!publicWebsite) panel.classList.remove('is-open');
  }
  syncVisibility();
  const observer = new MutationObserver(syncVisibility);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
})();
