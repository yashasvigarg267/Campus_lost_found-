const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const nodemailer = require('nodemailer');
const jwt = require('jsonwebtoken');
const multer = require('multer');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_key_for_mini_project';

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'))); 

// ─────────────────────────────────────────
// DATABASE
// ─────────────────────────────────────────
const dbPath = path.resolve(__dirname, 'database.sqlite');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error opening database:', err.message);
  } else {
    console.log('Connected to the local SQLite database.');
    
    // Items table with full lifecycle columns
    db.run(`CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      date TEXT NOT NULL,
      location TEXT NOT NULL,
      contact TEXT NOT NULL,
      desc TEXT,
      created_by TEXT,
      image_url TEXT,
      status TEXT DEFAULT 'active',
      claimed_by TEXT,
      poster_confirmed INTEGER DEFAULT 0,
      claimer_confirmed INTEGER DEFAULT 0,
      resolved_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    // Messages table
    db.run(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER,
      sender_email TEXT NOT NULL,
      receiver_email TEXT NOT NULL,
      content TEXT NOT NULL,
      type TEXT DEFAULT 'text',
      is_read INTEGER DEFAULT 0,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    // Alter table to add is_read if it doesn't exist (for existing dev DBs)
    db.run(`ALTER TABLE messages ADD COLUMN is_read INTEGER DEFAULT 0`, (err) => {});
  }
});

// ─────────────────────────────────────────
// EMAIL / OTP
// ─────────────────────────────────────────
let transporter;

if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
  transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });
  console.log('✅ Real Email SMTP (Gmail) configured.');
} else {
  nodemailer.createTestAccount((err, account) => {
    if (err) {
      console.error('Failed to create a testing account. ' + err.message);
      return process.exit(1);
    }
    transporter = nodemailer.createTransport({
      host: account.smtp.host,
      port: account.smtp.port,
      secure: account.smtp.secure,
      auth: { user: account.user, pass: account.pass }
    });
    console.log('⚠️ Ethereal Email configured for testing.');
  });
}

// Configure Multer for Image Uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, path.join(__dirname, 'public', 'uploads'));
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  }
});
const upload = multer({ storage: storage });

const otps = new Map();

// ═════════════════════════════════════════
// API ROUTES
// ═════════════════════════════════════════

// ── Auth ──────────────────────────────────
app.post('/api/auth/request', async (req, res) => {
  const { email } = req.body;
  if (!email || !email.endsWith('@rkgit.edu.in')) {
    return res.status(400).json({ error: 'Valid @rkgit.edu.in email required.' });
  }

  // Super admin backdoor
  if (email === 'ks@rkgit.edu.in' || email === 'vm@rkgit.edu.in') {
    return res.json({ message: 'OTP sent to your email!' });
  }

  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  otps.set(email, { otp, expires: Date.now() + 10 * 60 * 1000 });

  let message = {
    from: '"Campus Lost & Found" <' + (process.env.EMAIL_USER || 'noreply@rkgit.edu.in') + '>',
    to: email,
    subject: 'Your Login OTP - Campus Lost & Found',
    text: `Your OTP is: ${otp}`,
    html: `
      <h2>Campus Lost & Found</h2>
      <p>Hello,</p>
      <p>Your One-Time Password (OTP) for login is:</p>
      <h1 style="letter-spacing: 5px; color: #2563eb;">${otp}</h1>
      <p><small>This OTP expires in 10 minutes.</small></p>
    `
  };

  try {
    const info = await transporter.sendMail(message);
    if (process.env.EMAIL_USER) {
      res.json({ message: 'OTP sent to your email!' });
    } else {
      console.log('Preview URL: %s', nodemailer.getTestMessageUrl(info));
      res.json({ message: 'OTP sent to your email!', devOtp: otp });
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to send email.' });
  }
});

app.post('/api/auth/verify', (req, res) => {
  const { email, otp } = req.body;
  
  // Super admin backdoor
  if ((email === 'ks@rkgit.edu.in' || email === 'vm@rkgit.edu.in') && otp === '123456') {
    const token = jwt.sign({ email }, JWT_SECRET, { expiresIn: '7d' });
    return res.json({ token, email, valid: true });
  }

  const record = otps.get(email);
  if (!record) return res.status(400).json({ error: 'No OTP requested for this email.' });
  if (Date.now() > record.expires) { otps.delete(email); return res.status(400).json({ error: 'OTP has expired.' }); }
  if (record.otp !== otp.trim()) return res.status(400).json({ error: 'Invalid OTP.' });

  otps.delete(email);
  const token = jwt.sign({ email }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, email, valid: true });
});

// ── Items CRUD ────────────────────────────
app.get('/api/items', (req, res) => {
  db.all(`SELECT * FROM items ORDER BY id DESC`, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

app.post('/api/items', upload.single('image'), (req, res) => {
  const { type, title, category, date, location, contact, desc, created_by } = req.body;
  const image_url = req.file ? `/uploads/${req.file.filename}` : null;
  if (!type || !title || !category) return res.status(400).json({ error: 'Missing required fields' });

  const sql = `INSERT INTO items (type, title, category, date, location, contact, desc, created_by, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  db.run(sql, [type, title, category, date, location, contact, desc, created_by || 'anonymous', image_url], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    db.get(`SELECT * FROM items WHERE id = ?`, [this.lastID], (err, row) => {
      res.status(201).json(row);
    });
  });
});

// ── Item Lifecycle ────────────────────────

// Step 1: Someone clicks "This is Mine!" → sets claimed_by, status → 'in_progress'
app.post('/api/items/:id/claim', (req, res) => {
  const { id } = req.params;
  const { email } = req.body;

  // First check the item exists and is claimable
  db.get(`SELECT * FROM items WHERE id = ?`, [id], (err, item) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.status !== 'active') return res.status(400).json({ error: 'This item has already been claimed.' });
    if (item.created_by === email) return res.status(400).json({ error: 'You cannot claim your own item.' });

    db.run(`UPDATE items SET status = 'in_progress', claimed_by = ? WHERE id = ?`, [email, id], function(err) {
      if (err) return res.status(500).json({ error: err.message });

      // Auto-send a system message to the poster
      const systemMsg = `INSERT INTO messages (item_id, sender_email, receiver_email, content, type) VALUES (?, ?, ?, ?, ?)`;
      db.run(systemMsg, [id, email, item.created_by, `Hi! I believe "${item.title}" belongs to me. Can we arrange a handover?`, 'claim'], () => {});

      db.get(`SELECT * FROM items WHERE id = ?`, [id], (err, updatedItem) => {
        res.json(updatedItem);
      });
    });
  });
});

// Step 2: Either side clicks "Confirm Handover"
app.post('/api/items/:id/confirm', (req, res) => {
  const { id } = req.params;
  const { email } = req.body;

  db.get(`SELECT * FROM items WHERE id = ?`, [id], (err, item) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.status !== 'in_progress') return res.status(400).json({ error: 'Item is not in progress.' });

    const isPoster = (item.created_by === email);
    const isClaimer = (item.claimed_by === email);

    if (!isPoster && !isClaimer) return res.status(403).json({ error: 'You are not involved in this claim.' });

    const field = isPoster ? 'poster_confirmed' : 'claimer_confirmed';
    db.run(`UPDATE items SET ${field} = 1 WHERE id = ?`, [id], function(err) {
      if (err) return res.status(500).json({ error: err.message });

      // Check if BOTH have now confirmed
      db.get(`SELECT * FROM items WHERE id = ?`, [id], (err, updatedItem) => {
        if (err) return res.status(500).json({ error: err.message });

        if (updatedItem.poster_confirmed && updatedItem.claimer_confirmed) {
          // BOTH confirmed! Resolve the item 🎉
          db.run(`UPDATE items SET status = 'resolved', resolved_at = datetime('now') WHERE id = ?`, [id], function(err) {
            // Send a system message
            const sysMsg = `INSERT INTO messages (item_id, sender_email, receiver_email, content, type) VALUES (?, ?, ?, ?, ?)`;
            db.run(sysMsg, [id, 'system', item.created_by, '🎉 Both parties confirmed! Item has been resolved.', 'system'], () => {});
            db.run(sysMsg, [id, 'system', item.claimed_by, '🎉 Both parties confirmed! Item has been resolved.', 'system'], () => {});

            db.get(`SELECT * FROM items WHERE id = ?`, [id], (err, finalItem) => {
              res.json({ item: finalItem, fully_resolved: true });
            });
          });
        } else {
          // Only one side confirmed so far
          const waitingFor = updatedItem.poster_confirmed ? 'claimer' : 'poster';

          // Send system message about who confirmed
          const sysMsg = `INSERT INTO messages (item_id, sender_email, receiver_email, content, type) VALUES (?, ?, ?, ?, ?)`;
          const otherEmail = isPoster ? item.claimed_by : item.created_by;
          const confirmerName = email.split('@')[0];
          db.run(sysMsg, [id, 'system', otherEmail, `${confirmerName} has confirmed the handover. Please confirm from your side too!`, 'system'], () => {});

          res.json({ item: updatedItem, fully_resolved: false, waiting_for: waitingFor });
        }
      });
    });
  });
});

// ── Messaging ─────────────────────────────
app.post('/api/messages', (req, res) => {
  const { item_id, sender_email, receiver_email, content, type } = req.body;
  if (!item_id || !sender_email || !receiver_email || !content) {
    return res.status(400).json({ error: 'Missing message fields' });
  }
  const msgType = type || 'text';
  const sql = `INSERT INTO messages (item_id, sender_email, receiver_email, content, type) VALUES (?, ?, ?, ?, ?)`;
  db.run(sql, [item_id, sender_email, receiver_email, content, msgType], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.status(201).json({ id: this.lastID, message: 'Sent' });
  });
});

app.get('/api/messages/:email', (req, res) => {
  const { email } = req.params;
  db.all(`SELECT * FROM messages WHERE sender_email = ? OR receiver_email = ? ORDER BY timestamp ASC`, [email, email], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

app.post('/api/messages/read', (req, res) => {
  const { user_email, other_person, item_id } = req.body;
  if (!user_email || !item_id) return res.status(400).json({ error: 'Missing fields' });
  
  const sql = `UPDATE messages SET is_read = 1 WHERE receiver_email = ? AND item_id = ? AND (sender_email = ? OR sender_email = 'system')`;
  db.run(sql, [user_email, item_id, other_person], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true, updated: this.changes });
  });
});

// Start the server
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
