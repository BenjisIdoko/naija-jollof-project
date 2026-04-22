require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const path = require('path');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { openDb, migrate, seedProductsIfEmpty, seedDemoOrdersIfEmpty } = require('./db');

/** Must match storefront `DELIVERY_ZONES` (fee + id). */
const DELIVERY_BY_ZONE = {
  brooklyn: { fee: 15, label: 'Brooklyn, NY' },
  nyc_other: { fee: 20, label: 'Other NYC boroughs (Manhattan, Queens, Bronx, Staten Island)' },
  ny_state: { fee: 35, label: 'New York State (outside NYC)' },
  regional: { fee: 35, label: 'Neighboring states (NJ, CT, PA, MA, etc.)' },
  us_wide: { fee: 50, label: 'Other U.S. states' },
};
const TAX_RATE_STORE = 0.088;

function resolveDelivery(zoneId) {
  const z = DELIVERY_BY_ZONE[zoneId];
  return z ? { ...z, id: zoneId } : { ...DELIVERY_BY_ZONE.brooklyn, id: 'brooklyn' };
}

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || 'change-me-in-production';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '';

const rootDir = path.join(__dirname, '..');
const db = openDb();
migrate(db);
seedProductsIfEmpty(db);
if (process.env.SEED_DEMO_ORDERS !== '0') seedDemoOrdersIfEmpty(db);

const app = express();
app.disable('x-powered-by');
/** Large enough for admin product images (URL or data URL). */
app.use(express.json({ limit: '4mb' }));

const MAX_IMAGE_URL_LEN = 2.5 * 1024 * 1024;
function sanitizeImageUrl(url) {
  const s = String(url || '');
  if (s.length > MAX_IMAGE_URL_LEN) return { ok: false, error: 'Image data too large (max ~2.5MB)' };
  return { ok: true, value: s };
}

app.use(
  session({
    name: 'nj.sid',
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  })
);

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}

function verifyAdminPassword(plain) {
  if (ADMIN_PASSWORD_HASH) {
    try {
      return bcrypt.compareSync(plain, ADMIN_PASSWORD_HASH);
    } catch {
      return false;
    }
  }
  return plain === ADMIN_PASSWORD;
}

// ─── Auth ──────────────────────────────────────────────────────────
app.post('/api/auth/login', (req, res) => {
  const password = (req.body && req.body.password) || '';
  if (!password || !verifyAdminPassword(password)) {
    return res.status(401).json({ error: 'Invalid password' });
  }
  req.session.admin = true;
  req.session.save((err) => {
    if (err) return res.status(500).json({ error: 'Session error' });
    res.json({ ok: true });
  });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/auth/me', (req, res) => {
  res.json({ ok: true, admin: !!(req.session && req.session.admin) });
});

// ─── Public: products (storefront can use) ─────────────────────────
app.get('/api/products', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT id, name, cat, price, desc, stock, badge, image_url AS imageUrl, sort_order AS sortOrder, updated_at AS updatedAt
       FROM products ORDER BY sort_order ASC, name ASC`
    )
    .all();
  res.json(rows);
});

// ─── Public: place order ───────────────────────────────────────────
app.post('/api/orders', (req, res) => {
  const b = req.body || {};
  const items = Array.isArray(b.items) ? b.items : [];
  if (!b.customer_name || !b.email || !b.address) {
    return res.status(400).json({ error: 'customer_name, email, and address are required' });
  }
  if (!items.length) return res.status(400).json({ error: 'At least one line item is required' });

  const id = `NJ-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;
  const now = new Date().toISOString();
  const subtotal = Number(b.subtotal);
  const discount = Number(b.discount || 0);
  const zoneId = String(b.delivery_zone_id || 'brooklyn').slice(0, 40);
  if (!DELIVERY_BY_ZONE[zoneId]) {
    return res.status(400).json({ error: 'Invalid delivery_zone_id' });
  }
  const { fee: deliveryFee, label: zoneLabel } = resolveDelivery(zoneId);
  const tax = +(subtotal * TAX_RATE_STORE).toFixed(2);
  const totalExpected = +(subtotal - discount + deliveryFee + tax).toFixed(2);
  const delivery = deliveryFee;
  const totalClient = Number(b.total);
  if (![subtotal, tax, totalClient].every((n) => Number.isFinite(n))) {
    return res.status(400).json({ error: 'Invalid totals' });
  }
  if (Math.abs(Number(b.delivery) - deliveryFee) > 0.02) {
    return res.status(400).json({ error: 'Delivery fee does not match shipping zone' });
  }
  if (Math.abs(Number(b.tax) - tax) > 0.02) {
    return res.status(400).json({ error: 'Tax mismatch' });
  }
  if (Math.abs(totalClient - totalExpected) > 0.02) {
    return res.status(400).json({ error: 'Order total mismatch' });
  }

  const delivery_zone = `${zoneLabel} — $${deliveryFee.toFixed(2)}`;

  const insertOrder = db.prepare(`
    INSERT INTO orders (id, customer_name, email, phone, address, notes, subtotal, discount, delivery, tax, total, promo_code, payment_status, payment_method, status, created_at, delivery_zone)
    VALUES (@id, @customer_name, @email, @phone, @address, @notes, @subtotal, @discount, @delivery, @tax, @total, @promo_code, @payment_status, @payment_method, 'new', @created_at, @delivery_zone)
  `);
  const insertItem = db.prepare(`
    INSERT INTO order_items (order_id, product_key, name, unit_price, qty, heat)
    VALUES (@order_id, @product_key, @name, @unit_price, @qty, @heat)
  `);

  const tx = db.transaction(() => {
    insertOrder.run({
      id,
      customer_name: String(b.customer_name).slice(0, 200),
      email: String(b.email).slice(0, 200),
      phone: String(b.phone || '').slice(0, 80),
      address: String(b.address).slice(0, 500),
      notes: String(b.notes || '').slice(0, 500),
      subtotal,
      discount,
      delivery,
      tax,
      total: totalExpected,
      promo_code: String(b.promo_code || '').slice(0, 40),
      payment_status: 'pending',
      payment_method: String(b.payment_method || 'Card').slice(0, 40),
      created_at: now,
      delivery_zone,
    });
    items.forEach((it) => {
      const name = String(it.name || '').slice(0, 300);
      const qty = Math.max(1, parseInt(it.qty, 10) || 1);
      const unit_price = Number(it.price);
      if (!name || !Number.isFinite(unit_price)) throw new Error('Invalid item');
      insertItem.run({
        order_id: id,
        product_key: it.key != null ? String(it.key).slice(0, 120) : it.id != null ? String(it.id).slice(0, 120) : null,
        name,
        unit_price,
        qty,
        heat: it.heat != null ? String(it.heat).slice(0, 80) : null,
      });
    });
  });

  try {
    tx();
  } catch (e) {
    return res.status(400).json({ error: e.message || 'Could not create order' });
  }
  res.status(201).json({ ok: true, id });
});

// ─── Admin: orders ───────────────────────────────────────────────────
function rowToAdminOrder(row, itemRows) {
  const items = itemRows.map((r) => ({
    n: r.name,
    p: r.unit_price,
    q: r.qty,
    heat: r.heat || undefined,
  }));
  return {
    id: row.id,
    name: row.customer_name,
    email: row.email,
    phone: row.phone,
    address: row.address,
    notes: row.notes,
    items,
    total: row.total,
    status: row.status,
    payment: row.payment_status,
    method: row.payment_method,
    ts: row.created_at,
    deliveryZone: row.delivery_zone || '',
  };
}

app.get('/api/admin/orders', requireAdmin, (_req, res) => {
  const orders = db.prepare(`SELECT * FROM orders ORDER BY datetime(created_at) DESC`).all();
  const itemsByOrder = db.prepare(`SELECT * FROM order_items WHERE order_id = ?`);
  const out = orders.map((o) => rowToAdminOrder(o, itemsByOrder.all(o.id)));
  res.json(out);
});

app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const { id } = req.params;
  const status = req.body && req.body.status;
  const allowed = ['new', 'preparing', 'ready', 'delivered', 'cancelled'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const r = db.prepare(`UPDATE orders SET status = ? WHERE id = ?`).run(status, id);
  if (r.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

// ─── Admin: products CRUD ───────────────────────────────────────────
app.get('/api/admin/products', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT id, name, cat, price, desc, stock, badge, image_url AS imageUrl, updated_at AS updatedAt FROM products ORDER BY sort_order ASC, name ASC`
    )
    .all();
  const orderCounts = db
    .prepare(
      `SELECT oi.name, SUM(oi.qty) AS c FROM order_items oi
       JOIN orders o ON o.id = oi.order_id WHERE o.status != 'cancelled' GROUP BY oi.name`
    )
    .all();
  const countMap = Object.fromEntries(orderCounts.map((x) => [x.name, x.c]));
  res.json(
    rows.map((p) => ({
      ...p,
      orders: countMap[p.name] || 0,
    }))
  );
});

app.post('/api/admin/products', requireAdmin, (req, res) => {
  const p = req.body || {};
  if (!p.name || !p.cat || p.price == null) return res.status(400).json({ error: 'name, cat, price required' });
  const img = sanitizeImageUrl(p.imageUrl);
  if (!img.ok) return res.status(400).json({ error: img.error });
  const id = String(p.id || `p${Date.now()}`);
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO products (id, name, cat, price, desc, stock, badge, image_url, sort_order, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      String(p.name).slice(0, 200),
      String(p.cat).slice(0, 80),
      Number(p.price),
      String(p.desc || '').slice(0, 2000),
      String(p.stock || 'available').slice(0, 40),
      String(p.badge || '').slice(0, 40),
      img.value,
      Number(p.sortOrder) || 0,
      now
    );
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'ID exists' });
    return res.status(400).json({ error: e.message });
  }
  res.status(201).json({ ok: true, id });
});

app.put('/api/admin/products/:id', requireAdmin, (req, res) => {
  const { id } = req.params;
  const p = req.body || {};
  const img = sanitizeImageUrl(p.imageUrl);
  if (!img.ok) return res.status(400).json({ error: img.error });
  const now = new Date().toISOString();
  const r = db
    .prepare(
      `UPDATE products SET name=?, cat=?, price=?, desc=?, stock=?, badge=?, image_url=?, updated_at=? WHERE id=?`
    ).run(
      String(p.name || '').slice(0, 200),
      String(p.cat || '').slice(0, 80),
      Number(p.price),
      String(p.desc || '').slice(0, 2000),
      String(p.stock || 'available').slice(0, 40),
      String(p.badge || '').slice(0, 40),
      img.value,
      now,
      id
    );
  if (r.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const r = db.prepare(`DELETE FROM products WHERE id = ?`).run(req.params.id);
  if (r.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

// ─── Admin: analytics aggregates (real data) ───────────────────────
app.get('/api/admin/stats', requireAdmin, (_req, res) => {
  const revenue = db.prepare(`SELECT COALESCE(SUM(total),0) AS s FROM orders WHERE status != 'cancelled'`).get().s;
  const orderCount = db.prepare(`SELECT COUNT(*) AS c FROM orders`).get().c;
  const byStatus = db.prepare(`SELECT status, COUNT(*) AS c FROM orders GROUP BY status`).all();
  const last7 = db
    .prepare(
      `SELECT date(created_at) AS d, SUM(total) AS rev, COUNT(*) AS cnt
       FROM orders WHERE datetime(created_at) >= datetime('now', '-7 days') GROUP BY date(created_at) ORDER BY d`
    )
    .all();
  res.json({ revenue, orderCount, byStatus, last7 });
});

// ─── Static site ─────────────────────────────────────────────────────
app.use(express.static(rootDir, { extensions: ['html'], index: ['index.html'] }));

app.use((req, res, next) => {
  if (req.path.startsWith('/api')) return res.status(404).json({ error: 'Not found' });
  next();
});

app.listen(PORT, () => {
  console.log(`Nigerian Jollof server http://localhost:${PORT}`);
  console.log(`Admin: http://localhost:${PORT}/admin.html`);
  if (!ADMIN_PASSWORD_HASH) console.warn('Using ADMIN_PASSWORD from env (set ADMIN_PASSWORD_HASH for production).');
});
