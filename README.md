# Nigerian Jollof NYC — Storefront + Admin

Static **HTML/CSS/JS** storefront (`index.html`) and **Griot Admin** (`admin.html`), backed by a small **Node.js + SQLite** API for orders, menu data, and authenticated admin operations.

## Quick start

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy environment defaults and edit secrets:

   ```bash
   cp .env.example .env
   ```

3. Start the server (serves the site and `/api/*` on the same origin):

   ```bash
   npm start
   ```

4. Open **http://localhost:3000/** for the store and **http://localhost:3000/admin.html** for admin.

   - Default admin password is `ADMIN_PASSWORD` from `.env` (see `.env.example`).
   - Generate a bcrypt hash for production: `npm run hash-password -- "your-strong-password"` then set `ADMIN_PASSWORD_HASH` and clear `ADMIN_PASSWORD`.

## Shipping & delivery (storefront)

The kitchen is modeled in **Brooklyn, New York**. Checkout asks for a **delivery zone**; fees are **per order** and must match the server (`delivery_zone_id` + recomputed totals):

| Zone | Fee |
|------|-----|
| Brooklyn, NY | $15 |
| Other NYC boroughs (Manhattan, Queens, Bronx, Staten Island) | $20 |
| New York State (outside NYC) | $35 |
| Neighboring states (NJ, CT, PA, MA, etc.) | $35 |
| Other U.S. states | $50 |

The API stores a readable `delivery_zone` string on each order. To change rates or regions, edit **`DELIVERY_ZONES`** in `index.html` and **`DELIVERY_BY_ZONE`** in `server/index.js` together.

## API (summary)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/orders` | No | Create order from checkout (JSON body). |
| GET | `/api/products` | No | List menu items from the database. |
| POST | `/api/auth/login` | No | Admin login (`{ "password": "..." }`). |
| POST | `/api/auth/logout` | Session | Log out. |
| GET | `/api/auth/me` | No | `{ admin: boolean }`. |
| GET | `/api/admin/orders` | Admin | List orders with line items. |
| PATCH | `/api/admin/orders/:id` | Admin | Update `status`. |
| GET/POST/PUT/DELETE | `/api/admin/products` | Admin | CRUD menu products. |
| GET | `/api/admin/stats` | Admin | Revenue and counts for dashboards. |

SQLite file default: `server/data/app.db`. Demo orders are seeded once when the DB is empty unless `SEED_DEMO_ORDERS=0`.

## Production checklist

- Set `NODE_ENV=production`, `SESSION_SECRET` to a long random value, and `ADMIN_PASSWORD_HASH` (not a plain `ADMIN_PASSWORD`).
- Run behind **HTTPS** so session cookies stay `Secure`.
- Set `SEED_DEMO_ORDERS=0` after first deploy if you do not want demo rows.
- For high traffic or multi-instance hosting, replace the in-memory session store with a shared store (e.g. Redis) and consider **PostgreSQL** instead of SQLite.
- Configure a process manager (systemd, PM2, Docker) and reverse proxy (nginx, Caddy).

## Tech stack

- **Express** — HTTP API and static file hosting.
- **better-sqlite3** — embedded database.
- **express-session** — cookie sessions for admin.
- **bcryptjs** — optional password hashes.
