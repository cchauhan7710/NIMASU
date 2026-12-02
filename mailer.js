const tls = require('tls');
const fs = require('fs');
const path = require('path');

const OUTBOX_FILE = path.join(__dirname, 'data', 'emails-outbox.json');

function logToOutbox(entry) {
  let outbox = [];
  try {
    if (fs.existsSync(OUTBOX_FILE)) {
      outbox = JSON.parse(fs.readFileSync(OUTBOX_FILE, 'utf8'));
    }
  } catch {
    outbox = [];
  }
  outbox.unshift({ ...entry, loggedAt: new Date().toISOString() });
  fs.writeFileSync(OUTBOX_FILE, JSON.stringify(outbox.slice(0, 100), null, 2), 'utf8');
}

function smtpSendTls({ host, port, user, pass, to, subject, text }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port: Number(port) || 465, rejectUnauthorized: true });
    let buffer = '';
    let step = 0;

    const sendLine = (line) => socket.write(`${line}\r\n`);

    const commands = [
      () => sendLine(`EHLO localhost`),
      () => sendLine(`AUTH LOGIN`),
      () => sendLine(Buffer.from(user).toString('base64')),
      () => sendLine(Buffer.from(pass).toString('base64')),
      () => sendLine(`MAIL FROM:<${user}>`),
      () => sendLine(`RCPT TO:<${to}>`),
      () => sendLine(`DATA`),
      () => {
        const msg = [
          `From: "NIMASU Store" <${user}>`,
          `To: <${to}>`,
          `Subject: ${subject}`,
          `Content-Type: text/plain; charset=utf-8`,
          '',
          text,
          '.'
        ].join('\r\n');
        socket.write(`${msg}\r\n`);
      },
      () => sendLine('QUIT')
    ];

    socket.setTimeout(12000, () => {
      socket.destroy();
      reject(new Error('SMTP connection timed out'));
    });

    socket.on('error', (err) => reject(err));

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line) continue;
        // Multi-line SMTP response ends when 4th char is space
        if (line.length >= 4 && line[3] === '-') continue;
        const code = parseInt(line.slice(0, 3), 10);
        if (Number.isNaN(code) || code >= 400) {
          socket.destroy();
          return reject(new Error(`SMTP error: ${line}`));
        }
        if (step < commands.length) {
          commands[step++]();
        } else {
          socket.end();
          resolve(true);
        }
      }
    });
  });
}

async function sendNotificationEmail({ settings, subject, text }) {
  const to = String(process.env.ADMIN_EMAIL || settings.adminEmail || '').trim();
  const host = String(process.env.SMTP_HOST || settings.smtpHost || 'smtp.gmail.com').trim();
  const port = Number(process.env.SMTP_PORT || settings.smtpPort || 465);
  const user = String(process.env.SMTP_USER || settings.smtpUser || to).trim();
  const pass = String(process.env.SMTP_PASS || settings.smtpPass || '').trim();

  if (!to || !user || !pass) {
    logToOutbox({ to: to || 'not-configured', subject, text, status: 'logged-only (SMTP not configured)' });
    return { sent: false, logged: true, reason: 'SMTP credentials not configured yet' };
  }

  try {
    await smtpSendTls({ host, port, user, pass, to, subject, text });
    logToOutbox({ to, subject, text, status: 'sent' });
    return { sent: true, logged: true };
  } catch (err) {
    logToOutbox({ to, subject, text, status: `failed: ${err.message}` });
    return { sent: false, logged: true, reason: err.message };
  }
}

module.exports = { sendNotificationEmail };

