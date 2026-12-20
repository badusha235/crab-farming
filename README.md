# 🦀 Crab Box Register

A full-stack web application for **vertical mud crab farming** operations—covering live water telemetry & automation, inventory & delivery intake, box-level stocking & daily feeding, harvest & rejection tracking, community/direct messaging, and dynamic aquaculture parameter scaling.

---

## 1. How the Project Works (Architecture)

Both the **Backend (BE)** and **Frontend (FE)** run from a single Node.js + Express server (`server/app.js`) on port `3000` (configurable via `PORT` in `.env`):

```
Browser (SPA: public/index.html + style.css + app.js)
   │
   ├── Static Assets & SPA Fallback ──▶ Express (server/app.js)
   │
   └── REST API (/api/*, JWT Auth)  ──▶ Express Routes (server/routes/*)
                                           │
                                           ▼
                                    DB Proxy (server/db/index.js)
                                      ├── SQLite (Primary: data/crab_register.sqlite)
                                      ├── MySQL 8 (Optional: DB_TYPE=mysql)
                                      └── JSON Fallback (data/crab_register.json)
```

- **Authentication & Session**: JWT-based login (`/api/auth/login`) with automatic **10-minute idle logout** on the frontend.
- **File Uploads**: Harvest documents (bills/receipts up to 20 MB) are uploaded via `multer` to `./uploads` (`UPLOAD_DIR`) and served at `/uploads/*`.
- **Client-Side Preferences**: Light/Dark theme (`crab_theme`), Community/Personal chat messages (`crab_personal_chat_v1`), and Parameters target count stay in browser `localStorage`.

---

## 2. Application Sections

The navigation bar has **6 sections** (opens on **Boxes** by default):

### 1. Monitor (`#monitor`)
- **Live Aquaculture Gauges**: Real-time water quality telemetry cards.
- **System Automation & Controls**: Actuators for Water Flow (`Low`/`Medium`/`High`), Crab Box Jet Cleaning (progress bar + start/stop), Aeration & Oxygen (`Eco`/`Standard`/`Turbo`), and Crab Box Water Level.
- **Out-of-Range Readings & IoT Integration**: Table of out-of-range sensor alerts, manual reading modal, CSV import, and `POST /api/monitor/readings` endpoint for IoT devices.

### 2. Inventory (`#inventory`)
- **Inventory Crabs**: Track all received crabs in stock or moved to boxes, filter by status, edit/remove entries, and export CSV.
- **Receive Crabs**: Log deliveries from sellers with per-crab **Batch no.**, **Weight (kg)**, **Price (₹)**, **Expected days (water to mud)**, and **Sex (M/F)**.
- **Move to Boxes**: Assign stocked crabs to numbered empty boxes (`1–500`), inheriting each crab's **Expected days** (with an optional override).
- **Deliveries**: Summary table of all incoming deliveries, costs, in-stock count, and moved count.

### 3. Boxes (`#boxes`)
- **Rack Grid**: Numbered tiles (`1` to `N`, default `40`, configurable up to `500` in Settings) with live status filtering (`Growing`, `Moulting`, `Harvest`, `Dead`, `Empty`).
- **5% Daily Feed**: Each active stocked box automatically displays **5% of the crab's current weight in grams** (`weight_g × 0.05`, e.g., `1 kg` → `50 g`) on the tile without changing box size.
- **Expected Days Due Indicator**: When an active crab (`growing` or `molting`) reaches `age >= expected_days`, the box tile automatically turns **yellow** to indicate it is due for delivery.
- **Box Slide-In Sheet**: Edit status, size (required for `Harvest`), stocking details, **Expected days**, **Growth log** (weighing history + daily gain), move to another box, and notes.

### 4. Harvest (`#harvest`)
- **Log / Edit Harvest**: Select boxes in `Harvest` status, auto-calculate weight, enter `₹/kg`, buyer, notes, and attach documents.
- **Post-Harvest Rejection Handling**: Record **Rejected crabs (count)**, **Rejected weight (kg)**, and **Rejection reason**.
  - **Net Accepted Weight** = `total_weight_g - rejected_weight_g`
  - **Revenue** = `(Net Accepted Weight / 1000) × price_per_kg`
- **Profit by Batch**: Splits net lot revenue across harvested crabs proportionally by final weight to compute per-crab selling price and profit.

### 5. Community (`#info`)
- **Community Chat**: Public Q&A feed filterable by topic (`Medicine & Health`, `Water Quality`, `Feeding`, `General`).
- **Personal Chat**: Direct messaging with contacts; click **Message** on any community post to jump directly into a private chat with that author.

### 6. Parameters (`#parameters`)
- **Dynamic Scaling**: Enter any **Target Crabs** count (or pick presets `30`, `60`, `90`, `120`) to scale all equipment, filtration, and chemical dosages from the **30-crab / 1,000 L baseline**:
  - **Equipment & Filtration**: Water Volume (`1,000 L`), Submersible Pump (`6,000 LPH` / `200 LPH/crab`), Aeration (`3 L/min/crab`), Mechanical Filter (`300 L` / `210 L` unit), Biological Filter (`600 L`), MBBR Media (`10–15 kg`), and **UV Filter (`25 W · 1,000 LPH`)**.
  - **Water Quality Targets & Regulation**: pH (`8.0–8.8`, `NaHCO3` / `Vinegar`), Salinity (`5–30 ppt`, ideal `15 ppt`), Alkalinity (`180 ppm`), Ammonia (`0.01 ppm`), Nitrate (`15 ppm`), Nitrite (`10 ppm`), Turbidity (`200`), Dissolved Oxygen (`6 ppm`), and Temperature (`26–30 °C`).
  - **Water Making Flow**: 4-step workflow (`Step 1: pH Check` → `Step 2: Chlorination` → `Step 3: Dechlorination` → `Step 4: Salting`).
  - **Artificial Sea Water Mix & Quarantine**: Scaled `MgSO4`, `MgCl2`, `KCl`, `CaCl2`, and `NaCl` charts + quarantine dosage (`1 pinch in 10 L` / `2 ppm`).

### Settings & Branding
- **Logo**: Upload a custom farm logo (displayed full-stretch in the header and on the login card; when no logo is set, the header stays clean).
- **Number of boxes**: Configure active rack size (`1–500`).
- **Appearance**: Switch between **Light** and **Dark** themes.

---

## 3. Project Structure

```
Crab_farming/
├── public/
│   ├── index.html          # SPA views, modals, navigation
│   ├── css/style.css       # Responsive layout, dark theme, charts, tables
│   └── js/
│       ├── api.js          # Fetch wrapper & auth token handling
│       └── app.js          # UI state, rendering, calculations, events
├── server/
│   ├── app.js              # Express entry point & static serving
│   ├── config.js           # Env config (PORT, JWT_SECRET, DB, UPLOAD_DIR)
│   ├── middleware/
│   │   ├── auth.js         # JWT verification
│   │   └── upload.js       # Multer file upload config
│   ├── routes/             # REST endpoints (/api/auth, boxes, harvests, etc.)
│   └── db/
│       ├── index.js        # DB adapter selector (sqlite / mysql / embedded)
│       ├── sqlite.js       # Primary SQLite engine & auto-migrations
│       ├── mysql.js        # MySQL 8 adapter
│       └── storage.js      # Embedded JSON adapter
├── data/
│   ├── crab_register.sqlite
│   └── crab_register.json
├── uploads/                # Uploaded harvest attachments
├── package.json
└── schema.sql
```

---

## 4. Running Locally

```bash
npm install
npm start
```

Open **`http://localhost:3000`** in your browser.

Default accounts:
- **Owner**: `admin@crabfarm.in` / `admin123`
- **Staff**: `staff@crabfarm.in` / `staff123`

Run syntax / test checks:
```bash
node --check public/js/app.js
npm test
```

---

## 5. Production / AWS Deployment Checklist

1. **Environment Variables**: Set `PORT`, a strong `JWT_SECRET`, and `DB_TYPE` (`sqlite` or `mysql`).
2. **Persistent Storage**: Keep `data/` and `uploads/` on persistent disk (e.g., EC2 EBS or EFS) if using SQLite/local uploads.
3. **Native Dependencies**: Run `npm ci` directly on the target Linux host so `sqlite3` builds for Linux.
4. **Process Manager & HTTPS**: Run with **PM2** (`pm2 start server/app.js --name crab-farm`) behind **Nginx** (with `client_max_body_size 25M;` and SSL) or an AWS ALB.
5. **Security**: Change default user passwords before exposing to the internet.
