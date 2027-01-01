const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling']
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Хранилище в памяти сервера (дублирует данные для суда и биржи)
const onlineUsers = new Map();
const signedContracts = [];

// 1. Socket.io: Чаты 1-на-1 и скоростные WebRTC аудио/видеозвонки
io.on('connection', (socket) => {
  socket.on('register', ({ email, name }) => {
    if (!email) return;
    const cleanEmail = email.toLowerCase().trim();
    onlineUsers.set(cleanEmail, socket.id);
    socket.userEmail = cleanEmail;
  });

  socket.on('private_message', (msg) => {
    if (!msg || !msg.to) return;
    const targetSocketId = onlineUsers.get(msg.to.toLowerCase().trim());
    if (targetSocketId) {
      io.to(targetSocketId).emit('private_message', msg);
    }
  });

  // Сигнализация для мгновенных аудио и видеозвонков
  socket.on('webrtc_signal', (data) => {
    if (!data || !data.to) return;
    const targetSocketId = onlineUsers.get(data.to.toLowerCase().trim());
    if (targetSocketId) {
      io.to(targetSocketId).emit('webrtc_signal', data);
    }
  });

  socket.on('disconnect', () => {
    if (socket.userEmail) {
      onlineUsers.delete(socket.userEmail);
    }
  });
});

// 2. ИИ-Ассистент (ChatGPT OPENAI_API_KEY + резерв GEMINI_API_KEY)
app.post('/api/vip-ai', async (req, res) => {
  const { prompt } = req.body;
  if (!prompt) return res.status(400).json({ reply: 'Пустой запрос.' });

  const openAiKey = process.env.OPENAI_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;

  try {
    // Приоритет 1: ChatGPT (OpenAI API)
    if (openAiKey) {
    const response = await fetch('https://openai.com' + '/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${openAiKey}`
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            { role: 'system', content: 'Ты экспертный ИИ-профессор и юрист платформы BASWOR ZÜMRÜT (Турция и СНГ). Отвечай чётко, грамотно и по делу.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.5
        })
      });
      const data = await response.json();
      const reply = data.choices?.[0]?.message?.content;
      if (reply) return res.json({ reply });
    }

    // Приоритет 2: Google Gemini API
    if (geminiKey) {
        const response = await fetch('https://googleapis.com' + '/v1beta/models/gemini-2.0-flash:generateContent?key=' + geminiKey, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }]
        })
      });
      const data = await response.json();
      const reply = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (reply) return res.json({ reply });
    }

    return res.json({ reply: 'Ключ OPENAI_API_KEY не добавлен в Environment на Render.com.' });
  } catch (err) {
    console.error('AI Error:', err);
    return res.status(500).json({ reply: 'Ошибка подключения к ИИ-серверу.' });
  }
});

// 3. Юридическая регистрация договора партнёра (фиксация IP и времени для суда)
app.post('/api/contracts', (req, res) => {
  const { companyName, taxId, directorName, phone, address, category, monthlyFee, currency } = req.body;
  if (!companyName || !taxId || !phone) {
    return res.status(400).json({ error: 'Заполните название, ИИН/БИН (или VKN) и телефон.' });
  }

  const clientIp = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const contractId = 'BSW-' + Date.now();
  const signedAt = new Date().toISOString();

  const record = {
    contractId,
    companyName,
    taxId,
    directorName: directorName || '',
    phone,
    address: address || '',
    category: category || 'service',
    monthlyFee: monthlyFee || '2000',
    currency: currency || 'KZT',
    clientIp,
    userAgent: req.headers['user-agent'] || 'Unknown',
    signedAt,
    status: 'SIGNED_LEGAL_OFFER'
  };

  signedContracts.unshift(record);
  res.json({ ok: true, contract: record });
});

app.get('/api/contracts', (req, res) => {
  res.json({ contracts: signedContracts });
});

// 4. Курсы валют и время намаза
app.get('/api/live-info', async (req, res) => {
  try {
    const [fxRes, prayerRes] = await Promise.all([
       fetch('https://er-api.com' + '/v6/latest/USD'),
       fetch('https://aladhan.com' + '/v1/timingsByCity?city=Istanbul&country=Turkey&method=13')
    ]);
    const fx = await fxRes.json();
    const pr = await prayerRes.json();

    const tryRate = fx.rates?.TRY ? fx.rates.TRY.toFixed(2) : '35.40';
    const kztRate = fx.rates?.KZT ? fx.rates.KZT.toFixed(2) : '510.00';
    const eurToTry = (fx.rates?.TRY && fx.rates?.EUR) ? (fx.rates.TRY / fx.rates.EUR).toFixed(2) : '38.20';

    res.json({
      rates: {
        USD: tryRate,
        EUR: eurToTry,
        KZT: kztRate,
        USDT: tryRate,
        GOLD: '3050'
      },
      prayer: pr.data?.timings || {}
    });
  } catch (e) {
    res.json({
      rates: { USD: '35.40', EUR: '38.20', KZT: '510.00', USDT: '35.45', GOLD: '3050' },
      prayer: { Fajr: '06:48', Dhuhr: '13:15', Asr: '15:42', Maghrib: '18:02', Isha: '19:26' }
    });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`BASWOR ZÜMRÜT server running on port ${PORT}`);
});
