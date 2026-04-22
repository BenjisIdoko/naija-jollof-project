const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dataDir = path.join(__dirname, 'data');
const dbPath = process.env.DATABASE_PATH || path.join(dataDir, 'app.db');

function openDb() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      cat TEXT NOT NULL,
      price REAL NOT NULL,
      desc TEXT DEFAULT '',
      stock TEXT DEFAULT 'available',
      badge TEXT DEFAULT '',
      image_url TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      customer_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT DEFAULT '',
      address TEXT NOT NULL,
      notes TEXT DEFAULT '',
      subtotal REAL NOT NULL,
      discount REAL NOT NULL DEFAULT 0,
      delivery REAL NOT NULL DEFAULT 15,
      tax REAL NOT NULL,
      total REAL NOT NULL,
      promo_code TEXT DEFAULT '',
      payment_status TEXT NOT NULL DEFAULT 'pending',
      payment_method TEXT NOT NULL DEFAULT 'Card',
      status TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL,
      delivery_zone TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      product_key TEXT,
      name TEXT NOT NULL,
      unit_price REAL NOT NULL,
      qty INTEGER NOT NULL,
      heat TEXT,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
  `);
  const orderCols = db.prepare(`PRAGMA table_info(orders)`).all().map((c) => c.name);
  if (!orderCols.includes('delivery_zone')) {
    db.exec(`ALTER TABLE orders ADD COLUMN delivery_zone TEXT DEFAULT '';`);
  }
}

const DEFAULT_PRODUCTS = [
  { id: 'p1', name: 'Signature Jollof Rice', cat: 'mains', price: 24, desc: 'Slow-simmered over firewood with scotch bonnets.', stock: 'available', badge: 'SIGNATURE' },
  { id: 'p2', name: 'Spicy Suya', cat: 'proteins', price: 18, desc: 'Kuli-Kuli marinated beef flank, char-grilled.', stock: 'available', badge: 'HOT' },
  { id: 'p3', name: 'Stewed Turkey', cat: 'proteins', price: 22, desc: 'Obe ata slow-simmered turkey wings.', stock: 'available', badge: '' },
  { id: 'p4', name: 'Tilapia Feast', cat: 'soups', price: 26, desc: 'Whole tilapia in signature heritage red stew.', stock: 'available', badge: '' },
  { id: 'p5', name: 'Peppered Beef', cat: 'proteins', price: 34, desc: 'Chunky premium beef in fiery pepper base.', stock: 'available', badge: 'BESTSELLER' },
  { id: 'p6', name: 'Mackerel Soul', cat: 'soups', price: 22, desc: 'Wild-caught mackerel in roasted pepper reduction.', stock: 'available', badge: '' },
  { id: 'p7', name: 'Okra Soup', cat: 'soups', price: 18, desc: 'Silky okra with assorted proteins.', stock: 'limited', badge: '' },
  { id: 'p8', name: 'Classic Jollof', cat: 'sides', price: 8, desc: 'Parboiled rice, tomato-base, smoky finish.', stock: 'available', badge: '' },
  { id: 'p9', name: 'Fried Plantains', cat: 'sides', price: 6, desc: 'Caramelized ripe plantains.', stock: 'available', badge: '' },
  { id: 'p10', name: 'Zobo Hibiscus Tea', cat: 'drinks', price: 5, desc: 'Cold-pressed hibiscus with ginger.', stock: 'available', badge: '' },
  { id: 'p11', name: 'Nkwobi', cat: 'proteins', price: 15, desc: 'Cow foot in spiced palm oil sauce.', stock: 'limited', badge: '' },
  { id: 'p12', name: 'Moin Moin', cat: 'sides', price: 7, desc: 'Steamed honey bean cake with peppers.', stock: 'available', badge: '' },
];

function seedProductsIfEmpty(db) {
  const n = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (n > 0) return;
  const now = new Date().toISOString();
  const ins = db.prepare(`
    INSERT INTO products (id, name, cat, price, desc, stock, badge, image_url, sort_order, updated_at)
    VALUES (@id, @name, @cat, @price, @desc, @stock, @badge, '', @sort_order, @updated_at)
  `);
  const tx = db.transaction(() => {
    DEFAULT_PRODUCTS.forEach((p, i) => {
      ins.run({ ...p, updated_at: now, sort_order: i });
    });
  });
  tx();
}

function seedDemoOrdersIfEmpty(db) {
  const n = db.prepare('SELECT COUNT(*) AS c FROM orders').get().c;
  if (n > 0) return;
  const names = ['Ayo Balogun', 'Emeka Okafor', 'Jordan Smith', 'Ngozi Eze', 'Kunle Adeyemi'];
  const dishes = [
    [{ n: 'Signature Jollof Rice', p: 24, q: 2 }, { n: 'Fried Plantains', p: 6, q: 1 }],
    [{ n: 'Spicy Suya', p: 18, q: 1 }, { n: 'Zobo Hibiscus', p: 5, q: 2 }],
    [{ n: 'Stewed Turkey', p: 22, q: 1 }, { n: 'Moin Moin', p: 7, q: 1 }],
    [{ n: 'Tilapia Feast', p: 26, q: 1 }, { n: 'Classic Jollof', p: 8, q: 1 }],
    [{ n: 'Peppered Beef', p: 34, q: 1 }],
  ];
  const statuses = ['new', 'new', 'preparing', 'ready', 'delivered'];
  const payments = ['paid', 'paid', 'paid', 'pending', 'paid'];
  const methods = ['Stripe', 'Stripe', 'Apple Pay', 'Stripe', 'Cash'];
  const now = Date.now();
  const insertOrder = db.prepare(`
    INSERT INTO orders (id, customer_name, email, phone, address, notes, subtotal, discount, delivery, tax, total, promo_code, payment_status, payment_method, status, created_at, delivery_zone)
    VALUES (@id, @customer_name, @email, @phone, @address, @notes, @subtotal, @discount, @delivery, @tax, @total, @promo_code, @payment_status, @payment_method, @status, @created_at, @delivery_zone)
  `);
  const insertItem = db.prepare(`
    INSERT INTO order_items (order_id, product_key, name, unit_price, qty, heat)
    VALUES (@order_id, @product_key, @name, @unit_price, @qty, @heat)
  `);
  const tx = db.transaction(() => {
    names.forEach((name, i) => {
      const items = dishes[i];
      const sub = items.reduce((s, it) => s + it.p * it.q, 0);
      const delivery = 15;
      const tax = +(sub * 0.088).toFixed(2);
      const total = +(sub + delivery + tax).toFixed(2);
      const id = `NJ-${1001 + i}`;
      const created_at = new Date(now - (i + 2) * 3600000).toISOString();
      insertOrder.run({
        id,
        customer_name: name,
        email: `${name.split(' ')[0].toLowerCase()}@example.com`,
        phone: `+1 (917) 555-${100 + i}`,
        address: `${100 + i * 7} W 44th St, New York, NY`,
        notes: i === 0 ? 'No onions please' : '',
        subtotal: sub,
        discount: 0,
        delivery,
        tax,
        total,
        promo_code: '',
        payment_status: payments[i],
        payment_method: methods[i],
        status: statuses[i],
        created_at,
        delivery_zone: 'Brooklyn, NY — $15',
      });
      items.forEach((it) => {
        insertItem.run({
          order_id: id,
          product_key: null,
          name: it.n,
          unit_price: it.p,
          qty: it.q,
          heat: null,
        });
      });
    });
  });
  tx();
}

module.exports = { openDb, migrate, seedProductsIfEmpty, seedDemoOrdersIfEmpty };
