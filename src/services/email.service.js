const net = require('net');
const tls = require('tls');
const db = require('../db/database');
const logger = require('../logger');

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>\"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

class EmailService {
  formatDateTime(timestamp) {
    const d = new Date(timestamp || Date.now());
    const pad = n => String(n).padStart(2, '0');
    const day = pad(d.getDate());
    const month = pad(d.getMonth() + 1);
    const year = d.getFullYear();
    const hours = pad(d.getHours());
    const minutes = pad(d.getMinutes());
    const seconds = pad(d.getSeconds());
    return `${hours}:${minutes}:${seconds} ${day}/${month}/${year}`;
  }

  formatDMY(dateStr) {
    if (!dateStr) return '';
    const parts = String(dateStr).split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return String(dateStr);
  }

  extractEmail(str) {
    if (!str) return '';
    const match = String(str).match(/<([^>]+)>/);
    if (match && match[1]) return match[1].trim();
    return String(str).trim();
  }

  getSmtpConfig() {
    const s = db.state || {};
    const cfg = s.cfg || {};
    const smtp = cfg.smtp || {};
    const port = parseInt(smtp.port, 10) || 465;
    const secure = smtp.secure !== undefined ? !!smtp.secure : (port === 465);

    return {
      enabled: smtp.enabled === true,
      host: smtp.host || 'smtp.gmail.com',
      port,
      secure,
      user: smtp.user || '',
      pass: smtp.pass || '',
      fromName: smtp.fromName || cfg.name || 'Hương Vị Việt',
      adminEmail: (smtp.adminEmail || cfg.email || smtp.user || '').trim(),
      notifyNewsletter: smtp.notifyNewsletter !== false,
      notifyReservation: smtp.notifyReservation !== false
    };
  }

  /**
   * Gửi email qua Resend HTTPS API (cổng 443 - không bị Render chặn cổng SMTP)
   * hoặc fallback về native SMTP khi chạy ở môi trường hỗ trợ.
   */
  async sendMail(smtpConfig, mailOptions) {
    const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
    const fromName = smtpConfig.fromName || 'Hương Vị Việt';
    const rawTo = Array.isArray(mailOptions.to) ? mailOptions.to : [mailOptions.to];
    const rcptAddresses = rawTo.map(t => this.extractEmail(t)).filter(Boolean);

    if (!rcptAddresses.length) {
      throw new Error('Chưa có địa chỉ người nhận (To).');
    }

    if (resendApiKey) {
      const customDomainSender = (process.env.RESEND_FROM || '').trim();
      const senderHeader = customDomainSender
        ? `${fromName.replace(/"/g, '')} <${this.extractEmail(customDomainSender)}>`
        : `${fromName.replace(/"/g, '')} <onboarding@resend.dev>`;

      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: senderHeader,
          to: rcptAddresses,
          subject: mailOptions.subject || 'Thông báo từ hệ thống',
          html: mailOptions.html || `<p>${escapeHtml(mailOptions.text || '')}</p>`,
          text: mailOptions.text || ''
        })
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(`Resend API (${response.status}): ${data.message || response.statusText}`);
      }
      return { success: true, message: 'Đã gửi email thành công qua Resend API (HTTPS 443).' };
    }

    // Fallback native SMTP
    return new Promise((resolve, reject) => {
      const host = smtpConfig.host || 'smtp.gmail.com';
      const port = parseInt(smtpConfig.port, 10) || 465;
      const isDirectTls = smtpConfig.secure !== undefined ? !!smtpConfig.secure : (port === 465);
      const timeout = smtpConfig.timeout || 15000;

      const user = smtpConfig.user || '';
      const pass = smtpConfig.pass || '';
      const fromAddress = this.extractEmail(smtpConfig.from || user);

      const subject = mailOptions.subject || 'Thông báo từ hệ thống';
      const text = mailOptions.text || '';
      const html = mailOptions.html || '';

      const boundary = '----=_Part_' + Date.now() + '_' + Math.random().toString(36).substring(2);
      const subjectBase64 = Buffer.from(subject, 'utf8').toString('base64');
      const fromHeader = `"${fromName.replace(/"/g, '')}" <${fromAddress}>`;
      const toHeader = rawTo.join(', ');

      const messageHeaders = [
        `From: ${fromHeader}`,
        `To: ${toHeader}`,
        `Subject: =?UTF-8?B?${subjectBase64}?=`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${Date.now()}.${Math.random().toString(36).substring(2)}@${host}>`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`
      ];

      const messageBody = [
        `--${boundary}`,
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(text, 'utf8').toString('base64'),
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(html || text, 'utf8').toString('base64'),
        '',
        `--${boundary}--`
      ].join('\r\n');

      let socket = null;
      let buffer = '';
      let step = isDirectTls ? 'GREETING' : 'PLAIN_GREETING';
      let rcptIndex = 0;
      let settled = false;

      const timer = setTimeout(() => {
        cleanup(new Error(`Hết thời gian kết nối tới máy chủ SMTP ${host}:${port} (${timeout}ms).`));
      }, timeout);

      function cleanup(err, result) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          if (socket && !socket.destroyed) {
            socket.write('QUIT\r\n');
            socket.end();
          }
        } catch (_) {}
        if (err) reject(err);
        else resolve(result);
      }

      function attachListeners(targetSocket) {
        targetSocket.on('data', onData);
        targetSocket.on('error', (err) => {
          const detail = err.message || err.code || (Array.isArray(err.errors) ? err.errors.map(e => e.message || e.code).join('; ') : String(err));
          cleanup(new Error(`Lỗi socket SMTP: ${detail}`));
        });
        targetSocket.on('close', () => {
          if (!settled && step !== 'DONE') {
            cleanup(new Error('Kết nối tới máy chủ SMTP bị đóng bất ngờ.'));
          }
        });
      }

      function onData(chunk) {
        buffer += chunk.toString('utf8');
        if (!buffer.endsWith('\r\n')) return;

        const lines = buffer.trimEnd().split('\r\n');
        const lastLine = lines[lines.length - 1];
        if (!/^\d{3}( |$)/.test(lastLine)) return;

        const code = parseInt(lastLine.slice(0, 3), 10);
        const replyText = buffer;
        buffer = '';

        if (code >= 400) {
          if (code === 535) {
            return cleanup(new Error('Xác thực SMTP thất bại (Sai email hoặc mật khẩu ứng dụng Gmail/SMTP).'));
          }
          return cleanup(new Error(`Máy chủ SMTP trả về lỗi ${code}: ${lastLine}`));
        }

        handleStep(code, replyText);
      }

      function handleStep(code) {
        try {
          switch (step) {
            case 'PLAIN_GREETING':
              if (code === 220) {
                step = 'PLAIN_EHLO';
                socket.write('EHLO localhost\r\n');
              }
              break;
            case 'PLAIN_EHLO':
              if (code === 250) {
                step = 'STARTTLS';
                socket.write('STARTTLS\r\n');
              }
              break;
            case 'STARTTLS':
              if (code === 220) {
                step = 'TLS_UPGRADED_EHLO';
                socket.removeListener('data', onData);
                const tlsSocket = tls.connect({
                  socket,
                  host,
                  servername: host,
                  minVersion: 'TLSv1.2',
                  rejectUnauthorized: true
                }, () => {
                  socket = tlsSocket;
                  attachListeners(tlsSocket);
                  tlsSocket.write('EHLO localhost\r\n');
                });
                tlsSocket.on('error', (err) => {
                  cleanup(new Error(`Lỗi nâng cấp TLS: ${err.message || err.code}`));
                });
              }
              break;
            case 'TLS_UPGRADED_EHLO':
            case 'GREETING':
              if (step === 'GREETING' && code === 220) {
                step = 'EHLO';
                socket.write('EHLO localhost\r\n');
              } else if (step === 'TLS_UPGRADED_EHLO' && code === 250) {
                startAuthOrMail();
              }
              break;
            case 'EHLO':
              if (code === 250) startAuthOrMail();
              break;
            case 'AUTH_LOGIN':
              if (code === 334) {
                step = 'AUTH_USER';
                socket.write(Buffer.from(user).toString('base64') + '\r\n');
              }
              break;
            case 'AUTH_USER':
              if (code === 334) {
                step = 'AUTH_PASS';
                socket.write(Buffer.from(pass).toString('base64') + '\r\n');
              }
              break;
            case 'AUTH_PASS':
              if (code === 235) {
                step = 'MAIL_FROM';
                socket.write(`MAIL FROM:<${fromAddress}>\r\n`);
              }
              break;
            case 'MAIL_FROM':
              if (code === 250) {
                step = 'RCPT_TO';
                rcptIndex = 0;
                socket.write(`RCPT TO:<${rcptAddresses[rcptIndex]}>\r\n`);
              }
              break;
            case 'RCPT_TO':
              if (code === 250) {
                rcptIndex++;
                if (rcptIndex < rcptAddresses.length) {
                  socket.write(`RCPT TO:<${rcptAddresses[rcptIndex]}>\r\n`);
                } else {
                  step = 'DATA';
                  socket.write('DATA\r\n');
                }
              }
              break;
            case 'DATA':
              if (code === 354) {
                step = 'SEND_BODY';
                socket.write(messageHeaders.join('\r\n') + '\r\n\r\n' + messageBody + '\r\n.\r\n');
              }
              break;
            case 'SEND_BODY':
              if (code === 250) {
                step = 'DONE';
                cleanup(null, { success: true, message: 'Đã gửi email thành công.' });
              }
              break;
          }
        } catch (e) {
          cleanup(e);
        }
      }

      function startAuthOrMail() {
        if (user && pass) {
          step = 'AUTH_LOGIN';
          socket.write('AUTH LOGIN\r\n');
        } else {
          step = 'MAIL_FROM';
          socket.write(`MAIL FROM:<${fromAddress}>\r\n`);
        }
      }

      try {
        if (isDirectTls) {
          socket = tls.connect({
            host,
            port,
            servername: host,
            family: 4,
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true
          });
        } else {
          socket = net.createConnection({ host, port, family: 4 });
        }
        attachListeners(socket);
      } catch (err) {
        cleanup(err);
      }
    });
  }

  async sendNewsletterAlertToAdmin({ subscriberEmail, time, ip }) {
    const s = db.state || {};
    const cfg = s.cfg || {};
    const smtp = this.getSmtpConfig();
    const formattedTime = this.formatDateTime(time || Date.now());
    const clientIp = ip || '127.0.0.1';
    const adminEmail = smtp.adminEmail || cfg.email || '';

    if (!Array.isArray(s.notifications)) s.notifications = [];
    const notif = {
      id: 'NT_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      type: 'newsletter',
      title: 'Khách đăng ký nhận ưu đãi',
      detail: subscriberEmail,
      ip: clientIp,
      t: time || Date.now(),
      read: false
    };
    s.notifications.unshift(notif);
    if (s.notifications.length > 200) s.notifications = s.notifications.slice(0, 200);

    const hasResend = !!(process.env.RESEND_API_KEY || '').trim();
    if (!smtp.enabled && !hasResend) {
      logger.info(`[EmailService] Khách đăng ký nhận ưu đãi: ${subscriberEmail}. Chưa bật gửi email SMTP trong Cài đặt hệ thống.`);
      return { sent: false, reason: 'smtp_disabled', adminEmail };
    }

    if (!hasResend && (!smtp.user || !smtp.pass)) {
      logger.warn(`[EmailService] Khách đăng ký nhận ưu đãi: ${subscriberEmail}. Cần điền Email gửi và Mật khẩu ứng dụng SMTP trong Cài đặt.`);
      return { sent: false, reason: 'unconfigured_credentials', adminEmail };
    }

    if (!adminEmail) {
      logger.warn(`[EmailService] Chưa cấu hình Email nhận thông báo của Admin.`);
      return { sent: false, reason: 'no_admin_email' };
    }

    const restaurantName = cfg.name || 'Hương Vị Việt';
    const phone = cfg.phone || '0333 838 386';
    const address = cfg.addr || 'Hà Nội';
    const baseUrl = (cfg.base || 'http://localhost:3000/').replace(/\/+$/, '');

    const subject = `🔔 [${restaurantName}] Khách hàng mới đăng ký nhận ưu đãi: ${subscriberEmail}`;
    const text = `THÔNG BÁO TỪ HỆ THỐNG ${restaurantName.toUpperCase()}\nKhách hàng vừa đăng ký nhận ưu đãi: ${subscriberEmail}\nThời gian: ${formattedTime}\nIP: ${clientIp}\nTruy cập quản trị: ${baseUrl}`;
    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:24px;background-color:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#333333;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:linear-gradient(135deg, #1b382b 0%, #29553f 100%);padding:28px 32px;text-align:center;color:#ffffff;">
      <h1 style="margin:0 0 6px;font-size:24px;font-weight:700;color:#e8c371;">${escapeHtml(restaurantName)}</h1>
      <p style="margin:0;font-size:14px;opacity:0.9;">Hệ Thống Quản Lý Nhà Hàng & Đặt Bàn Trực Tuyến</p>
    </div>
    <div style="padding:32px 32px 28px;">
      <h2 style="margin:0 0 14px;color:#1b382b;font-size:20px;">Có 1 khách hàng vừa gửi email đăng ký nhận ưu đãi!</h2>
      <div style="background:#f8faf9;border-left:4px solid #29553f;border-radius:8px;padding:18px 20px;margin:22px 0;">
        <p style="margin:4px 0;"><strong>📧 Email đăng ký:</strong> ${escapeHtml(subscriberEmail)}</p>
        <p style="margin:4px 0;"><strong>⏰ Thời gian:</strong> ${escapeHtml(formattedTime)}</p>
        <p style="margin:4px 0;"><strong>🌐 Địa chỉ IP:</strong> ${escapeHtml(clientIp)}</p>
      </div>
      <div style="text-align:center;margin:24px 0 10px;">
        <a href="${escapeHtml(baseUrl)}" style="display:inline-block;background:#29553f;color:#ffffff;text-decoration:none;padding:13px 28px;border-radius:8px;font-weight:600;">Mở Trang Quản Trị Nhà Hàng</a>
      </div>
    </div>
    <div style="background:#f8fafc;padding:20px 32px;text-align:center;font-size:13px;color:#94a3b8;border-top:1px solid #e2e8f0;">
      <strong>${escapeHtml(restaurantName)}</strong> · 📍 ${escapeHtml(address)} · 📞 ${escapeHtml(phone)}
    </div>
  </div>
</body>
</html>`.trim();

    try {
      await this.sendMail(smtp, { to: adminEmail, subject, text, html });
      logger.info(`[EmailService] Đã gửi email thông báo khách đăng ký ưu đãi (${subscriberEmail}) tới ${adminEmail} thành công.`);
      return { sent: true, adminEmail };
    } catch (err) {
      logger.error(`[EmailService] Gửi email thông báo tới ${adminEmail} thất bại: ${err.message}`);
      return { sent: false, error: err.message, adminEmail };
    }
  }

  async sendReservationConfirmationToCustomer(reservation) {
    if (!reservation) return { sent: false, reason: 'missing_reservation' };
    const recipient = String(reservation.email || '').trim();
    if (!recipient) return { sent: false, reason: 'missing_recipient' };

    const smtp = this.getSmtpConfig();
    const hasResend = !!(process.env.RESEND_API_KEY || '').trim();
    if (!hasResend && (!smtp.enabled || !smtp.user || !smtp.pass)) {
      logger.warn(`[EmailService] Chưa gửi được email xác nhận đặt bàn ${reservation.id}: SMTP/API chưa cấu hình.`);
      return { sent: false, reason: 'smtp_not_configured' };
    }

    const s = db.state || {};
    const cfg = s.cfg || {};
    const restaurantName = cfg.name || 'Nhà hàng';
    const safe = {
      restaurantName: escapeHtml(restaurantName),
      id: escapeHtml(reservation.id),
      name: escapeHtml(reservation.name),
      phone: escapeHtml(reservation.phone),
      guests: escapeHtml(reservation.guests),
      date: escapeHtml(this.formatDMY(reservation.date)),
      time: escapeHtml(reservation.time),
      space: escapeHtml(reservation.space || 'Bàn tiêu chuẩn'),
      tableName: escapeHtml(reservation.tableName || 'Sẽ được nhà hàng sắp xếp'),
      note: escapeHtml(reservation.note || 'Không có')
    };
    const subject = `Xác nhận đặt bàn ${reservation.id} - ${restaurantName}`;
    const text = [
      `Xin chào ${reservation.name},`,
      `Nhà hàng đã xác nhận đặt bàn của bạn.`,
      `Mã đặt bàn: ${reservation.id}`,
      `Thời gian: ${reservation.time} ngày ${this.formatDMY(reservation.date)}`,
      `Số khách: ${reservation.guests}`,
      `Khu vực: ${reservation.space || 'Bàn tiêu chuẩn'}`,
      `Bàn: ${reservation.tableName || 'Nhà hàng sẽ sắp xếp'}`,
      `Số điện thoại liên hệ: ${reservation.phone}`,
      `Ghi chú: ${reservation.note || 'Không có'}`,
      `Trân trọng, ${restaurantName}`
    ].join('\n');
    const html = `
<!DOCTYPE html>
<html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1f2937">
  <div style="max-width:580px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden">
    <div style="padding:24px;background:#1b382b;color:#fff">
      <div style="font-size:13px;opacity:.85">${safe.restaurantName}</div>
      <h2 style="margin:8px 0 0;font-size:22px">Đặt bàn đã được xác nhận</h2>
    </div>
    <div style="padding:24px">
      <p>Xin chào <strong>${safe.name}</strong>,</p>
      <p>Nhà hàng đã tự động xác nhận đặt bàn của bạn. Vui lòng lưu lại mã đặt bàn bên dưới.</p>
      <div style="padding:16px;border:1px dashed #86a995;border-radius:10px;background:#f5faf6;text-align:center;margin:18px 0">
        <div style="font-size:12px;color:#64748b">MÃ ĐẶT BÀN</div>
        <div style="font-size:26px;font-weight:700;color:#166534;letter-spacing:1px">${safe.id}</div>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="padding:8px 0;color:#64748b">Ngày đến</td><td style="padding:8px 0;text-align:right"><strong>${safe.date}</strong></td></tr>
        <tr><td style="padding:8px 0;color:#64748b">Giờ đến</td><td style="padding:8px 0;text-align:right"><strong>${safe.time}</strong></td></tr>
        <tr><td style="padding:8px 0;color:#64748b">Số khách</td><td style="padding:8px 0;text-align:right"><strong>${safe.guests}</strong></td></tr>
        <tr><td style="padding:8px 0;color:#64748b">Khu vực</td><td style="padding:8px 0;text-align:right"><strong>${safe.space}</strong></td></tr>
        <tr><td style="padding:8px 0;color:#64748b">Bàn</td><td style="padding:8px 0;text-align:right"><strong>${safe.tableName}</strong></td></tr>
        <tr><td style="padding:8px 0;color:#64748b">Điện thoại</td><td style="padding:8px 0;text-align:right"><strong>${safe.phone}</strong></td></tr>
        <tr><td style="padding:8px 0;color:#64748b">Ghi chú</td><td style="padding:8px 0;text-align:right">${safe.note}</td></tr>
      </table>
      <p style="margin-top:22px">Cảm ơn bạn đã lựa chọn nhà hàng. Hẹn gặp bạn!</p>
    </div>
  </div>
</body></html>`.trim();

    try {
      await this.sendMail(smtp, { to: recipient, subject, text, html });
      logger.info(`[EmailService] Đã gửi email xác nhận đặt bàn ${reservation.id} tới khách (${recipient}).`);
      return { sent: true, recipient };
    } catch (err) {
      logger.error(`[EmailService] Gửi email xác nhận đặt bàn ${reservation.id} thất bại: ${err.message}`);
      return { sent: false, reason: 'smtp_send_failed', error: err.message };
    }
  }

  async sendReservationStatusToCustomer(reservation, newStatus) {
    if (!reservation) return { sent: false, reason: 'missing_reservation' };
    const recipient = String(reservation.email || '').trim();
    if (!recipient) return { sent: false, reason: 'missing_recipient' };

    if (newStatus !== 'confirmed' && newStatus !== 'cancelled') {
      return { sent: false, reason: 'ignored_status' };
    }

    const smtp = this.getSmtpConfig();
    const hasResend = !!(process.env.RESEND_API_KEY || '').trim();
    if (!hasResend && (!smtp.enabled || !smtp.user || !smtp.pass)) {
      logger.warn(`[EmailService] Chưa gửi được email trạng thái (${newStatus}) cho đơn ${reservation.id}: SMTP/API chưa cấu hình.`);
      return { sent: false, reason: 'smtp_not_configured' };
    }

    const s = db.state || {};
    const cfg = s.cfg || {};
    const restaurantName = cfg.name || 'Hương Vị Việt';
    const phone = cfg.phone || '0333 838 386';
    const address = cfg.addr || 'Hà Nội';
    const isConfirmed = newStatus === 'confirmed';

    const safe = {
      restaurantName: escapeHtml(restaurantName),
      phone: escapeHtml(phone),
      address: escapeHtml(address),
      id: escapeHtml(reservation.id),
      name: escapeHtml(reservation.name),
      guests: escapeHtml(reservation.guests),
      date: escapeHtml(this.formatDMY(reservation.date)),
      time: escapeHtml(reservation.time),
      space: escapeHtml(reservation.space || 'Bàn tiêu chuẩn'),
      tableName: escapeHtml(reservation.tableName || 'Sẽ được nhà hàng sắp xếp'),
      cancelReason: escapeHtml(reservation.cancelReason || 'Nhà hàng hiện không thể phục vụ vào khung giờ này')
    };

    const subject = isConfirmed
      ? `✅ [${restaurantName}] Xác nhận đặt bàn thành công - Mã ${reservation.id}`
      : `❌ [${restaurantName}] Thông báo hủy đặt bàn - Mã ${reservation.id}`;

    const text = isConfirmed
      ? `Xin chào ${reservation.name},\n\nYêu cầu đặt bàn của bạn tại ${restaurantName} đã được XÁC NHẬN THÀNH CÔNG.\n- Mã đặt bàn: ${reservation.id}\n- Thời gian: ${reservation.time} ngày ${this.formatDMY(reservation.date)}\n- Số khách: ${reservation.guests} người\n- Khu vực / Bàn: ${reservation.space || 'Bàn tiêu chuẩn'} (${reservation.tableName || 'Nhà hàng sắp xếp'})\n\nHẹn gặp quý khách tại ${address}. Hotline hỗ trợ: ${phone}.`
      : `Xin chào ${reservation.name},\n\nRất tiếc, yêu cầu đặt bàn mã ${reservation.id} (${reservation.time} ngày ${this.formatDMY(reservation.date)}) tại ${restaurantName} đã bị HỦY.\n- Lý do: ${reservation.cancelReason || 'Không thể sắp xếp bàn phù hợp'}\n\nQuý khách vui lòng đặt lại khung giờ khác hoặc liên hệ Hotline ${phone} để được hỗ trợ.`;

    const headerBg = isConfirmed ? '#1b382b' : '#7f1d1d';
    const badgeBg = isConfirmed ? '#dcfce7' : '#fee2e2';
    const badgeColor = isConfirmed ? '#166534' : '#991b1b';
    const headingText = isConfirmed ? 'Đặt Bàn Đã Được Xác Nhận Thành Công' : 'Thông Báo Hủy Đặt Bàn';

    const detailBlock = isConfirmed
      ? `
        <p>Xin chào <strong>${safe.name}</strong>,</p>
        <p>Quản trị viên nhà hàng đã duyệt và xác nhận giữ bàn cho quý khách với thông tin chi tiết sau:</p>
        <div style="padding:14px;border:1px dashed #86a995;border-radius:10px;background:#f5faf6;text-align:center;margin:16px 0">
          <div style="font-size:12px;color:#64748b">MÃ ĐẶT BÀN</div>
          <div style="font-size:24px;font-weight:700;color:#166534;letter-spacing:1px">${safe.id}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:14px">
          <tr><td style="padding:7px 0;color:#64748b">Ngày & Giờ</td><td style="padding:7px 0;text-align:right"><strong>${safe.time} - ${safe.date}</strong></td></tr>
          <tr><td style="padding:7px 0;color:#64748b">Số khách</td><td style="padding:7px 0;text-align:right"><strong>${safe.guests} khách</strong></td></tr>
          <tr><td style="padding:7px 0;color:#64748b">Khu vực</td><td style="padding:7px 0;text-align:right"><strong>${safe.space}</strong></td></tr>
          <tr><td style="padding:7px 0;color:#64748b">Bàn phục vụ</td><td style="padding:7px 0;text-align:right"><strong>${safe.tableName}</strong></td></tr>
        </table>
      `
      : `
        <p>Xin chào <strong>${safe.name}</strong>,</p>
        <p>Nhà hàng xin thông báo đơn đặt bàn mã <strong>${safe.id}</strong> của quý khách (lúc <strong>${safe.time}</strong> ngày <strong>${safe.date}</strong>) đã được chuyển sang trạng thái <strong>Đã hủy</strong>.</p>
        <div style="padding:14px 16px;border-left:4px solid #dc2626;background:#fef2f2;border-radius:6px;margin:16px 0;color:#7f1d1d;font-size:14px">
          <strong>Lý do hủy:</strong> ${safe.cancelReason}
        </div>
        <p style="font-size:14px;color:#4b5563">Nếu quý khách cần đặt lại vào khung giờ khác, vui lòng truy cập website hoặc gọi trực tiếp Hotline <strong>${safe.phone}</strong>.</p>
      `;

    const html = `
<!DOCTYPE html>
<html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1f2937">
  <div style="max-width:580px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden">
    <div style="padding:24px;background:${headerBg};color:#fff">
      <div style="font-size:13px;opacity:.85">${safe.restaurantName}</div>
      <h2 style="margin:8px 0 0;font-size:21px">${headingText}</h2>
    </div>
    <div style="padding:24px">
      <div style="display:inline-block;padding:5px 12px;border-radius:20px;background:${badgeBg};color:${badgeColor};font-size:12px;font-weight:700;margin-bottom:12px">
        ${isConfirmed ? 'ĐÃ XÁC NHẬN' : 'ĐÃ HỦY'}
      </div>
      ${detailBlock}
      <div style="margin-top:22px;padding-top:16px;border-top:1px solid #f1f5f9;font-size:12px;color:#64748b">
        📍 ${safe.address} · 📞 Hotline: ${safe.phone}
      </div>
    </div>
  </div>
</body></html>`.trim();

    try {
      await this.sendMail(smtp, { to: recipient, subject, text, html });
      logger.info(`[EmailService] Đã gửi email thông báo trạng thái [${newStatus}] đơn ${reservation.id} tới ${recipient}.`);
      return { sent: true, recipient };
    } catch (err) {
      logger.error(`[EmailService] Gửi email trạng thái [${newStatus}] đơn ${reservation.id} thất bại: ${err.message}`);
      return { sent: false, error: err.message };
    }
  }

  async sendReservationAlertToAdmin(reservation) {
    if (!reservation) return;
    const s = db.state || {};
    const cfg = s.cfg || {};
    const smtp = this.getSmtpConfig();
    const hasResend = !!(process.env.RESEND_API_KEY || '').trim();

    if (!hasResend && (!smtp.enabled || !smtp.notifyReservation || !smtp.user || !smtp.pass)) {
      return;
    }

    const adminEmail = smtp.adminEmail || cfg.email || '';
    if (!adminEmail) return;

    const restaurantName = cfg.name || 'Hương Vị Việt';
    const baseUrlRaw = (cfg.base || 'http://localhost:3000/').replace(/\/+$/, '');
    const safeBaseUrl = /^https?:\/\//i.test(baseUrlRaw) ? escapeHtml(baseUrlRaw) : '#';
    const safe = {
      id: escapeHtml(reservation.id),
      name: escapeHtml(reservation.name),
      phone: escapeHtml(reservation.phone),
      guests: escapeHtml(reservation.guests),
      time: escapeHtml(reservation.time),
      date: escapeHtml(this.formatDMY(reservation.date)),
      space: escapeHtml(reservation.space || 'Bàn tiêu chuẩn'),
      note: escapeHtml(reservation.note || 'Không có'),
      depositPolicy: escapeHtml(reservation.depositPolicy ? reservation.depositPolicy.label : 'Tiêu chuẩn')
    };
    const subject = `📅 [${restaurantName}] Đặt bàn mới ${reservation.id}: ${reservation.name} (${reservation.guests} khách)`;

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:20px;background:#f4f6f8;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:24px;border:1px solid #e2e8f0;">
    <h2 style="color:#1b382b;margin-top:0;">📅 Đặt bàn mới: ${safe.id}</h2>
    <p>Có khách vừa đặt bàn trực tuyến qua website:</p>
    <ul>
      <li><strong>Khách hàng:</strong> ${safe.name}</li>
      <li><strong>Số điện thoại:</strong> ${safe.phone}</li>
      <li><strong>Số khách:</strong> ${safe.guests} khách</li>
      <li><strong>Ngày giờ đến:</strong> ${safe.time} ngày ${safe.date}</li>
      <li><strong>Khu vực:</strong> ${safe.space}</li>
      <li><strong>Ghi chú:</strong> ${safe.note}</li>
      <li><strong>Chính sách cọc:</strong> ${safe.depositPolicy}</li>
    </ul>
    <p><a href="${safeBaseUrl}" style="display:inline-block;padding:10px 20px;background:#29553f;color:#fff;text-decoration:none;border-radius:6px;">Xác nhận đặt bàn ngay</a></p>
  </div>
</body>
</html>`.trim();

    try {
      await this.sendMail(smtp, {
        to: adminEmail,
        subject,
        text: `Đặt bàn mới ${reservation.id} từ ${reservation.name} (${reservation.phone}) - ${reservation.guests} khách lúc ${reservation.time} ngày ${this.formatDMY(reservation.date)}`,
        html
      });
      logger.info(`[EmailService] Đã gửi email đặt bàn ${reservation.id} tới ${adminEmail}`);
    } catch (err) {
      logger.error(`[EmailService] Gửi email đặt bàn thất bại: ${err.message}`);
    }
  }

  async sendPasswordResetOtp(user, otp, targetEmail = '') {
    const s = db.state || {};
    const cfg = s.cfg || {};
    const smtp = this.getSmtpConfig();
    const recipient = (targetEmail || user.em || '').trim();

    if (!recipient) {
      return { success: false, error: 'Tài khoản chưa cập nhật địa chỉ email nhận mã.' };
    }

    const restaurantName = cfg.name || 'Hương Vị Việt';
    const nowStr = this.formatDateTime();
    const subject = `🔐 [${restaurantName}] Mã xác thực đặt lại mật khẩu: ${otp}`;
    const text = `Xin chào ${user.name || user.u},\n\nMã xác thực OTP của bạn là: ${otp} (hiệu lực 10 phút).\nThời gian: ${nowStr}\nTrân trọng,\n${restaurantName}`;
    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;background:#f8fafc;color:#1e293b;">
  <div style="max-width:540px;margin:0 auto;background:#fff;border-radius:12px;padding:32px 28px;border:1px solid #e2e8f0;">
    <h2 style="color:#0f172a;margin:0 0 8px;text-align:center;">Khôi Phục Mật Khẩu</h2>
    <p>Xin chào <strong>${escapeHtml(user.name || user.u)}</strong>, mã OTP của bạn là:</p>
    <div style="text-align:center;padding:20px;background:#f1f5f9;border-radius:10px;margin:20px 0;">
      <div style="font-size:36px;font-weight:700;letter-spacing:8px;color:#1d4ed8;font-family:monospace;">${escapeHtml(otp)}</div>
      <div style="font-size:12px;color:#ef4444;margin-top:6px;">Mã hết hạn sau 10 phút</div>
    </div>
    <div style="font-size:12px;color:#94a3b8;text-align:center;">Thời gian: ${escapeHtml(nowStr)} • ${escapeHtml(restaurantName)}</div>
  </div>
</body>
</html>`.trim();

    const hasResend = !!(process.env.RESEND_API_KEY || '').trim();
    if (!hasResend && (!smtp.enabled || !smtp.user || !smtp.pass)) {
      logger.info(`[EmailService] SMTP/API chưa được bật, mô phỏng gửi OTP ${otp} tới email: ${recipient}`);
      return { success: true, simulated: true, recipient };
    }

    try {
      await this.sendMail(smtp, { to: recipient, subject, text, html });
      logger.info(`[EmailService] Đã gửi mã OTP đặt lại mật khẩu tới ${recipient}`);
      return { success: true, simulated: false, recipient };
    } catch (err) {
      logger.error(`[EmailService] Gửi OTP email thất bại: ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  async testSmtpConnection(customConfig = {}, targetEmail = '') {
    const s = db.state || {};
    const cfg = s.cfg || {};
    const current = this.getSmtpConfig();
    const hasResend = !!(process.env.RESEND_API_KEY || '').trim();

    const merged = {
      ...current,
      ...customConfig,
      port: parseInt(customConfig.port || current.port, 10) || 465,
      secure: customConfig.secure !== undefined ? !!customConfig.secure : ((customConfig.port || current.port) == 465)
    };

    const recipient = (targetEmail || merged.adminEmail || cfg.email || merged.user || '').trim();

    if (!hasResend) {
      if (!merged.host) return { success: false, error: 'Vui lòng nhập địa chỉ máy chủ SMTP (VD: smtp.gmail.com).' };
      if (!merged.user) return { success: false, error: 'Vui lòng nhập tài khoản email gửi (VD: nhahang@gmail.com).' };
      if (!merged.pass) return { success: false, error: 'Vui lòng nhập Mật khẩu ứng dụng (App Password) của email gửi.' };
    }
    if (!recipient) {
      return { success: false, error: 'Vui lòng nhập địa chỉ email nhận thư kiểm tra.' };
    }

    const restaurantName = cfg.name || 'Hương Vị Việt';
    const nowStr = this.formatDateTime();
    const viaLabel = hasResend ? 'Resend HTTPS API (Port 443)' : `${merged.host}:${merged.port}`;

    const subject = `🧪 [${restaurantName}] Kiểm tra kết nối gửi Email thành công!`;
    const text = `Xin chào Quản trị viên,\n\nKết nối gửi Email (${viaLabel}) đã hoạt động chính xác lúc ${nowStr}.\n\nTrân trọng,\n${restaurantName}`;
    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;background:#f4f6f8;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:30px;border:1px solid #e2e8f0;">
    <h2 style="color:#166534;margin-top:0;">🎉 Kết Nối Gửi Email Hoàn Toàn Hợp Lệ!</h2>
    <p>Email thử nghiệm đã được gửi thành công qua <strong>${escapeHtml(viaLabel)}</strong>.</p>
    <p>⏰ Thời gian: <strong>${escapeHtml(nowStr)}</strong><br>📬 Hòm thư nhận: <strong>${escapeHtml(recipient)}</strong></p>
  </div>
</body>
</html>`.trim();

    try {
      await this.sendMail(merged, { to: recipient, subject, text, html });
      return {
        success: true,
        message: `Đã gửi email thử nghiệm thành công tới ${recipient} qua ${viaLabel}!`
      };
    } catch (err) {
      return {
        success: false,
        error: `Lỗi gửi email: ${err.message}`
      };
    }
  }
}

module.exports = new EmailService();