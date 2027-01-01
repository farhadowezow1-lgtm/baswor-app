const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  maxHttpBufferSize: 1e7 // Поддержка фото и голосовых до 10 МБ
});

app.use(express.static(path.join(__dirname, 'public')));

// === ГЛАВНЫЙ АККАУНТ ВЛАДЕЛЬЦА (ВЕЧНЫЙ БЕСПЛАТНЫЙ VIP + АДМИНКА) ===
// Впиши сюда свой настоящий Email и номер (или добавляй друзей через Админку в приложении)
const OWNER_EMAILS = [
  "farhad.owezow1@gmail.com",
  "admin@baswor.com"
];

// База в памяти для быстрого теста (на этапе продакшена подключается PostgreSQL/MongoDB)
const users = new Map();       // email -> { email, name, isVip, isOwner, wallpaper, socketId }
const messages = [];           // История общих и личных сообщений
const qrSessions = new Map();  // qrToken -> { desktopSocketId, authorizedUser }

// Смешные турецкие VIP-стикеры (со звуком и анимацией)
const VIP_STICKERS = [
  { id: 'cay', emoji: '🫖', text: 'Çay var içersen! (Чай готов!)', sound: 'bell' },
  { id: 'masallah', emoji: '🧿', text: 'Maşallah Nazar Değmesin!', sound: 'magic' },
  { id: 'yolda', emoji: '🚕', text: '5 dakikaya oradayım (Буду через 5 мин!)', sound: 'horn' },
  { id: 'patron', emoji: '👑', text: 'Patron konuştu! (Босс сказал!)', sound: 'fanfare' },
  { id: 'para', emoji: '💸', text: 'Dolar yine uçtu! (Доллар опять улетел!)', sound: 'pop' },
  { id: 'afiyet', emoji: '🥙', text: 'Afiyet Olsun Paşam!', sound: 'bell' }
];

io.on('connection', (socket) => {
  // 1. Регистрация / Вход по Email (или восстановление сессии с ПК)
  socket.on('login_email', ({ email, name }) => {
    if (!email) return;
    const cleanEmail = email.trim().toLowerCase();
    
    let user = users.get(cleanEmail);
    const isOwner = OWNER_EMAILS.includes(cleanEmail);

    if (!user) {
      user = {
        email: cleanEmail,
        name: name || cleanEmail.split('@')[0],
        isVip: isOwner, // Владелец сразу получает вечный VIP
        isOwner: isOwner,
        wallpaper: 'ottoman',
        socketId: socket.id
      };
      users.set(cleanEmail, user);
    } else {
      user.socketId = socket.id;
      if (isOwner) {
        user.isVip = true;
        user.isOwner = true;
      }
    }

    socket.userEmail = cleanEmail;
    socket.emit('login_success', {
      user,
      stickers: VIP_STICKERS,
      history: messages.slice(-50),
      onlineUsers: Array.from(users.values()).map(u => ({
        email: u.email,
        name: u.name,
        isVip: u.isVip,
        isOwner: u.isOwner
      }))
    });

    io.emit('users_update', Array.from(users.values()).map(u => ({
      email: u.email,
      name: u.name,
      isVip: u.isVip,
      isOwner: u.isOwner
    })));
  });

  // 2. Генерация QR-токена для входа с компьютера (как WhatsApp Web)
  socket.on('request_qr', () => {
    const qrToken = 'BASWOR-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    qrSessions.set(qrToken, { desktopSocketId: socket.id });
    socket.emit('qr_generated', { qrToken });
  });

  // 3. Подтверждение QR-кода с телефона -> Мгновенный вход на компьютере
  socket.on('approve_qr', ({ qrToken }) => {
    const session = qrSessions.get(qrToken.trim().toUpperCase());
    const phoneUser = users.get(socket.userEmail);

    if (session && phoneUser) {
      io.to(session.desktopSocketId).emit('qr_authorized', {
        email: phoneUser.email,
        name: phoneUser.name
      });
      socket.emit('system_toast', '✅ Компьютер успешно подключён!');
      qrSessions.delete(qrToken);
    } else {
      socket.emit('system_toast', '❌ Неверный или устаревший QR-код');
    }
  });

  // 4. Мгновенная отправка сообщений и VIP-стикеров
  socket.on('send_message', (data) => {
    const sender = users.get(socket.userEmail);
    if (!sender) return;

    // Проверка прав на VIP-стикеры
    if (data.type === 'sticker' && !sender.isVip) {
      socket.emit('system_toast', '👑 Звуковые стикеры доступны только в VIP-версии!');
      return;
    }

    const msg = {
      id: Date.now() + '-' + Math.random().toString(36).substr(2, 4),
      senderEmail: sender.email,
      senderName: sender.name,
      isVip: sender.isVip,
      isOwner: sender.isOwner,
      type: data.type || 'text', // text | sticker | voice
      text: data.text,
      sticker: data.sticker || null,
      time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    };

    messages.push(msg);
    if (messages.length > 200) messages.shift();

    io.emit('new_message', msg);
  });

  // 5. АДМИН-ПАНЕЛЬ ВЛАДЕЛЬЦА: Выдать или забрать бесплатный VIP по Email
  socket.on('admin_toggle_vip', ({ targetEmail }) => {
    const admin = users.get(socket.userEmail);
    if (!admin || !admin.isOwner) return;

    const cleanTarget = targetEmail.trim().toLowerCase();
    let targetUser = users.get(cleanTarget);

    if (!targetUser) {
      // Если друг ещё не зашёл, заранее создаём ему VIP-бронь
      targetUser = {
        email: cleanTarget,
        name: cleanTarget.split('@')[0],
        isVip: true,
        isOwner: false,
        wallpaper: 'ottoman'
      };
      users.set(cleanTarget, targetUser);
    } else {
      targetUser.isVip = !targetUser.isVip;
    }

    socket.emit('system_toast', `👑 Статус VIP для ${cleanTarget}: ${targetUser.isVip ? 'ВКЛЮЧЁН' : 'ВЫКЛЮЧЕН'}`);
    
    // Уведомляем самого пользователя, если он онлайн
    if (targetUser.socketId) {
      io.to(targetUser.socketId).emit('vip_status_changed', { isVip: targetUser.isVip });
    }
    io.emit('users_update', Array.from(users.values()));
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 BASWOR ZÜMRÜT запущен на порту ${PORT}`);
});

