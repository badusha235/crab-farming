# Crab Farm ESP32 Arduino Setup Guide

## 1. Wiring (Always Unplug USB Before Wiring!)

### DS18B20 Waterproof Temperature Probe
| Probe Wire | ESP32 Pin |
|---|---|
| **Red** (`VCC`) | `3V3` |
| **Black** (`GND`) | `GND` |
| **Yellow** *(or White)* (`DATA`) | `GPIO 4` |

**Pull-up Resistor**: Place a **`4.7 kΩ`** resistor (or **`2 × 10 kΩ` twisted in parallel = `5 kΩ`**) between `GPIO 4` and `3V3`.  
*(For quick 1m table testing without a resistor yet, `USE_INTERNAL_PULLUP` is `true` in both sketches.)*

### Hall Water Flow Sensor (`ZJS201` / `YF-S201` / `YF-B5`)
- **Running at `3V3` (`FLOW_USE_PULLUP true`)**: **Red** → `3V3`, **Black** → `GND`, **Yellow** → single `10 kΩ` resistor → **`D22` (`GPIO 22`)**.
- **Running at `5V` (`FLOW_USE_PULLUP false`)**: **Red** → `VIN` (`5V`), **Black** → `GND`, **Yellow** → voltage divider (`10 kΩ` from Sensor Yellow -> `GPIO 22`, and `20 kΩ` from `GPIO 22` -> `GND`).

---

## 2. Step-by-Step Arduino IDE Setup

1. Install **ESP32** board package (`esp32` by Espressif Systems in *Tools → Board → Boards Manager*).
2. Install Libraries (*Sketch → Include Library → Manage Libraries*):
   - **OneWire** (Paul Stoffregen)
   - **DallasTemperature** (Miles Burton)
   - **WiFiManager** (tzapu) — *for `crab_farm_iot.ino`*
   - **ArduinoJson** (Benoit Blanchon) — *for `crab_farm_iot.ino`*
3. First flash **`temp_test/temp_test.ino`** and open **Serial Monitor (`115200 baud`)** to verify live temperature readings on your desk.
4. Once `temp_test` works, paste your **`DEVICE_SECRET`** from `https://iot.bmaker.in/admin` into **`crab_farm_iot/crab_farm_iot.ino`** and upload.
5. Connect your phone to **`CrabFarm-IOT-1001`** (`crabfarm123`), choose your Wi-Fi router, and save.

---

## 3. EC2 Server Deployment (`https://iot.bmaker.in`)

```bash
cd /var/www/crab-farming
git pull origin feature/offline_mobile_application
cd farm-iot-server
pm2 start server.js --name farm-iot-server
pm2 save
```

Add an Nginx server block proxying `iot.bmaker.in` -> `http://127.0.0.1:4560`, then enable HTTPS:
```bash
sudo certbot --nginx -d iot.bmaker.in
```
