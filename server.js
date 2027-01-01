const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" }, maxHttpBufferSize: 1e7 });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

const OWNER_EMAILS = ["ferhat@baswor.tr", "admin@baswor.com"];
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

const users = new Map();
const privateChats = new Map();
const qrSessions = new Map();
const foodOrders = new Array();
const taxiRides = new Array();
const mahalleAds = new Array();

const VIP_STICKERS = [
  { id: 'cay', emoji: '🫖', text: 'Çay var içersen!' },
  { id: 'masallah', emoji: '🧿', text: 'Maşallah Nazar Değmesin!' },
  { id: 'yolda', emoji: '🚕', text: '5 dakikaya oradayım!' },
  { id: 'patron', emoji: '👑', text: 'Patron konuştu!' },
  { id: 'afiyet', emoji: '🥙', text: 'Afiyet Olsun!' },
  { id: 'tamam', emoji: '👌', text: 'Tamamdır!' }
];

function getRoomId(a, b) {
  return [a.toLowerCase(), b.toLowerCase()].sort().join('__');
}

async function askRealAI(systemPrompt, userPrompt) {
  if (!GEMINI_API_KEY) {
    return "⚠️ Добавьте ключ GEMINI_API_KEY в Render -> Environment Variables.";
  }
  try {
    const url = "https://googleapis.com" + GEMINI_API_KEY;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: systemPrompt + "\n\n" + userPrompt }] }] })
    });
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || "Нет ответа от ИИ.";
  } catch (e) {
    return "Ошибка ИИ: " + e.message;
  }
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
        hiddenPeers: new Array(),
        bizProfile: { bizName: '', category: '', address: '', hours: '', iban: '', taxNo: '', contractSigned: false, adBalance: 0, catalog: new Array() },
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
      orders: foodOrders,
      rides: taxiRides,
      ads: mahalleAds
    });
    io.emit('contacts_refresh');
  });

  function getContactsList(myEmail) {
    const list = new Array();
    for (const [email, u] of users.entries()) {
      if (email === myEmail) continue;
      const history = privateChats.get(getRoomId(myEmail, email)) || new Array();
      const last = history[history.length - 1] || null;
      list.push({
        email: u.email, name: u.name, username: u.username, isVip: u.isVip, isOwner: u.isOwner,
        online: Boolean(u.socketId), bizProfile: u.bizProfile,
        lastText: last ? (last.type === 'sticker' ? last.sticker.emoji : last.text) : '...',
        lastTime: last ? last.time : ''
      });
    }
    return list;
  }
  function getPartnersList() {
    const list = new Array();
    for (const u of users.values()) {
      if (u.bizProfile && u.bizProfile.contractSigned) {
        list.push({
          email: u.email, bizName: u.bizProfile.bizName || u.name, category: u.bizProfile.category,
          address: u.bizProfile.address, hours: u.bizProfile.hours, catalog: u.bizProfile.catalog || new Array()
        });
      }
    }
    return list;
  }

  socket.on('get_contacts', () => {
    if (socket.userEmail) socket.emit('contacts_list', { contacts: getContactsList(socket.userEmail), partners: getPartnersList() });
  });

  socket.on('open_private_chat', ({ peerEmail }) => {
    if (socket.userEmail && peerEmail) {
      socket.emit('private_history', { peerEmail, history: privateChats.get(getRoomId(socket.userEmail, peerEmail)) || new Array() });
    }
  });

  socket.on('send_private_msg', ({ toEmail, type, text, sticker, selfDestruct }) => {
    const sender = users.get(socket.userEmail);
    if (!sender || !toEmail) return;
    const targetEmail = toEmail.trim().toLowerCase();
    if (type === 'sticker' && !sender.isVip) return socket.emit('system_toast', '👑 VIP Only!');

    const room = getRoomId(sender.email, targetEmail);
    if (!privateChats.has(room)) privateChats.set(room, new Array());
    const msg = {
      id: Date.now() + '-' + Math.random().toString(36).substr(2, 4),
      fromEmail: sender.email, fromName: sender.name, toEmail: targetEmail,
      type: type || 'text', text: text || '', sticker: sticker || null,
      selfDestruct: Boolean(selfDestruct),
      time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    };
    privateChats.get(room).push(msg);

    if (msg.selfDestruct) {
      setTimeout(() => {
        const arr = privateChats.get(room);
        if (arr) { const i = arr.findIndex(m => m.id === msg.id); if (i !== -1) arr.splice(i, 1); }
        io.emit('delete_msg', { msgId: msg.id });
      }, 15000);
    }
    socket.emit('new_private_msg', msg);
    const rec = users.get(targetEmail);
    if (rec && rec.socketId) io.to(rec.socketId).emit('new_private_msg', msg);
    io.emit('contacts_refresh');
  });

  socket.on('ask_akademi_ai', async ({ city, school, major, question }) => {
    const me = users.get(socket.userEmail);
    if (!me || !me.isVip) return socket.emit('akademi_reply', { answer: '👑 VIP Only!' });
    const sys = `Ты профессор в Турции (Akademi VIP). Город: ${city}. Учебное заведение: ${school}. Направление: ${major}. Отвечай подробно на языке вопроса.`;
    const answer = await askRealAI(sys, question);
    socket.emit('akademi_reply', { answer });
  });

  socket.on('ask_doc_ai', async ({ docType, details }) => {
    const me = users.get(socket.userEmail);
    if (!me || !me.isVip) return socket.emit('doc_reply', { answer: '👑 VIP Only!' });
    const sys = `Ты юрист в Турции. Составь официальный документ (${docType}) на турецком языке с пояснением.`;
    const answer = await askRealAI(sys, details);
    socket.emit('doc_reply', { answer });
  });

  socket.on('toggle_hide_chat', ({ peerEmail }) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    const i = me.hiddenPeers.indexOf(peerEmail);
    if (i === -1) me.hiddenPeers.push(peerEmail); else me.hiddenPeers.splice(i, 1);
    socket.emit('user_updated', me);
  });

  socket.on('save_biz_profile', (bizData) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    me.bizProfile = { ...me.bizProfile, ...bizData };
    socket.emit('user_updated', me);
    socket.emit('system_toast', '✅ OK!');
    io.emit('contacts_refresh');
  });

  socket.on('add_catalog_item', ({ title, price }) => {
    const me = users.get(socket.userEmail);
    if (!me || !title || !price) return;
    me.bizProfile.catalog.push({ id: 'item-' + Date.now(), title, price });
    socket.emit('user_updated', me);
    socket.emit('system_toast', '✅ OK!');
    io.emit('contacts_refresh');
  });

  socket.on('request_taxi_ride', ({ fromAddr, toAddr, coords }) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    taxiRides.unshift({
      id: 'TAXI-' + Math.floor(1000 + Math.random() * 9000),
      passengerName: me.name, passengerEmail: me.email,
      fromAddr, toAddr, coords: coords || '',
      status: 'Ищем водителя...', driverName: '', driverEmail: ''
    });
    io.emit('rides_updated', taxiRides);
  });

  socket.on('accept_taxi_ride', ({ rideId }) => {
    const driver = users.get(socket.userEmail);
    const ride = taxiRides.find(r => r.id === rideId);
    if (driver && ride && !ride.driverEmail) {
      ride.status = 'Водитель выехал 🚕';
      ride.driverName = driver.name;
      ride.driverEmail = driver.email;
      io.emit('rides_updated', taxiRides);
    }
  });

  socket.on('create_food_order', ({ item, price, vendor, konum }) => {
    const me = users.get(socket.userEmail);
    if (!me) return;
    foodOrders.unshift({
      id: 'ORD-' + Math.floor(1000 + Math.random() * 9000),
      customer: me.name, vendor, item, price, konum: konum || '', status: 'Hazırlanıyor'
    });
    io.emit('orders_updated', foodOrders);
  });

  socket.on('update_order_status', ({ orderId, status }) => {
    const o = foodOrders.find(x => x.id === orderId);
    if (o) { o.status = status; io.emit('orders_updated', foodOrders); }
  });

  socket.on('post_mahalle_ad', ({ category, title, price, district }) => {
    const me = users.get(socket.userEmail);
    if (!me || !title) return;
    mahalleAds.unshift({
      id: 'AD-' + Date.now(), authorName: me.name, authorEmail: me.email,
      category, title, price, district, time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    });
    io.emit('ads_updated', mahalleAds);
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
    }
  });

  socket.on('admin_toggle_vip', ({ targetEmail }) => {
    const admin = users.get(socket.userEmail);
    if (!admin || !admin.isOwner) return;
    const clean = targetEmail.trim().toLowerCase();
    let t = users.get(clean);
    if (!t) {
      t = { email: clean, name: clean.split('@')[0], username: '@' + clean.split('@')[0], isVip: true, isOwner: false, secretPin: '1234', hiddenPeers: new Array(), bizProfile: { bizName: '', category: '', address: '', hours: '', iban: '', taxNo: '', contractSigned: false, adBalance: 0, catalog: new Array() } };
      users.set(clean, t);
    } else t.isVip = !t.isVip;
    socket.emit('system_toast', `👑 VIP: ${clean} -> ${t.isVip ? 'ON' : 'OFF'}`);
    if (t.socketId) io.to(t.socketId).emit('user_updated', t);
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
server.listen(PORT, () => console.log(`BASWOR running on ${PORT}`));
