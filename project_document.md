# 🦀 Crab Box Register — Complete Project Documentation

> **Living Document Rule:** Whenever any feature, UI change, API endpoint, database schema, configuration, or deployment setting is added, modified, or removed in this repository, **this file (`project_document.md`) MUST be updated in the same turn** (including an entry in the Changelog at the bottom).

Last Updated: **2026-12-23**

---

## 1. Project Overview

This repository contains **4 separate components** for managing a vertical mud crab farm:

| Component | Folder / Entry | Purpose |
|---|---|---|
| **1. Web App (FE + BE)** | `public/` + `server/app.js` | Online farm management web application (port `3000`, live domain `http://bmaker.in` / IP `65.1.155.83`) |
| **2. Online Android WebView App** | `android/` + `capacitor.config.json` | Capacitor v6 wrapper calling the online web app APIs (`com.crabfarm.register`). Downloadable APK at `apk/android_app/crab_farming.apk` |
| **3. Standalone Offline Android App** | `farm-offline-app/` | Self-contained offline-first Android app (`com.crabfarm.offline`) storing all farm data on-device via SQLite + Filesystem with ECDSA monthly license locking |
| **4. Private License Server & Tool** | `farm-license-tool/` | Standalone Node.js server (port `4545`, zero external deps) holding the private ECDSA key, generating/renewing/blocking licenses, and serving `GET /licenses/<DEVICE_ID>.json` |

---

## 2. Folder Structure

```text
Crab_farming/
├── public/                        # Online Web Frontend (HTML, CSS, Vanilla JS)
│   ├── index.html                 # SPA layout, all 6 views, all modals
│   ├── css/style.css              # Responsive desktop + native-style mobile UI
│   ├── js/
│   │   ├── api.js                 # Fetch wrapper, JWT auth, configurable mobile server URL
│   │   └── app.js                 # All UI rendering, calculations, event handlers
│   ├── downloads/                 # Copy of debug APK for direct download
│   ├── licenses/                  # Optional static license JSON folder for local testing
│   └── favicon.svg
├── server/                        # Online Express Backend
│   ├── app.js                     # Express entry point, serves public/, /uploads, /apk, /api/*
│   ├── config.js                  # Env config (PORT, JWT_SECRET, DB_*, UPLOAD_DIR)
│   ├── middleware/
│   │   ├── auth.js                # JWT verification & role checks
│   │   └── upload.js              # Multer file uploads (harvest documents, up to 20–25 MB)
│   ├── routes/                    # auth, settings, species, inventory, boxes, harvests, monitor, export
│   └── db/
│       ├── index.js               # Adapter selector (sqlite | mysql | embedded)
│       ├── sqlite.js              # Primary SQLite engine & auto-migrations
│       ├── mysql.js               # Optional MySQL 8 adapter
│       └── storage.js             # Embedded JSON fallback adapter
├── data/
│   ├── crab_register.sqlite       # Live SQLite database
│   └── crab_register.json         # Seed / fallback JSON snapshot
├── uploads/                       # Uploaded harvest receipt/document attachments
├── android/                       # Online Android WebView project (com.crabfarm.register)
├── apk/android_app/
│   └── crab_farming.apk           # Android APK served at /apk/android_app/crab_farming.apk
├── capacitor.config.json          # Online Capacitor config (webDir: public, CapacitorHttp: true)
├── farm-offline-app/              # Standalone Offline Android App (com.crabfarm.offline)
│   ├── package.json               # Capacitor + @capacitor-community/sqlite + @capacitor/filesystem
│   ├── capacitor.config.json      # webDir: www
│   ├── www/
│   │   ├── index.html             # Full UI + Activate/Expired License Lock Screen
│   │   ├── css/style.css          # Copied standalone stylesheet
│   │   └── js/
│   │       ├── license.js         # ECDSA P-256 public-key verifier, Device ID, clock-tamper guard
│   │       ├── offline-db.js      # Local repository (SQLite + localStorage fallback + JSON backup)
│   │       └── app.js             # UI logic + enforceLicenseGate() + Backup/Restore events
│   └── android/                   # Open THIS folder in Android Studio for the offline app
├── farm-license-tool/             # Private License Generator & Public Status Server
│   ├── package.json               # Zero external dependencies (Node built-ins only)
│   ├── keygen.js                  # Generates ECDSA P-256 keypair into keys/
│   ├── signer.js                  # Signs CRAB1-... tokens (IEEE P1363 raw r||s for WebCrypto)
│   ├── cli.js                     # CLI code generator
│   ├── server.js                  # Admin UI (Basic Auth) + GET /licenses/<DEVICE_ID>.json
│   ├── clients.json               # Auto-saved client list (Name, Device ID, Expiry, Block status)
│   └── keys/
│       ├── private.pem            # SECRET — NEVER copy into any app or public server
│       ├── public.pem
│       └── public.jwk.json        # Embedded inside farm-offline-app/www/js/license.js
├── project_document.md            # This master living documentation
└── README.md                      # Quick-start guide
```

---

## 3. Application Sections & Features

Navigation order (all 6 tabs; opens on **Boxes** by default):
`Monitor` · `Inventory` · `Boxes` · `Harvest` · `Chat` (Community) · `Params` (Parameters)

### 3.1 Login (`#view-login`)
- Sign in with Email or 10-digit Mobile Number + Password.
- **Idle Auto-Logout**: Automatically signs out after **10 minutes** of inactivity.
- **Online Mobile App**: Includes a collapsible **Server URL (for Mobile App)** field (`localStorage: crabreg_server_url`). Default mobile URL in `public/js/api.js` is `http://bmaker.in` (with auto-correction for `up.rallway.app` typo).
- **Default Accounts**:
  - **Owner**: `admin@crabfarm.in` / `9876543210` — Password: `admin123`
  - **Staff**: `staff@crabfarm.in` / `9876543211` — Password: `staff123`

### 3.2 Monitor (`#view-monitor`)
- **Live Aquaculture Gauges**: Real-time water quality telemetry indicators.
- **System Automation & Controls**:
  - Water Flow Control (`Low` / `Medium` / `High` + pump switch)
  - Crab Box Jet Cleaning (progress bar + Start/Stop)
  - Aeration & Oxygen (`Eco` / `Standard` / `Turbo` + switch)
  - Crab Box Water Level (`Low` / `Medium` / `High`)
- **Out-of-Range Readings & IoT**: Alerts table, manual reading modal, CSV import, and `POST /api/monitor/readings` endpoint (online backend only).

### 3.3 Inventory (`#view-inventory`)
- **Inventory Crabs Sub-tab**:
  - Summary cards: `Crabs in stock`, `Total weight`, `Avg weight`, `Stock cost`, `Empty boxes`.
  - Filter pills: `In stock`, `Moved`, `All`.
  - **Receive Crabs Modal**: Log seller deliveries with per-crab **Batch no.**, **Weight (kg)**, **Price (₹)**, **Expected days (water to mud)**, and **Sex (M/F)**.
  - **Edit Crab Modal**: Modify batch, weight, price, species, sex, notes, or delete.
  - **Move to Boxes Modal**: Assign stocked crabs to empty boxes (`1–500`). Automatically carries over each crab's `expected_days` (no separate Expected days input in this modal).
- **Deliveries Sub-tab**: Summary of incoming deliveries, total weight, cost, in-stock count, moved count, delete delivery action.

### 3.4 Boxes (`#view-boxes`)
- **Summary Cards**: `Boxes`, `Crabs growing`, `Empty boxes`, `Avg weight`, `Avg age` (uniform light-orange `#FFF3E0` cards on a clean white background; no gray strip behind `.stats`).
- **Rack Grid (`1–N`, default `40`, max `500`)**:
  - Fixed uniform tile height (`96px`) across all boxes.
  - **5% Daily Feed**: Displayed in **grams** (`weight_g × 0.05`, e.g., `1 kg` → `50 g`) on the bottom-right of the batch row in blue (`#0284c7` / `#38bdf8`).
  - **Expected Days Due Indicator**: When `status` is `growing` or `molting` and `age >= expected_days`, the box automatically turns **yellow** (`.tile.due`, no `!` symbol or extra label).
  - Status filter pills: `All`, `Growing`, `Moulting`, `Harvest`, `Dead`, `Empty`.
- **Slide-In Box Sheet (`#sheet`)**:
  - Status (`Growing`, `Moulting`, `Harvest` [requires size], `Dead`), initial weight (kg), stocking date, **Expected days (water to mud)**, sex, species, batch no., purchase cost (₹), source, **Growth log**, and notes.
  - *(Moults section removed from the box sheet UI.)*
  - Move crab to another box (`#bmove-modal`).
  - Mobile footer buttons arranged in a **2×2 grid** (`z-index: 81`, above bottom navigation bar).

### 3.5 Harvest (`#view-harvest`)
- **Harvest Lots Sub-tab**:
  - Summary cards: `Crabs harvested`, `Net weight`, `Rejected`, `Revenue`, `Avg weight`, `Avg days in box`, `Boxes in Harvest`, `Survival`.
  - Fixed-width styled table (`min-width: 1060px`) with pill badges for Boxes, Rejected (with tooltip for reason), Size, and emerald Revenue.
  - **Log / Edit Harvest Modal**: Box picker (for boxes in `Harvest` status), total weight, price (`₹/kg`), **post-harvest rejection** (`rejected_count`, `rejected_weight_g`, `rejection_reason`), buyer, notes, and document attachments.
  - On harvest save: snapshots selected boxes into `harvest_items`, empties the boxes, and frees their batch numbers.
- **Profit by Batch Sub-tab**:
  - Uses net accepted weight:
    - `net_weight_g = max(0, total_weight_g - rejected_weight_g)`
    - `selling_price = price_per_kg × (net_weight_g / 1000) × (item.final_weight_g / sum_lot_final_weight_g)`
    - `profit = selling_price - buying_price`

### 3.6 Community (`#info`)
- **Community Chat**: Topic-filtered public Q&A (`Medicine & Health`, `Water Quality`, `Feeding`, `General`) with a **Message** button on posts to start a private chat.
- **Personal Chat**: Direct messaging with contacts (horizontal scrollable contact strip on mobile). Stored in `localStorage` (`crab_personal_chat_v1`).

### 3.7 Parameters (`#parameters`)
- **Dynamic Scaling** from **30 crabs / 1,000 L baseline** (independent of stocked box count; defaults to `30` with quick presets `30`, `60`, `90`, `120`):
  - **Charts & Capacity Bars**: System Capacity Scaling vs 30-crab baseline + Artificial Sea Water composition bars.
  - **Equipment & Filtration**: Water Volume (`1,000 L`), Submersible Pump (`6,000 LPH` / `200 LPH/crab`), Aeration (`3 L/min/crab` = `90 LPM`; motor baseline noted as `60 LPM · 60 W`), Mechanical Filter (`300 L` / `210 L` unit), Biological Filter (`600 L`), MBBR Media (`10–15 kg`), and **UV Filter (`25 W · 1,000 LPH`)**.
  - **Water Quality Targets & Regulation**: pH (`8.0–8.8`, `NaHCO3` `100 g/1,000 L`, `Vinegar` `80 ml/1,000 L`), Salinity (`5–30 ppt`, ideal `15 ppt`), Alkalinity (`180 ppm`), Ammonia (`0.01 ppm`, MBBR), Nitrate (`15 ppm`), Nitrite (`10 ppm`, nitrification bacteria `10 g/1,000 L`), Turbidity (`200`), Dissolved Oxygen (`6 ppm`), Temperature (`26–30 °C`).
  - **Water Making Flow**: `Step 1: pH Check` → `Step 2: Chlorination` (`100 g` bleaching powder in `10 L` / `1,000 L`, rest 12–24 hrs) → `Step 3: Dechlorination` (`1.6 mg` sodium thiosulfate per mg chlorine, aerate 2–4 hrs to `0 ppm`) → `Step 4: Salting`.
  - **Salting (Artificial Sea Water / 1,000 L)**: `MgSO4` `1.5 kg`, `MgCl2` `1.2 kg`, `KCl` `300 g`, `CaCl2` `500 g`, `NaCl` `15 kg` (wait 4 days).
  - **Quarantine**: `1 pinch` in `10 L` (`2 ppm` = `2 mg/L`).

### 3.8 Settings & App Download
- **Logo**: Upload custom logo (full-stretch in header and login card; when no logo is set, the header text stays hidden).
- **Number of boxes**: `1–500`.
- **Appearance**: Light / Dark mode toggle (`crab_theme`).
- **Web-only `📱 APK` Button**: Opens modal with **Download for Android (.apk)** (`/apk/android_app/crab_farming.apk`) and **iOS App (Coming Soon, disabled)**.
- **Offline App Settings**: Also displays current **Device ID / License status**, **Enter new license**, **Export Backup (JSON)**, and **Restore Backup**.

---

## 4. Mobile UI Design (`@media (max-width: 768px)`)

Changes apply **strictly to mobile** while leaving desktop/web untouched:
- **Bottom Navigation Bar**: Fixed frosted 6-tab bar (`Monitor`, `Inventory`, `Boxes`, `Harvest`, `Chat`, `Params` using `🎛️` icon) with safe-area padding.
- **Dark Ocean Header**: Deep navy-to-ocean gradient (`#0b3a75` → `#0d4fa0` → `#0284c7`) with SVG waves and crisp vector door-arrow **Log Out** icon.
- **Ocean Dashboard Background**: Soft calming light-blue/aqua gradient with subtle layered SVG waves.
- **Mockup-Style Section Headers**: Deep ocean-blue sub-tab banners and 3-column action cards in Inventory and Harvest.
- **Uniform Statistic Cards**: Light orange (`#FFF3E0`, border `#FFE0B2`) across **Boxes**, **Inventory**, and **Harvest**.
- **Modals & Box Sheet**: Slide-up bottom sheets (`z-index: 85`) with sticky footer actions so buttons are never hidden behind the bottom bar.
- **Personal Chat**: Horizontal scrollable contacts strip + flexible composer + bounded message feed.

---

## 5. Online Backend API Endpoints (`server/routes/*`)

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/sync/status` | `GET` | Healthcheck (`{ synced, engine, time }`) |
| `/api/auth/login` | `POST` | Email/mobile + password → `{ token, user }` |
| `/api/auth/register` | `POST` | Create user account |
| `/api/auth/send-otp` / `verify-otp` | `POST` | Mobile OTP flow |
| `/api/auth/me` / `users` | `GET` | Current user / owner user list |
| `/api/settings` | `GET` / `PUT` | Farm settings & logo |
| `/api/species` | `GET` / `POST` | Species list |
| `/api/inventory` | `GET` | Crabs (`?filter=all\|stock\|moved`) |
| `/api/inventory/deliveries` | `GET` / `DELETE /:id` | Deliveries list / remove |
| `/api/inventory/used-batches` | `GET` | Active batch numbers map |
| `/api/inventory/receive` | `POST` | Log delivery with per-crab `expected_days` |
| `/api/inventory/:id` | `PUT` / `DELETE` | Update / remove crab |
| `/api/inventory/move` | `POST` | Move stocked crabs to boxes |
| `/api/boxes` / `/api/boxes/:num` | `GET` / `PUT` / `DELETE` | Box records (incl. `expected_days`) |
| `/api/boxes/:num/move` | `POST` | Move crab to another box |
| `/api/harvests` / `/:id` | `GET` / `POST` / `PUT` / `DELETE` | Harvest lots (incl. rejection fields) |
| `/api/harvests/:id/files` | `POST` / `DELETE /:fileId` | Upload / remove documents |
| `/api/harvests/profit` | `GET` | Profit by batch (net of rejected weight) |
| `/api/monitor/readings` | `GET` / `POST` | Water telemetry readings (manual / IoT) |
| `/api/monitor/import` | `POST` | Bulk CSV readings import |
| `/api/export/*` | `GET` | CSV exports (`boxes`, `inventory`, `deliveries`, `harvest`, `profit`, `readings`) |
| `/apk/android_app/crab_farming.apk` | `GET` | Direct Android APK download |

---

## 6. Database Schema (`server/db/sqlite.js`)

Tables:
- `users`, `otps`, `settings` (`app_title`, `farm_name`, `logo_url`, `box_count`, `temp_min/max`, `ph_min/max`), `species`, `batch_numbers_in_use`
- `deliveries` → `inventory_crabs` (incl. `expected_days`)
- `boxes` (incl. `expected_days`) → `box_weights`, `box_moults`, `box_moves`
- `harvests` (incl. `rejected_count`, `rejected_weight_g`, `rejection_reason`) → `harvest_items`, `harvest_files`
- `monitor_readings`

> Note on `data/crab_register.json`: When running on SQLite, live reads/writes go only to `data/crab_register.sqlite`. The JSON file is only used for initial seeding (if SQLite has 0 users) or as a fallback engine if SQLite fails to initialize.

---

## 7. Monthly License System (`farm-offline-app` + `farm-license-tool`)

### 7.1 Cryptographic Design
- **Algorithm**: ECDSA P-256 with SHA-256 (`ieee-p1363` signature encoding for WebCrypto `SubtleCrypto`).
- **Private Key**: `farm-license-tool/keys/private.pem` — stays strictly on the admin/license server.
- **Public Key**: Only `public.jwk.json` is embedded in `farm-offline-app/www/js/license.js`.
- **Token Format**: `CRAB1-<grouped base64url(payload).base64url(sig)>`
  - Payload: `{ v: 1, c: clientName, d: deviceId, i: issuedISO, e: expiresISO, b: blockedBool }`

### 7.2 Device Storage Keys (`farm-offline-app` `localStorage`)
- `crab_offline_device_id_v1` — generated once as `CRAB-XXXX-XXXX`
- `crab_offline_license_code_v1` — active signed `CRAB1-...` code
- `crab_offline_last_seen_ms_v1` — anti-rollback clock timestamp (if `now + 60000 < last_seen`, treated as expired)
- `crab_offline_revoked_at_ms_v1` — latest block token `issuedAt` timestamp (rejects reusing any older pre-block code even while offline)

### 7.3 Remote Block & Auto-Renewal Flow
- **`farm-license-tool/server.js`** (port `process.env.PORT || 4545`, host `0.0.0.0`):
  - **Admin Routes (Session Login Page `/login` + `HttpOnly` Cookie, or Basic Auth via `ADMIN_USER` / `ADMIN_PASS`)**: `/`, `/api/clients`, `DELETE /api/clients/:deviceId`, `/api/generate`, `/api/app-version`, `/api/app-version/history`, `DELETE /api/app-version/history/:index`. Public auth routes: `GET /login`, `POST /api/login`, `POST /api/logout`.
  - **Public Route (for client phones)**:
    - `GET /licenses/<DEVICE_ID>.json` → reads `farm-license-tool/clients.json` and returns `{ deviceId, code, blocked }` with CORS and `Cache-Control: no-store`.
    - `GET /app-version.json` → returns `{ versionCode, versionName, apkUrl, notes, forceUpdate }` from `farm-license-tool/app-version.json` for in-app update notifications (`#app-update-modal` in `farm-offline-app`).
    - `GET /downloads/<file>.apk` → serves APKs directly from `farm-license-tool/downloads/` with `Content-Type: application/vnd.android.package-archive` (no Google Drive login needed).
  - **Admin Console UI (`http://127.0.0.1:4545`)**: Organized sidebar dashboard with 3 views (**Dashboard**, **Clients** with search/status filter, and **App Updates** with live release preview and paginated **Version History** table), **+ Generate License** popup modal (`#generate-modal`), toast notifications, responsive mobile drawer, and dynamic host status indicator.
  - **Admin App Update Card**: Set `Version Code`, `Version Name`, `APK Download URL`, `Release Notes`, and `Force Update` inside `http://127.0.0.1:4545` (`POST /api/app-version`), with a paginated **Version History** table (5 per page, Prev/Next, and per-row **Delete** via `DELETE /api/app-version/history/:index` backed by `farm-license-tool/app-version-history.json`).
- **`farm-offline-app`** checks `enforceLicenseGate()`:
  - On app startup, on resume (`visibilitychange`), every **60 seconds**, and immediately when tapping **Check Renewal Online**.
  - When **blocked** or **expired**: hides main app and shows `#view-license` with **Enter new license** and **Export Backup Data (JSON)** (never deletes data).
  - When **renewed/unblocked**: automatically restores `#main-app` (no login screen or blank screen).
- **No CSV Export in Offline App**: All **Export CSV** buttons (`Inventory`, `Boxes`, `Harvest`) were removed from `farm-offline-app`; backups use JSON export/restore instead.
- **No User Login in Offline App**: `farm-offline-app` has no login screen, logout button, or user accounts dependency—once the license is valid, it opens directly into the dashboard with the **Settings** button aligned to the top-right (online web app & original `android/` app still keep login/JWT auth untouched).
- **Important Pre-Release Checklist**:
  - `LICENSE_SERVER_BASE` in `farm-offline-app/www/js/license.js` is set to **`https://license.bmaker.in`** (live AWS EC2 license portal with Let's Encrypt HTTPS). Remember to set strong `ADMIN_USER` / `ADMIN_PASS` env vars on EC2.

---

## 8. Running & Building Commands

```bash
# 1. Start Online Web App (BE + FE on port 3000)
npm start

# 2. Start Private License Server (port 4545, login: admin / admin123)
cd farm-license-tool && npm start

# 3. Sync & Open Online Android WebView App
npm run cap:sync
npm run cap:android

# 4. Sync & Open Standalone Offline Android App
cd farm-offline-app
npm run cap:sync
npm run cap:android

# 5. Build Debug APK (run inside android/ or farm-offline-app/android/)
.\gradlew.bat assembleDebug
```

*(Note: Project uses Node `v20.10.0` with **Capacitor v6.2.x**. Do not upgrade Capacitor CLI to v9+ without upgrading Node to v24+.)*

---

## 9. Deployment Notes
- **EC2 / VPS Hosting (Web App)**: Install Node.js 20, `build-essential`, `python3`, `nginx`, `pm2`; run `npm ci --omit=dev` on Linux; configure `.env` (`PORT`, strong `JWT_SECRET`, `DB_TYPE=sqlite`, `UPLOAD_DIR=./uploads`); keep `data/` and `uploads/` on persistent disk; proxy port `80/443` → `3000` with `client_max_body_size 25M;`.
- **Hosting `farm-license-tool` Separately**: Set strong `ADMIN_USER` & `ADMIN_PASS` env vars, keep `keys/private.pem` & `clients.json` persistent and backed up, and put behind HTTPS.

---

## 10. Changelog
- **2026-12-29**: Bumped `farm-offline-app` to `versionCode: 14` (`versionName: "1.5.9"`) in `www/js/license.js` and `android/app/build.gradle`: mixed-size Harvest grouping with per-crab `Accept` / `Reject` / `Back to Box` & per-size mandatory Total ₹ pricing (optional B-grade ₹), 100-box compact grid with weight search & bulk tagging, Dashboard Revenue chart exact rupee bar labels & zoom controls, searchable case-insensitive Buyer & Seller history dropdowns, immediate Seller/Received date refresh on Inventory save, `Dead` status box-clear confirmation pop-up preserving mortality history, and Box/Monitor UI cleanups.
- **2026-12-27**: Bumped `farm-offline-app` to `versionCode: 13` (`versionName: "1.5.8"`) in `www/js/license.js` and `android/app/build.gradle` with **Multi-Phone Cloud Team Sync** ready for APK release.
- **2026-12-27**: Polished unified `farm-license-tool/server.js` UI (`input[type=search]` styling, `.pill.exp`/`.pill.off` colors, `.mod-chk` sensor chips, responsive form stacking, and single topbar `Refresh` button).
- **2026-12-27**: Unified **IoT Controllers** (`#view-iot`, `/api/iot-admin/*`) and **Cloud Team Sync** (`#view-sync`, `/api/sync-admin/*`) directly into the License Portal sidebar (`farm-license-tool/server.js`), and added `PUT /api/admin/farms/:farmId` (Edit Farm Group, max seats, owner, Join PIN) + clean async SQLite handle close before file unlink on delete (`farm-sync-server/server.js`, `test-sync.js`).
- **2026-12-27**: Added **Option A Multi-Phone Cloud Team Sync** (`farm-sync-server/` on port `4570` + `farm-offline-app/www/js/offline-db.js`, `app.js`, `index.html`): per-farm isolated SQLite WAL databases (`data/farms/<FARM_ID>.sqlite`) with LRU handle eviction (max 15 open DBs), license verification + seat limits (`maxDevices`), collision-free per-phone record IDs, offline mutation outbox queue, automatic 8s incremental sync across multiple phones, and Settings → Cloud Team Sync UI.
- **2026-12-27**: Added custom Crab + IoT Wi-Fi signal SVG favicon (`/favicon.svg` and `/favicon.ico`) and header brand badge to `farm-iot-server/server.js` (`iot.bmaker.in`).
- **2026-12-27**: Bumped `farm-offline-app` to `versionCode: 12` (`versionName: "1.5.7"`) in `www/js/license.js` and `android/app/build.gradle`, fixed `fetchIotState()` in `farm-offline-app/www/js/app.js` to persist updated controller names/roles via `saveIotConfig(cfg)`, prevented duplicate `name`/`roleLabel` display in `#iot-devices-list`, and prioritized `d.name` for telemetry history labels.
- **2026-12-27**: Updated ESP32 firmware ([crab_farm_iot.ino](file:///c:/Users/Beinex%20Consulting/Pictures/Bharath/Crab_farming/farm-iot-esp32/crab_farm_iot/crab_farm_iot.ino)) for combined **Water Temp (`GPIO 4`) + ZJS201 Water Flow (`GPIO 22` / `D22`)**: added `ENABLE_TEMP_SENSOR` & `FLOW_USE_PULLUP` (`3V3` mode), DS18B20 auto-recovery on `nan`, and verbose Serial output showing `Flow L/h`, raw `pulses`, and `http.errorToString(code)`.
- **2026-12-27**: Added `GET /` & `/login` session authentication (`farm_iot_session` cookie + Basic Auth support, `HEAD /` and `HEAD /admin`) to `farm-iot-server/server.js` so visiting `https://iot.bmaker.in` lands directly on the IoT Hub Sign-In / Client List Console, and fixed `#q-search` browser autofill (`type="search"`, `autocomplete="off"`, dynamic `#la-pass` slot, Clear button).
- **2026-12-27**: Updated `/admin` IoT console (`farm-iot-server/server.js`) to **license-backed 2-level client drill-down**: added `GET /api/admin/clients` syncing official registered clients exclusively from `license.bmaker.in/api/clients` (with local `clients.json` fallback), Level 1 Client List showing license status & controller counts, and Level 2 per-client workspace where controllers are added directly under the chosen client.
- **2026-12-27**: Added **controller purpose/role tagging** (`modules`, `roleLabel`) and **client-wise grouped `/admin` console** (`farm-iot-server/server.js`, `farm-offline-app/www/js/app.js`): auto-captures `clientName` from verified app licenses on pairing (`POST /api/iot/pair`), adds `PUT /api/admin/devices/:iotId` to edit Client Name, License Device ID, Box Label, and Modules, revamps `/admin` into expandable Client Farm Cards with KPI summary and search, and displays `roleLabel` inside the mobile `#iot-pair-modal` controller list.
- **2026-12-27**: Moved all IoT controller setup, status, and multi-controller switching (`IOT-1001`, `IOT-1002`, `All Combined`) into the Monitor-only top-right header button `#btn-iot-hdr` (`farm-offline-app/www/index.html`, `css/style.css`, `js/app.js`), removing the inline Monitor bars and displaying each sensor's controller tag (`IOT-1001` / `IOT-1002`) directly inside active gauge cards.
- **2026-12-27**: Fixed `decodeLicensePayload()` in `farm-iot-server/server.js` to strip the `CRAB1-` prefix and formatting dashes before base64-decoding license payloads from `license.bmaker.in`.
- **2026-12-26**: Updated `farm-iot-esp32/crab_farm_iot/crab_farm_iot.ino` (`beginIoTHttp`) to automatically support both local `http://` (`WiFiClient`) and production `https://` (`WiFiClientSecure`) URLs for seamless local Wi-Fi testing and EC2 deployment.
- **2026-12-26**: Added full **Option A Cloud ESP32 IoT System** (`farm-iot-server/`, `farm-iot-esp32/`, and `farm-offline-app/`): created `farm-iot-server/server.js` (port `4560`, license-verified multi-client pairing, rolling history, command/ack queue, and `/admin` console), `farm-iot-server/sim-esp32.js` virtual ESP32 test simulator, Arduino IDE sketches (`temp_test/temp_test.ino` for DS18B20 bench test + `crab_farm_iot/crab_farm_iot.ino` with WiFiManager, DS18B20, optional Hall flow & relays), and mobile Monitor pairing (`#iot-pair-modal`, `#mon-live-bar`, `Not Connected` state for unattached probes).
- **2026-12-26**: Bumped `farm-offline-app` to `versionCode: 11` (`versionName: "1.5.6"`) in `www/js/license.js` and `android/app/build.gradle`.
- **2026-12-26**: Fixed duplicate `#box-range` filter dropdown bug in `farm-offline-app/www/js/app.js` when switching to >50 / 500 boxes (`renderBoxRangeSelect` was setting `sel.hidden = false` while `ensureCustomSelectWrap` returned early without re-hiding the native `<select>`).
- **2026-12-25**: Bumped `farm-offline-app` to `versionCode: 10` (`versionName: "1.5.5"`) in `www/js/license.js` and `android/app/build.gradle`.
- **2026-12-25**: Added live **App Version** tracking in the License Portal (`farm-offline-app/www/js/license.js` & `farm-license-tool/server.js`): mobile `checkOnlineUpdate()` appends `&v=<versionName>&vc=<versionCode>` on `GET /licenses/<DEVICE_ID>.json`, `recordClientPing()` persists `appVersion`, `appVersionCode`, and `lastSeenAt` in `clients.json` (preserved across edits/renewals/blocks), and the portal **Recent Clients** and **Saved Clients** tables show green/amber/gray **App Version** pills with search support.
- **2026-12-25**: Bumped `farm-offline-app` to `versionCode: 9` (`versionName: "1.5.4"`) in `www/js/license.js` and `android/app/build.gradle`.
- **2026-12-25**: Restricted the `#btn-params` header icon button (`farm-offline-app/www/index.html`, `css/style.css`, `js/app.js`) so it only appears on **Dashboard** and **Parameters**, keeping other tabs' headers uncluttered with only Settings.
- **2026-12-25**: Added Option A **Coming Soon · IoT Module** hero banner (`.mon-cs-banner`) and `SAMPLE PREVIEW` badges (`.mon-sample-badge`, `.mon-sample-pill`) to the **Monitor** tab (`farm-offline-app/www/index.html`, `css/style.css`) so users clearly see live IoT monitoring is upcoming while gauges and controls remain visible as interactive preview UI.
- **2026-12-25**: Fixed `#btn-params` toggle navigation in `farm-offline-app/www/js/app.js` (`S.lastTab`) so switching back from **Parameters** returns to whichever tab the user came from (e.g. **Dashboard**) instead of hardcoding `#boxes`.
- **2026-12-25**: Reverted the iPhone glossy SVG icon revamp on `#tabs` back to the clean emoji bottom bar UI (keeping **Dashboard** last right after **Chat**).
- **2026-12-25**: Moved **Dashboard** (`#dashboard`) tab to the last position right after **Chat** in `#tabs` (`farm-offline-app/www/index.html`).
- **2026-12-25**: Added interactive **Dashboard** tab (`#dashboard` / `#view-dashboard`) with zero-dependency pure-SVG charts (`farm-offline-app/www/index.html`, `css/style.css`, `js/app.js`) and permanent mortality history (`dead_logs` + `CrabApi.getDeadLogs()` in `www/js/offline-db.js` that retains dead crab records even after clearing boxes): timeframe pills (`7 Days`, `30 Days`, `6 Months`, `All Time`), KPI strip (`Revenue`, `Net profit`, `Dead crabs`, `Mortality loss`, `Survival rate`), grouped Revenue/Cost/Profit bar chart, Survival Donut + Dead Crabs over time + Recent Dead Crab Records list, and Top Buyers & Top Suppliers rankings; moved **Params** (`#parameters`) to header button `#btn-params` so bottom nav stays at 6 tabs.
- **2026-12-25**: Added **Edit** client action & modal (`#edit-client-modal`, `PUT /api/clients/:deviceId`) in `farm-license-tool/server.js` so admin can edit a saved client's **Client Name**, **Device ID**, **Expiry Date & Time**, and **Blocked** status (re-signing its license record cleanly).
- **2026-12-25**: Bumped `farm-offline-app` to `versionCode: 8` (`versionName: "1.5.3"`) in `www/js/license.js` and `android/app/build.gradle`.
- **2026-12-25**: Adjusted `#tabs a .nav-unread-badge` mobile position (`top: 3px` → `top: 11px`, `right: 5px`) in `farm-offline-app/www/css/style.css` so the unread count badge sits lower toward the middle of the bottom Chat button.
- **2026-12-25**: Redesigned mobile **Personal Chat** (`data-mob-dm="list|chat"` in `farm-offline-app/www/index.html`, `style.css`, `app.js`) into a WhatsApp-style vertical **People List** with initial avatars, last-message previews, green unread badges, and `›` chevrons — tapping any person opens their full conversation with a `←` Back button.
- **2026-12-25**: Hid the side scrollbar on mobile `#view-info .info-chat-feed` (`scrollbar-width: none`, `::-webkit-scrollbar { display: none }`) in `farm-offline-app/www/css/style.css` while keeping touch scrolling active.
- **2026-12-25**: Made the mobile Chat header (`Chat` + **Community Chat / Personal Chat** toggle), topic filter pills, and composer stay pinned at top/bottom (`@media (max-width: 768px)` flex layout in `farm-offline-app/www/css/style.css`), so only the message feed scrolls and users never have to scroll up to switch between Community and Personal Chat.
- **2026-12-25**: Added `scrollChatToBottom()` in `farm-offline-app/www/js/app.js` so opening Community or Personal Chat with no unread messages scrolls to the last message on mobile (document scroll) as well as desktop.
- **2026-12-25**: Added color-coded topic tags (`Water Quality`, `Feeding`, `Medicine & Health`, `General`) on Community Chat messages (`data-topic` attribute in `app.js` + light/dark palette rules in `style.css`).
- **2026-12-25**: Added WhatsApp-style **Unread Messages separator pill** (`.chat-unread-divider`, e.g. `3 UNREAD MESSAGES`) and automatic scroll straight to the unread divider in both **Community Chat** and **Personal Chat** (`farm-offline-app/www/css/style.css`, `app.js`); clears automatically on tab/thread switch.
- **2026-12-25**: Added WhatsApp-style **unread chat badges & smart open** across `farm-chat-server/server.js` (`GET /api/chat/unread`) and `farm-offline-app/` (`#chat-nav-badge` on bottom Chat tab, `#chat-comm-badge` & `#chat-dm-badge` mode badges, per-contact `.dm-unread-badge` sorting unread senders to top, `crab_chat_seen_v1` tracking, 15s background unread check, and auto-jump straight to unread DM/Community thread on tapping Chat).
- **2026-12-24**: Bumped `farm-offline-app` to `versionCode: 7` (`versionName: "1.5.2"`) in `www/js/license.js` and `android/app/build.gradle` (signed release build).
- **2026-12-24**: Upgraded **all** remaining `<select>` dropdowns in `farm-offline-app/` (`#box-range`, `#info-chat-topic`, `#f-species`, `#rc-species`, `#cr-species`, and table `Rows:` page-size selects, in addition to `#f-size` & `#h-grade`) to the unified custom `.size-dd` dropdown UI (`syncCustomSelect()` in `app.js`, with auto-flip upward opening and dark mode support).
- **2026-12-24**: Updated crab size dropdowns (`#f-size` & `#h-grade` in `farm-offline-app/www/index.html` and `app.js`) to the 5 market grades (**Local / Small (GL)** `200 g – 350 g`, **Medium (M)** `350 g – 500 g`, **Big / Large (L)** `500 g – 750 g`, **Extra Large (XL)** `750 g – 1 kg`, **Jumbo / XXL** `1 kg – 2+ kg`), with automatic size suggestion from weight on Harvest status and legacy-value fallback for older records.
- **2026-12-24**: Bumped `farm-offline-app` to `versionCode: 6` (`versionName: "1.5.1"`) in `www/js/license.js` and `android/app/build.gradle` (signed release build).
- **2026-12-24**: Updated `gen()` in `farm-license-tool/server.js` so blocking a device skips the generated-code popup (`showResult(data)`) and just closes the modal, refreshes the client list, and shows a toast; generated-code popup now only opens for license generation and **Set Expiry**.
- **2026-12-24**: Simplified the subtitle (`#lic-msg` in `farm-offline-app/www/js/app.js`) under **Subscription Blocked** and **Subscription Expired** headings to show only **`Please contact admin.`**.
- **2026-12-24**: Removed the `All` filter chip from the Inventory table (`#i-chips` in `farm-offline-app/www/js/app.js`), leaving only **In stock** and **Moved**.
- **2026-12-24**: Updated Inventory summary KPIs (`#i-stats` & `#i-stats-mob` in `farm-offline-app/www/js/app.js`) to show **Total crabs received**, **Total weight received**, **Avg weight**, **Total cost**, and **Empty boxes** calculated across all received crabs (`S.inventory`) instead of only in-stock crabs.
- **2026-12-24**: Removed client name and expiry date from the subscription blocked/expired screen footer (`#lic-meta` in `farm-offline-app/www/js/app.js`), showing `"Your saved farm data is safe on this device."` instead.
- **2026-12-24**: Cleared Box search (`S.q`, `#search`) and Box status filter (`S.filter = 'all'`) automatically when switching away from the Boxes tab (`route()` in `farm-offline-app/www/js/app.js`).
- **2026-12-24**: Updated subscription blocked & expired messages in `farm-offline-app/www/js/app.js` and `www/js/license.js` from `"contact me"` to **`"contact admin"`** (and showed `status.reason` / `Status: Blocked` properly when blocked).
- **2026-12-24**: Added customizable **Box Naming Format** (`box_format`, `box_format_mode`, `box_group_size`) in `farm-offline-app/` (`offline-db.js`, `index.html`, `style.css`, `app.js`): supports both **Option A** (same prefix `A1, A2…` / `Z1, Z2…`) and **Option B** (next letter per `N` boxes `A1–A50, B1–B50…`) with live Settings preview, while keeping internal `box_no` (`1–1000`) untouched across Boxes grid, range selector, search, Box/Move modals, Inventory, and Harvest.
- **2026-12-24**: Restored **Community Chat / Personal Chat** toggle inside the dark navy header (`padding-bottom: 84px`, `#info-mode-tabs` `margin: -70px 0 26px`) while keeping `.info-chat-shell` `gap: 4px` so the topic filter pills sit cleanly right below the header (`@media (max-width: 768px)` in `farm-offline-app/www/css/style.css`).
- **2026-12-24**: Fixed long unbroken message text overflowing into `Sent` and `Delete` columns in **Chat Control** (`farm-license-tool/server.js`) using `overflow-wrap:anywhere;word-break:break-word` inside a `max-width:340px` cell wrapper.
- **2026-12-24**: Added **Chat Control** admin tab in `farm-license-tool/server.js` (proxied `/api/chat-admin/*` → `CHAT_SERVER_BASE` with 5-row paginated Community Messages & Chat Members tables, Delete message, Mute/Unmute member, Clear All Community, Clear All DMs) and corresponding admin endpoints (`GET /api/admin/overview`, `DELETE /api/admin/community/clear`, `DELETE /api/admin/dm/clear`) in `farm-chat-server/server.js`.
- **2026-12-24**: Bumped `farm-offline-app` to `versionCode: 5` (`versionName: "1.5"`) in `www/js/license.js` and `android/app/build.gradle` (signed release build).
- **2026-12-24**: Removed remaining Personal Chat placeholder text (`Dr. Nair (Aquaculture Vet)`) from `farm-offline-app/www/index.html` and removed the sample-contact local DM fallback from `farm-offline-app/www/js/app.js`.
- **2026-12-24**: Updated `#chat-nick-modal` cancel behavior in `farm-offline-app/www/js/app.js` so cancelling keeps the user on the Chat page (still blocking message sending until a nickname is set).
- **2026-12-24**: Made chat nickname **mandatory & unique** (case-insensitive) before chatting in both `farm-offline-app/` (`#chat-nick-modal`, `crab_chat_nickname_v1`, verifies uniqueness online via `POST /api/chat/profile`, editable nickname pill in Community & Personal Chat) and `farm-chat-server/server.js` (requires `2–24` char unique nickname on `/api/chat/profile`, `/api/chat/community`, and `/api/chat/dm`; `deviceId` remains used for license validation).
- **2026-12-24**: Increased Community Chat retention limit (`MAX_COMMUNITY_KEEP`) in `farm-chat-server/server.js` from `500` to **`1,000`** messages.
- **2026-12-24**: Added inline crab SVG favicon (`GET /favicon.svg` & `/favicon.ico`) to both the login screen and admin console in `farm-license-tool/server.js` (public, zero external files).
- **2026-12-24**: Removed all hardcoded dummy contacts & sample messages from **Community Chat** and **Personal Chat** in `farm-offline-app/www/js/app.js` (bumped cache keys to `v2` and added empty-state message for Personal Chat).
- **2026-12-24**: Built standalone zero-dependency **`farm-chat-server/`** (`package.json`, `server.js`, port `4550`, isolated `data/chat.json` gitignored) and wired **`farm-offline-app/www/js/app.js`** Community & Personal Chat to **`https://chat.bmaker.in`** with license-verified posting, 2s rate limiting, 500-char limit, admin moderation endpoints (`DELETE /api/admin/community/:id`, `POST /api/admin/mute`), offline `localStorage` caching, and smart 5s polling (active only while Chat tab is open).
- **2026-12-24**: Replaced the **Release Notes** input in `farm-license-tool/server.js` with a rich text editor (`B`, *I*, <u>U</u>, bullet list, numbered list, `H3`, `Clear`) with safe HTML allowlist sanitization on both server & mobile (`farm-offline-app/www/js/app.js` + `.upd-notes-rich` in `style.css`), so formatted release notes display identically inside the mobile update popup.
- **2026-12-24**: Bumped `farm-offline-app` to `versionCode: 4` (`versionName: "1.4"`) in `www/js/license.js` and `android/app/build.gradle` (signed release build).
- **2026-12-24**: Aligned native Android splash badge (`splash_crab.xml`: centered `112dp × 112dp` `#0E4282` rounded square + crab icon on `#0B2545`) with `#app-splash` (`top: calc(50% + ...)` positioning for text & loader) so launch transitions seamlessly from the exact same centered crab badge with zero blank screen and zero jump.
- **2026-12-24**: Added `res/values-v31/styles.xml` with `android:windowSplashScreenAnimatedIcon="@drawable/splash_transparent"` and `#0B2545` background for Android 12–16 (API 31–37) so the OS hides the static duplicate launcher icon before the animated splash renders.
- **2026-12-24**: Eliminated double-logo flash on launch in `farm-offline-app/`: switched native pre-WebView splash (`styles.xml`, `splash_crab.xml`, `splash_transparent.xml`) to seamless solid `#0B2545` so tapping the app icon transitions directly into the animated **Option F · Minimal Tide** splash screen.
- **2026-12-24**: Added **Option F · Minimal Tide** animated launch splash (`#app-splash`) inside `farm-offline-app/` (`www/assets/crab-logo.png`, `www/index.html`, `www/css/style.css`, `www/js/app.js`) with real crab icon, **`Crab Farm`** / **`Register`** wordmark, drifting ocean waves, hairline shimmer loader, and smooth zoom-fade exit.
- **2026-12-24**: Renamed user-facing display name in `farm-offline-app/` to **`Crab Farm`** (`strings.xml`, `capacitor.config.json`, `www/index.html`, `www/js/app.js`). Internal package ID `com.crabfarm.offline` kept untouched.
- **2026-12-24**: Hardened **Export Backup** in `farm-offline-app/www/js/app.js` with timestamped filenames (`CrabFarm/crab-farm-backup-YYYY-MM-DD_HHMMSS.json`) and automatic fallback (`DOCUMENTS` → `EXTERNAL` → `DATA`) to prevent Android Scoped Storage / file-collision errors.
- **2026-12-24**: Bumped `farm-offline-app` to `versionCode: 3` (`versionName: "1.3"`) in `www/js/license.js` and `android/app/build.gradle` (signed release build).
- **2026-12-24**: Revamped the mobile **Chat** screen (`@media (max-width: 768px)`) in `farm-offline-app/` (`www/index.html`, `www/css/style.css`) to match the mockup: overlapping `Community / Personal` segmented toggle inside the dark navy header, scrollbar-free topic filter pills, rounded white message cards, and sticky bottom composer with `Post in` topic dropdown pill, rounded input, and circular burnt-orange paper-plane **Send** button. Desktop layout untouched.
- **2026-12-24**: Added **50-box range selector** dropdown (`#box-range`: `Boxes 1–50`, `Boxes 51–100`, …) next to **Find box no.** in `farm-offline-app/` (auto-shown when `box_count > 50`; searching ignores the range).
- **2026-12-24**: Increased the maximum box count limit in `farm-offline-app/` from `500` to **`1,000`** (`www/index.html`, `www/js/app.js`, `www/js/offline-db.js`).
- **2026-12-24**: Locked background page scrolling (`overflow: hidden; overscroll-behavior: none;`) whenever any modal or `#sheet` (including Settings) is open inside `farm-offline-app/www/css/style.css`.
- **2026-12-24**: Removed `Client: ...` from the license status line inside Settings (`#s-lic-info`) in `farm-offline-app/www/js/app.js` (now shows only `Device ID · Valid until ...`).
- **2026-12-24**: Removed the **Logo** upload option from Settings (`www/index.html`) and removed auto-focus on `#s-count` inside `openSettingsModal()` (`www/js/app.js`) so opening Settings no longer pops up the mobile keypad (`farm-offline-app/`).
- **2026-12-24**: Renamed **Export Backup (JSON)** / **Export Backup Data (JSON)** buttons to **Export Backup** in `farm-offline-app/www/index.html`.
- **2026-12-24**: Fixed missing `downloadText()` helper in `farm-offline-app/www/js/app.js` for **Export Backup (JSON)** — saves natively to Android **Documents** folder via `@capacitor/filesystem` with `<a download>` browser fallback.
- **2026-12-24**: Fixed 20–60s cold-start hang and blue Capacitor splash screen in `farm-offline-app/`: added 4s `AbortController` timeout (`fetchWithTimeout`) in `www/js/license.js`, made `enforceLicenseGate(true)` check local license first and sync online in the background (`www/js/app.js`), and replaced the default blue Capacitor launch splash with our custom crab icon on `#0B3A75` (`res/drawable/splash_crab.xml` + `res/values/styles.xml`).
- **2026-12-24**: Updated archive folder in `farm-license-tool/server.js` to `downloads/app-versions/` (plural) to match the existing folder name.
- **2026-12-24**: Auto-archived previous `downloads/app.apk` on new upload in `farm-license-tool/server.js` → moved to `downloads/app-version/apk_<prev_version_name>.apk` (adds timestamp suffix if that filename already exists).
- **2026-12-24**: Added direct **browser APK upload** (`POST /api/upload-apk`, `GET /api/apk-info`, progress bar UI) inside `farm-license-tool/server.js` → **App Updates** saving to `downloads/app.apk` (max 100 MB), and set default APK URL to **`https://license.bmaker.in/downloads/app.apk`**.
- **2026-12-23**: Bumped `farm-offline-app` to `versionCode: 2` (`versionName: "1.2"`) in `www/js/license.js` and `android/app/build.gradle` (ready for production APK release on `https://license.bmaker.in`).
- **2026-12-23**: Removed the seller suggestion `<datalist id="rc-sellers">` dropdown and disabled browser autocomplete on `#rc-seller` in `farm-offline-app` (`www/index.html` & `www/js/app.js`).
- **2026-12-23**: Updated `LICENSE_SERVER_BASE` in `farm-offline-app/www/js/license.js` and `apkUrl` in `farm-license-tool/app-version.json` from local test URLs (`10.0.2.2:4545` / `127.0.0.1:4545`) to production **`https://license.bmaker.in`** (hosted on AWS EC2 with Nginx + Certbot HTTPS).
- **2026-12-23**: Applied the same clean horizontal-scroll table styling to **Harvest** (`#h-wrap`, hiding `#h-cards-mob`) on mobile inside `farm-offline-app/www/css/style.css`.
- **2026-12-23**: Restored the clean horizontal-scroll **Inventory** table on mobile inside `farm-offline-app/www/css/style.css` (bordered rounded white table, underlined blue `BATCH NO.`, `Swipe table for more →` hint, `20px` checkboxes) while hiding `#i-cards-mob`. All other UI elements untouched.
- **2026-12-23**: Added **`Move to boxes (N) →`** right inside the mobile Inventory selection bar (`#i-sel-bar-mob`) when `In stock` crabs are selected (alongside `Cancel` and `Delete`), and hid the duplicate `#i-crabs-info` text above the card on mobile (`farm-offline-app/`).
- **2026-12-23**: Unified selection-based **Delete** UX across both mobile **Inventory** and **Harvest** in `farm-offline-app/`: removed the always-visible per-card `Delete` button on Harvest lot cards and added `#h-sel-bar-mob` so **Delete** only appears in the contextual bottom bar (`X selected`, `Cancel`, `Delete`) when ≥1 checkbox is selected.
- **2026-12-23**: Updated mobile **Harvest** & **Inventory** layouts in `farm-offline-app/` (`@media (max-width: 768px)`) to match the new PDF mockups: combined Inventory floating summary card (`Stock cost` + `Empty boxes` footer), compact 2-row Harvest metrics grid (`Rejected / Avg weight / Days in box` + `Boxes in harvest / Survival`), mobile card lists replacing horizontal-scroll tables (`#i-cards-mob` with `Select all` & status pills, `#h-cards-mob` with `Lot N` & outlined red `Delete` button), and contextual bottom selection bar (`X selected`, `Cancel`, `Delete`). Desktop layout untouched.
- **2026-12-23**: Fixed mobile bottom CTA bar overlap & alignment in `farm-offline-app/www/css/style.css` (raised `bottom` above `#tabs` to `calc(84px + env(safe-area-inset-bottom))`, `z-index: 45`, centered `+ Log harvest` / `+ Receive crabs`, removed stray `::after` chevron).
- **2026-12-23**: Implemented the matching **Inventory** & **Harvest** mobile UI mockups strictly inside `farm-offline-app/` (`@media (max-width: 768px)`): overlapping 3-column white summary cards (`#i-stats-mob`, `#h-stats-mob`), segmented dark-navy sub-tab bars (`#i-subtabs`, `#h-subtabs`), vertical divider key-value metric cards (`#i-kv-mob`, `#h-kv-mob`), soft empty-state banners, rounded filter pills, and fixed bottom action bars (`+ Receive crabs` / `Move to boxes →` and `+ Log harvest`). Desktop layout untouched.
- **2026-12-23**: Reverted the one-time demo seed data from `farm-offline-app/www/js/offline-db.js`.
- **2026-12-23**: Fixed mobile **Boxes** UI glitches in `farm-offline-app` (hidden hero title override, duplicate gear icon on `#btn-settings::before`, tall `flex-basis: 190px` search box, and sticky `.top` clipping `#stats-mob`) and extended the dynamic dark navy hero header + clean card/pill styling across all 6 sections (`Monitor`, `Inventory`, `Boxes`, `Harvest`, `Chat`, `Params`). Desktop layout untouched.
- **2026-12-23**: Redesigned the **Boxes** screen mobile UI (`@media (max-width: 768px)`) strictly inside `farm-offline-app/` (`www/index.html`, `www/js/app.js`, `www/css/style.css`): dark navy rounded header (`#0b1f3a`) with **Boxes** title + sliders Settings button, overlapping white floating summary card with progress bar (`#stats-mob`), pill search input, scrollbar-free filter chips, soft info banner, dashed 2-column empty box cards, and light-blue active bottom nav pill. Desktop layout untouched.
- **2026-12-23**: Upgraded `farm-license-tool/server.js` auth from browser Basic Auth popup to a branded **Login Page** (`GET /login`) with `HttpOnly; SameSite=Lax` session cookies (`POST /api/login`, `POST /api/logout`, timing-safe compare, sidebar **Sign Out** button). All 3 mobile endpoints (`/licenses/<DEVICE_ID>.json`, `/app-version.json`, `/downloads/<file>.apk`) remain public.
- **2026-12-23**: Moved **Generate License** out of the sidebar into a popup modal (`#generate-modal`) in `farm-license-tool/server.js`, triggered by **+ Generate License** buttons at the top of **Recent Clients**, **Saved Clients**, top bar, and Quick Actions.
- **2026-12-23**: Added per-row **Delete** button (with confirmation prompt) to **Recent Clients** and **Saved Clients** tables in `farm-license-tool/server.js`, backed by `DELETE /api/clients/:deviceId` (updates `clients.json`).
- **2026-12-23**: Added pagination (5 rows/page with Previous/Next controls) to **Recent Clients** and **Saved Clients** in `farm-license-tool/server.js`, so all 3 portal tables (**Recent Clients**, **Saved Clients**, **Version History**) are paginated.
- **2026-12-23**: Set `farm-offline-app` version to `versionCode: 1` (`versionName: "1.1"`) in `www/js/license.js` and `android/app/build.gradle`.
- **2026-12-23**: Bumped `farm-offline-app` to `versionCode: 4` (`versionName: "1.4"`) in `www/js/license.js` and `android/app/build.gradle` (ready for Android Studio APK build).
- **2026-12-23**: Removed the **Check Renewal Online (bmaker.in)** button and handler from the license lock screen in `farm-offline-app` (`www/index.html` & `www/js/app.js`); automatic background online checks on startup, resume, and every 60s remain active.
- **2026-12-23**: Fixed revoked-code reuse loophole in `farm-offline-app` (`license.js` & `app.js`): recorded `crab_offline_revoked_at_ms_v1` when blocked (rejecting older pre-block codes even offline), verified online block status inside `activate()`, and cleared `#lic-code-input` after blocked/successful activation.
- **2026-12-23**: Replaced the **Renew 1 mo** button in the **Recent Clients** and **Saved Clients** tables (`farm-license-tool/server.js`) with a **Set Expiry** button that opens a modal using the same Date + `Hour / Minute / AM-PM` + preset picker.
- **2026-12-23**: Upgraded the **Expiry Date & Time** UI in `farm-license-tool/server.js` from `datetime-local` to a split Date calendar + `Hour / Minute / AM-PM` dropdown pickers with a live preview banner.
- **2026-12-23**: Replaced the **Months Paid** input in `farm-license-tool` (`signer.js` & `server.js`) with an exact **Expiry Date & Time** (`datetime-local`) picker and quick presets (`+1 Hour`, `+1 Day`, `+1 Week`, `+1 Month`, `+1 Year`); displayed date & time in client status badges and generated output (no `farm-offline-app` changes needed).
- **2026-12-23**: Added pagination (5 rows/page with Previous/Next controls) and per-row **Delete** (`DELETE /api/app-version/history/:index`) to the **Version History** table in `farm-license-tool/server.js`; fixed first-save duplication ordering in `saveAppVersion()`.
- **2026-12-23**: Redesigned the `farm-license-tool` admin UI (`http://127.0.0.1:4545`) with a dark slate sidebar (**Dashboard**, **Generate License**, **Clients**, **App Updates**), KPI cards, search/filter bar, live release preview, toast notifications, HTML escaping, and responsive mobile drawer.
- **2026-12-23**: Added **Version History** tracking table inside `farm-license-tool` (`app-version-history.json`, `GET /api/app-version/history`) so every published `versionCode` is logged.
- **2026-12-22**: Bumped `farm-offline-app` to `versionCode: 2` (`versionName: "1.1"`), rebuilt APK, and published it to `farm-license-tool/downloads/crab_farming.apk`.
- **2026-12-22**: Added native `AppUpdaterPlugin.java` in `farm-offline-app/android` (`REQUEST_INSTALL_PACKAGES` + `FileProvider`) so tapping **Update Now** downloads the APK inside the app with a progress bar and launches Android's installer directly (no Chrome redirect).
- **2026-12-22**: Added direct APK download route (`GET /downloads/<file>.apk`) to `farm-license-tool/server.js` serving files from `farm-license-tool/downloads/` so in-app updates download directly without Google Drive.
- **2026-12-22**: Added `runUpdateCheck()` to the 60-second background interval in `farm-offline-app/www/js/app.js` so already-open apps detect APK updates automatically.
- **2026-12-22**: Added in-app **"New Update Available — Download"** prompt powered by `farm-license-tool` (`GET /app-version.json` + **App Update Broadcast** admin card + `#app-update-modal` in `farm-offline-app`).
- **2026-12-22**: Removed all CSV export buttons and handlers from `farm-offline-app` (Inventory, Boxes, Harvest) and adjusted mobile action button grids accordingly; online web app and original `android/` app untouched.
- **2026-12-22**: Aligned the **Settings** button to the top-right in `farm-offline-app/www/css/style.css`.
- **2026-12-22**: Removed login screen, logout button, and all user/auth dependencies from `farm-offline-app` only (online web app and original `android/` WebView app untouched); app now opens directly to the dashboard once the license is valid.
- **2026-12-22**: Added `project_document.md` living documentation and workspace update rule; added `farm-license-tool` `clients.json` history, Basic Auth, and live `GET /licenses/<DEVICE_ID>.json`; fixed blank-screen bug on license auto-renewal in `farm-offline-app/www/js/app.js`; created `farm-offline-app` & `farm-license-tool`.
- **2026-12-20–21**: Built Capacitor v6 Android wrapper, custom crab launcher icon, mobile-only native UI (bottom nav, dark ocean header, ocean background, bottom-sheet modals, 2×2 box footer, uniform `#FFF3E0` stat cards), fixed personal chat on mobile, added web-only APK download modal (`/apk/android_app/crab_farming.apk`).
- **2026-12-14–18**: Added `expected_days` (water to mud) with yellow due highlight, removed Moults UI and Move-to-Boxes Expected days input, added full-stretch custom logo in Settings (removed App title/Farm name text from header), moved Monitor tab first.
- **2026-11–12**: Added Parameters section (dynamic 30-crab / 1,000 L scaling, charts, 4-step Water Making Flow, 25 W · 1,000 LPH UV filter), 5% daily feed in grams on boxes, and post-harvest rejection handling & net profit calculations.
