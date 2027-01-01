const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" }, maxHttpBufferSize: 1e7 });

app.use(express.static(path.join(__dirname, 'public')));

// === ГЛАВНЫЕ АККАУНТЫ ВЛАДЕЛЬЦА ===
const OWNER_EMAILS = ["ferhat@baswor.tr", "admin@baswor.com"];

const users = new Map();
const privateChats = new Map();
const qrSessions = new Map();
const foodOrders = [];

const VIP_STICKERS = [
  { id: 'cay', emoji: '🫖', text: 'Çay var içersen! (Чай готов!)' },
  { id: 'masallah', emoji: '🧿', text: 'Maşallah Nazar Değmesin!' },
  { id: 'yolda', emoji: '🚕', text: '5 dakikaya oradayım!' },
  { id: 'patron', emoji: '👑', text: 'Patron konuştu!' },
  { id: 'afiyet', emoji: '🥙', text: 'Afiyet Olsun Paşam!' },
  { id: 'tamam', emoji: '👌', text: 'Tamamdır, hallederiz!' }
];

function getRoomId(emailA, emailB) {
  return [emailA.toLowerCase(), emailB.toLowerCase()].sort().join('__');
}

io.on('connection', (socket) => {
  socket.on('login_email', ({ email, name }) => {
    if (!email) return;
    const cleanEmail = email.trim().toLowerCase();
    const isOwner = OWNER_EMAILS.includes(cleanEmail);
    let user = users.get(cleanEmail);

    if (!user) {
      user = {
        email: cleanEmail,
        name: name || cleanEmail.split('@')[0],
        username: '@' + cleanEmail.split('@')[0].replace(/[^a-z0-9]/g, ''),
        isVip: isOwner,
        isOwner: isOwner,
        secretPin: '1234',
        hiddenPeers: [],
        bizProfile: {
          bizName: '',
          category: '',
          address: '',
          hours: '',
          iban: '',
          taxNo: '',
          contractSigned: false,
          adBalance: 0,
          catalog: [],
          quickReplies: []
        },
        socketId: socket.id
      };
      users.set(cleanEmail, user);
    } else {
      user.socketId = socket.id;
      if (isOwner) { user.isVip = true; user.isOwner = true; }
    }

    socket.userEmail = cleanEmail;
    socket.emit('login_success', {
      user,
      stickers: VIP_STICKERS,
      contacts: getContactsList(cleanEmail),
      partners: getPartnersList(),
      orders: foodOrders
    });

    io.emit('contacts_refresh');
  });

  function getContactsList(myEmail) {
    const list = [];
    for (const [email, u] of users.entries()) {
      if (email === myEmail) continue;
      const room = getRoomId(myEmail, email);
      const history = privateChats.get(room) || [];
      const lastMsg = history[history.length - 1] || null;
      list.push({
        email: u.email,
        name: u.name,
        username: u.username,
        isVip: u.isVip,
        isOwner: u.isOwner,
        online: Boolean(u.socketId),
        bizProfile: u.bizProfile,
        lastText: lastMsg ? (lastMsg.type === 'sticker' ? lastMsg.sticker.emoji + ' Стикер' : lastMsg.text) : 'Нажмите для приватного чата',
        lastTime: lastMsg ? lastMsg.time : ''
      });
    }
    return list;
  }

  function getPartnersList() {
    const list = [];
    for (const u of users.values()) {
      if (u.bizProfile && u.bizProfile.contractSigned) {
        list.push({
          email: u.email,
          bizName: u.bizProfile.bizName || u.name,
          category: u.bizProfile.category,
          address: u.bizProfile.address,
          hours: u.bizProfile.hours,
          catalog: u.bizProfile.catalog || []
        });
      }
    }
    return list;
  }

  socket.on('get_contacts', () => {
    if (socket.userEmail) {
      socket.emit('contacts_list', { contacts: getContactsList(socket.userEmail), partners: getPartnersList() });
    }
  });

  socket.on('open_private_chat', ({ peerEmail }) => {
    if (!socket.userEmail || !peerEmail) return;
    const room = getRoomId(socket.userEmail, peerEmail);
    socket.emit('private_history', { peerEmail, history: privateChats.get(room) || [] });
  });

  socket.on('send_private_msg', ({ toEmail, type, text, sticker, selfDestruct }) => {
    const sender = users.get(socket.userEmail);
    if (!sender || !toEmail) return;
    const targetEmail = toEmail.trim().toLowerCase();

    if (type === 'sticker' && !sender.isVip) {
      return socket.emit('system_toast', '👑 Стикеры доступны только в VIP!');
    }

    const room = getRoomId(sender.email, targetEmail);
    if (!privateChats.has(room)) privateChats.set(room, []);

    const msg = {
      id: Date.now() + '-' + Math.random().toString(36).substr(2, 4),
      fromEmail: sender.email,
      fromName: sender.name,
      toEmail: targetEmail,
      isVip: sender.isVip,
      isOwner: sender.isOwner,
      type: type || 'text',
      text: text || '',
      sticker: sticker || null,
      selfDestruct: Boolean(selfDestruct),
      time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    };

    privateChats.get(room).push(msg);

    if (msg.selfDestruct) {
      setTimeout(() => {
        const arr = privateChats.get(room);
        if (arr) {
          const idx = arr.findIndex(m => m.id === msg.id);
          if (idx !== -1) arr.splice(idx, 1);
        }
        io.emit('delete_msg', { msgId: msg.id });
      }, 15000);
    }

    socket.emit('new_private_msg', msg);
    const recipient = users.get(targetEmail);
    if (recipient && recipient.socketId) {
      io.to(recipient.socketId).emit('new_private_msg', msg);
    }
    io.emit('contacts_refresh');
  });

  socket.on('toggle_hide_chat', ({ peerEmail }) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    const idx = me.hiddenPeers.indexOf(peerEmail);
    if (idx === -1) me.hiddenPeers.push(peerEmail);
    else me.hiddenPeers.splice(idx, 1);
    socket.emit('user_updated', me);
  });

  // Самостоятельная регистрация партнёра, подпись договора и сохранение профиля
  socket.on('save_biz_profile', (bizData) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    me.bizProfile = { ...me.bizProfile, ...bizData };
    socket.emit('user_updated', me);
    socket.emit('system_toast', '✅ Анкета и договор сохранены!');
    io.emit('contacts_refresh');
  });

  // Добавление своего товара / услуги в каталог
  socket.on('add_catalog_item', ({ title, price }) => {
    const me = users.get(socket.userEmail);
    if (!me || !title || !price) return;
    me.bizProfile.catalog.push({ id: 'item-' + Date.now(), title, price });
    socket.emit('user_updated', me);
    socket.emit('system_toast', '✅ Позиция добавлена в ваш каталог!');
    io.emit('contacts_refresh');
  });

  // Пополнение рекламного баланса (как Trendyol Ads)
  socket.on('topup_ad_balance', ({ amount }) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    me.bizProfile.adBalance = (me.bizProfile.adBalance || 0) + Number(amount || 0);
    socket.emit('user_updated', me);
    socket.emit('system_toast', `💳 Рекламный баланс пополнен на ${amount} ₺`);
  });

  socket.on('create_food_order', ({ item, price, vendor }) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    const order = {
      id: 'ORD-' + Math.floor(1000 + Math.random() * 9000),
      customer: me.name,
      vendor: vendor || 'Партнёр BASWOR',
      item,
      price,
      status: 'Hazırlanıyor'
    };
    foodOrders.unshift(order);
    io.emit('orders_updated', foodOrders);
  });

  socket.on('update_order_status', ({ orderId, status }) => {
    const ord = foodOrders.find(o => o.id === orderId);
    if (ord) { ord.status = status; io.emit('orders_updated', foodOrders); }
  });

  socket.on('request_qr', () => {
    const qrToken = 'BASWOR-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    qrSessions.set(qrToken, { desktopSocketId: socket.id });
    socket.emit('qr_generated', { qrToken });
  });

  socket.on('approve_qr', ({ qrToken }) => {
    const session = qrSessions.get(qrToken.trim().toUpperCase());
    const phoneUser = users.get(socket.userEmail);
    if (session && phoneUser) {
      io.to(session.desktopSocketId).emit('qr_authorized', { email: phoneUser.email, name: phoneUser.name });
      socket.emit('system_toast', '✅ ПК подключён!');
      qrSessions.delete(qrToken);
    } else {
      socket.emit('system_toast', '❌ Неверный код');
    }
  });

  socket.on('admin_toggle_vip', ({ targetEmail }) => {
    const admin = users.get(socket.userEmail);
    if (!admin || !admin.isOwner) return;
    const cleanTarget = targetEmail.trim().toLowerCase();
    let target = users.get(cleanTarget);
    if (!target) {
      target = { email: cleanTarget, name: cleanTarget.split('@')[0], username: '@' + cleanTarget.split('@')[0], isVip: true, isOwner: false, secretPin: '1234', hiddenPeers: [], bizProfile: { bizName: '', category: '', address: '', hours: '', iban: '', taxNo: '', contractSigned: false, adBalance: 0, catalog: [], quickReplies: [] } };
      users.set(cleanTarget, target);
    } else {
      target.isVip = !target.isVip;
    }
    socket.emit('system_toast', `👑 VIP для ${cleanTarget}: ${target.isVip ? 'ВКЛ' : 'ВЫКЛ'}`);
    if (target.socketId) io.to(target.socketId).emit('user_updated', target);
    io.emit('contacts_refresh');
  });

  socket.on('disconnect', () => {
    if (socket.userEmail && users.has(socket.userEmail)) {
      users.get(socket.userEmail).socketId = null;
      io.emit('contacts_refresh');
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`💎 BASWOR ZÜMRÜT Partner Engine запущен на порту ${PORT}`));
