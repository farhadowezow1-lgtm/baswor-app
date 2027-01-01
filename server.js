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
