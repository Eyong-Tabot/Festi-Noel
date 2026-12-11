require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const path = require('path');
const QRCode = require('qrcode'); 

const app = express();
const PORT = process.env.PORT || 5000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const NOTCHPAY_PUBLIC_KEY = process.env.NOTCHPAY_SECRET_KEY; 

// ⚠️ OFFLINE MODE: Set to 'true' to bypass Notch Pay for manual registrations.
// Set to 'false' when you want people to pay online again.
const OFFLINE_MODE = true; 

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ============================================================
   DATABASE MODELS
   ============================================================ */

const ticketSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    price: { type: Number, required: true, min: 0 },
    ageRange: { type: String, default: '' },
    iconBase64: { type: String, default: '' },
    perks: [{ type: String }],
    featured: { type: Boolean, default: false },
    badge: { type: String, default: '' },
    available: { type: Boolean, default: true },
    stock: { type: Number, default: 1000 }
  },
  { timestamps: true }
);
const Ticket = mongoose.model('Ticket', ticketSchema);

const orderItemSchema = new mongoose.Schema(
  {
    ticketId: { type: mongoose.Schema.Types.ObjectId, ref: 'Ticket', required: true },
    quantity: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true }
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    customer: {
      name: { type: String, required: true, trim: true },
      email: { type: String, default: 'client@festinoel.com' },
      phone: { type: String, required: true, trim: true }
    },
    items: [orderItemSchema],
    total: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'cancelled'],
      default: 'pending'
    },
    orderCode: { type: String, unique: true, required: true },
    scannedTickets: { type: [String], default: [] } 
  },
  { timestamps: true }
);
const Order = mongoose.model('Order', orderSchema);

/* ============================================================
   HELPERS
   ============================================================ */

function formatPhoneNumber(phone) {
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('237')) return '+' + cleaned;
  if (cleaned.length === 9) return '+237' + cleaned;
  return '+' + cleaned;
}

function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) return res.status(503).json({ message: 'Admin not configured.' });
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (token !== ADMIN_TOKEN) return res.status(401).json({ message: 'Unauthorized' });
  next();
}

function monogram(letter, fg = '#0b3d2e', bg = '#efe9df') {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 48 48'>` +
    `<rect width='48' height='48' fill='${bg}'/>` +
    `<text x='50%' y='50%' dominant-baseline='central' text-anchor='middle' ` +
    `font-family='Georgia, serif' font-size='22' font-weight='700' fill='${fg}'>${letter}</text>` +
    `</svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

function buildDemoTickets() {
  return [
    {
      name: 'Single',
      description: 'Parfait pour venir profiter de toute la soirée.',
      price: 2000,
      ageRange: '1 Personne',
      perks: ['Accès à toutes les activités', 'Musique & Jeux', 'Soirée Cinéma'],
      iconBase64: monogram('S')
    },
    {
      name: 'Pack 5 Personnes',
      description: 'Venez en famille ou entre amis et économisez 1000 F.',
      price: 9000,
      ageRange: '5 Personnes',
      perks: ['5 entrées incluses', 'Barbecue & Feu de camp', 'Économisez 1000 F'],
      featured: true,
      badge: 'Le plus populaire',
      iconBase64: monogram('P', '#8e2c20', '#f5e6dc')
    }
  ];
}

/* ============================================================
   PUBLIC API
   ============================================================ */

app.get('/api/tickets', async (req, res) => {
  try {
    const tickets = await Ticket.find({ available: true }).sort({ price: 1 });
    res.json(tickets);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

app.post('/api/orders', async (req, res) => {
  try {
    const { customer, items } = req.body;
    if (!customer?.name || !customer?.phone) {
      return res.status(400).json({ message: 'Nom et numéro de téléphone requis' });
    }
    if (!items || !items.length) {
      return res.status(400).json({ message: 'Cart is empty' });
    }
    
    customer.phone = formatPhoneNumber(customer.phone);

    let total = 0;
    const validatedItems = [];
    for (const item of items) {
      const ticket = await Ticket.findById(item.ticketId);
      if (!ticket || !ticket.available) return res.status(400).json({ message: `Ticket unavailable` });
      if (item.quantity < 1) return res.status(400).json({ message: 'Quantity must be at least 1' });
      total += ticket.price * item.quantity;
      validatedItems.push({ ticketId: ticket._id, quantity: item.quantity, price: ticket.price });
    }
    const orderCode = 'FESTI-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    
    // Automatically set to 'confirmed' if OFFLINE_MODE is true
    const initialStatus = OFFLINE_MODE ? 'confirmed' : 'pending';
    
    const order = new Order({ customer, items: validatedItems, total, orderCode, status: initialStatus });
    await order.save();
    res.status(201).json({ message: 'Order confirmed', order });
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

app.get('/api/orders/phone/:phone', async (req, res) => {
  try {
    const phone = formatPhoneNumber(req.params.phone);
    const orders = await Order.find({ 'customer.phone': phone })
      .sort({ createdAt: -1 })
      .populate('items.ticketId', 'name price');
    res.json(orders);
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

/* ============================================================
   NOTCH PAY PAYMENT ROUTES
   ============================================================ */

app.post('/api/payments/initialize', async (req, res) => {
  try {
    // If offline mode, we don't initialize Notch Pay
    if (OFFLINE_MODE) {
      return res.json({ paymentUrl: null });
    }

    const { orderCode } = req.body;
    const order = await Order.findOne({ orderCode });
    if (!order) return res.status(404).json({ message: 'Order not found' });

    const response = await fetch('https://api.notchpay.co/payments', {
      method: 'POST',
      headers: {
        'Authorization': NOTCHPAY_PUBLIC_KEY, 
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: order.total,
        currency: 'XAF',
        customer: { name: order.customer.name, email: order.customer.email, phone: order.customer.phone },
        description: `Billet Festi Noël - ${order.orderCode}`,
        reference: order.orderCode,
        callback: 'https://festi-noel.onrender.com/payment/success'
      })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Erreur Notch Pay');
    res.json({ paymentUrl: data.authorization_url });
  } catch (err) {
    console.error('Payment Initialization Error:', err.message);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

app.get('/payment/success', async (req, res) => {
  try {
    const orderCode = req.query.trxref; 
    const notchReference = req.query.reference; 
    const statusParam = req.query.status;

    if (!orderCode) return res.status(400).send('Code de commande manquant.');

    // If offline mode, skip the Notch Pay verification
    if (!OFFLINE_MODE) {
      if (statusParam === 'canceled' || statusParam === 'failed') {
        return res.status(400).send(`<html><body style="font-family:sans-serif;text-align:center;padding:50px;"><h2 style="color:#b23a2c;">Paiement non abouti</h2><p>La transaction a été annulée ou a échoué. Aucun billet n'a été généré.</p><a href="/" style="display:inline-block;margin-top:20px;padding:12px 24px;background:#0b3d2e;color:white;text-decoration:none;border-radius:4px;">Retour à l'accueil</a></body></html>`);
      }

      let isPaid = false;
      if (notchReference) {
        const verifyRes = await fetch(`https://api.notchpay.co/payments/${notchReference}`, { headers: { 'Authorization': NOTCHPAY_PUBLIC_KEY } });
        const verifyData = await verifyRes.json();
        if (verifyData.transaction && verifyData.transaction.status === 'complete') isPaid = true;
      }

      if (!isPaid) {
        return res.status(400).send(`<html><body style="font-family:sans-serif;text-align:center;padding:50px;"><h2 style="color:#b23a2c;">Paiement en attente ou échoué</h2><p>Le paiement n'a pas encore été confirmé par Notch Pay.</p><a href="/" style="display:inline-block;margin-top:20px;padding:12px 24px;background:#0b3d2e;color:white;text-decoration:none;border-radius:4px;">Retour à l'accueil</a></body></html>`);
      }
    }

    const order = await Order.findOne({ orderCode }).populate('items.ticketId', 'name');
    if (!order) return res.status(404).send('Commande introuvable.');

    if (order.status !== 'confirmed') {
      order.status = 'confirmed';
      await order.save();
    }

    const namesList = order.customer.name.split(/[\/,]/).map(n => n.trim()).filter(Boolean);

    let qrCodesHtml = '';
    let ticketCounter = 1;

    for (const item of order.items) {
      for (let i = 0; i < item.quantity; i++) {
        const ticketCode = `${order.orderCode}-${ticketCounter}`;
        const qrCodeDataUrl = await QRCode.toDataURL(ticketCode);
        const assignedName = namesList[ticketCounter - 1] || namesList[0] || order.customer.name;
        
        qrCodesHtml += `
          <div id="ticket-receipt-${ticketCounter}" style="margin-bottom: 30px; padding: 30px; border-radius: 8px; background: white; box-shadow: 0 4px 12px rgba(0,0,0,0.08); text-align: center; border-top: 6px solid #0b3d2e; max-width: 400px; margin-inline: auto;">
            <h1 style="color: #0b3d2e; font-family: Georgia, serif; margin-top: 0; font-size: 1.5rem;">Festi Noël</h1>
            <p style="color: #666; font-size: 0.8rem; margin-top: -10px;">Billet ${ticketCounter} - ${item.ticketId?.name || 'Billet'}</p>
            
            <div style="text-align: left; background: #fbf8f1; padding: 10px; border-radius: 4px; margin: 15px 0; font-size: 0.9rem;">
              <p style="margin: 0;"><strong>Nom :</strong> ${assignedName}</p>
              <p style="margin: 5px 0 0 0;"><strong>Commande :</strong> ${order.orderCode}</p>
            </div>

            <img src="${qrCodeDataUrl}" style="width: 150px; height: 150px; display: block; margin: 0 auto;" alt="QR Code">
            <p style="font-size: 0.8rem; color: #666; margin-top: 10px;">Code: <strong>${ticketCode}</strong></p>
            
            <button onclick="downloadSingleTicket('ticket-receipt-${ticketCounter}', '${order.orderCode}', '${ticketCounter}')" class="btn" style="margin-top: 15px; padding: 10px 20px; background: #0b3d2e; color: white; border: none; border-radius: 4px; cursor: pointer; width: 100%; font-weight: bold; font-family: sans-serif;" data-html2canvas-ignore="true">
              Télécharger ce Billet
            </button>
          </div>
        `;
        ticketCounter++;
      }
    }

    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Billet Confirmé - Festi Noël</title>
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
        <script src="https://html2canvas.hertzen.com/dist/html2canvas.min.js"></script>
        <style>
          body { font-family: 'Inter', sans-serif; text-align: center; padding: 40px 20px; background: #fbf8f1; margin: 0; }
          .btn-outline { display: block; width: 100%; max-width: 400px; margin: 0 auto 20px auto; padding: 14px; background: transparent; color: #0b3d2e; text-decoration: none; border-radius: 4px; font-weight: 600; box-sizing: border-box; border: 1px solid #0b3d2e; text-align: center; }
        </style>
      </head>
      <body>
        <h2 style="color:#0b3d2e; font-family:Georgia, serif;">Inscription Confirmée !</h2>
        <p style="color:#666; margin-bottom: 30px;">Voici vos billets officiels.</p>
        
        ${qrCodesHtml}

        <a href="/" class="btn-outline">Retour à l'accueil</a>

        <script>
          function downloadSingleTicket(elementId, orderCode, ticketNum) {
            const receipt = document.getElementById(elementId);
            html2canvas(receipt, { scale: 2 }).then(canvas => {
              const link = document.createElement('a');
              link.download = 'Billet_' + orderCode + '_' + ticketNum + '.png';
              link.href = canvas.toDataURL('image/png');
              link.click();
            });
          }
        </script>
      </body>
      </html>
    `);
  } catch (err) {
    console.error('Success page error:', err);
    res.status(500).send('Erreur serveur lors de la génération des billets.');
  }
});

app.post('/api/payments/webhook', async (req, res) => {
  // Webhook stays the same
  try {
    const payload = req.body;
    const reference = payload.data ? payload.data.reference : payload.reference;
    const status = payload.data ? payload.data.status : payload.status;

    if (reference && (status === 'complete' || status === 'success')) {
      const order = await Order.findOne({ orderCode: reference });
      if (order) { order.status = 'confirmed'; await order.save(); }
    }
    res.status(200).send('Webhook received');
  } catch (err) { res.status(500).send('Webhook Error'); }
});

/* ============================================================
   ADMIN API (inchangé)
   ============================================================ */
app.post('/api/admin/login', (req, res) => {
  if (!ADMIN_TOKEN) return res.status(503).json({ message: 'Admin not configured.' });
  const { token } = req.body || {};
  if (!token || token !== ADMIN_TOKEN) return res.status(401).json({ message: 'Jeton incorrect' });
  res.json({ ok: true });
});

app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  try {
    const [orders, tickets] = await Promise.all([Order.find({ status: 'confirmed' }), Ticket.countDocuments()]);
    const revenue = orders.reduce((s, o) => s + o.total, 0);
    const ticketsSold = orders.reduce((s, o) => s + o.items.reduce((a, i) => a + i.quantity, 0), 0);
    res.json({ revenue, orderCount: orders.length, ticketsSold, ticketTypes: tickets });
  } catch (err) { res.status(500).json({ message: 'Server error', error: err.message }); }
});

app.get('/api/admin/orders', requireAdmin, async (req, res) => {
  try {
    const [orders, total] = await Promise.all([
      Order.find().sort({ createdAt: -1 }).limit(100).populate('items.ticketId', 'name price'),
      Order.countDocuments()
    ]);
    res.json({ orders, total });
  } catch (err) { res.status(500).json({ message: 'Server error', error: err.message }); }
});

app.patch('/api/admin/orders/:id/status', requireAdmin, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'confirmed', 'cancelled'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    const order = await Order.findByIdAndUpdate(req.params.id, { status }, { new: true });
    if (!order) return res.status(404).json({ message: 'Not found' });
    res.json(order);
  } catch (err) { res.status(400).json({ message: err.message }); }
});

app.delete('/api/admin/orders/:id', requireAdmin, async (req, res) => {
  try {
    const order = await Order.findByIdAndDelete(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    res.json({ message: 'Transaction supprimée avec succès' });
  } catch (err) { res.status(500).json({ message: 'Server error', error: err.message }); }
});

app.post('/api/admin/scan', requireAdmin, async (req, res) => {
  try {
    let { orderCode } = req.body;
    let baseCode = orderCode;
    let ticketNum = '1';
    const parts = orderCode.split('-');
    if (parts.length === 3) { baseCode = `${parts[0]}-${parts[1]}`; ticketNum = parts[2]; }

    const order = await Order.findOne({ orderCode: baseCode });
    if (!order) return res.status(404).json({ message: "Fake ticket. Introuvable." });
    if (order.status !== 'confirmed') return res.status(400).json({ message: "Paiement non validé (En attente)." });
    if (order.scannedTickets.includes(ticketNum)) return res.status(400).json({ message: `Billet N°${ticketNum} DÉJÀ SCANNÉ !` });

    order.scannedTickets.push(ticketNum);
    await order.save();
    res.json({ message: `Accès Autorisé (Billet N°${ticketNum})`, customer: order.customer.name });
  } catch (err) { res.status(500).json({ message: 'Server error', error: err.message }); }
});

/* ============================================================
   STATIC PAGES & START
   ============================================================ */
app.get('/health', (req, res) => res.status(200).send('OK'));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ message: 'Not found' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

async function seedIfEmpty() {
  try {
    const count = await Ticket.countDocuments();
    if (count === 0) await Ticket.insertMany(buildDemoTickets());
  } catch (err) { console.error('Seed check failed:', err.message); }
}

mongoose.connect(process.env.MONGODB_URI).then(async () => {
    console.log('Connected to MongoDB');
    await seedIfEmpty();
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  }).catch((err) => {
    console.error('MongoDB connection error:', err);
    process.exit(1);
  });
