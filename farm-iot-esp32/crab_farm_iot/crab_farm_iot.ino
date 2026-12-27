/*
 * Crab Farm - Production Cloud IoT Controller (ESP32 Arduino)
 * -----------------------------------------------------------
 * Connects DS18B20 Water Temp (+ optional Hall Water Flow & Relays) to https://iot.bmaker.in
 *
 * Arduino IDE Libraries Required (Manage Libraries):
 *   1. OneWire (by Paul Stoffregen)
 *   2. DallasTemperature (by Miles Burton)
 *   3. WiFiManager (by tzapu)
 *   4. ArduinoJson (by Benoit Blanchon, v6 or v7)
 *
 * First-Time Farm Wi-Fi Setup:
 *   Power on -> Connect phone to Wi-Fi hotspot "CrabFarm-IOT-1001" (pass: crabfarm123)
 *   Pick your farm Wi-Fi & save. Hold BOOT button (GPIO 0) 5 sec to reset Wi-Fi.
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WiFiManager.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <ArduinoJson.h>

// ===================== DEVICE CREDENTIALS =====================
// Match these with https://iot.bmaker.in/admin (or your local test server IP)
const char* IOT_ID          = "IOT-1002";
const char* DEVICE_SECRET   = "crab_iot_bc4563339c50617a76d39585";
const char* SERVER_BASE_URL = "https://iot.bmaker.in";
const char* SENSOR_LABEL    = "Water Temprature";

// ===================== HARDWARE OPTIONS =======================
#define ENABLE_TEMP_SENSOR    true   // DS18B20 Temperature probe on GPIO 4
#define TEMP_PIN              4      // DS18B20 Data -> GPIO 4
#define USE_INTERNAL_PULLUP   true   // Set false once physical 4.7k/10k pull-up resistor is fitted

#define ENABLE_FLOW_SENSOR    true   // ZJS201 / YF-S201 Hall flow sensor on D22 (GPIO 22)
#define FLOW_PIN              22     // Hall sensor pulse -> D22 (via 10k series resistor on 3V3, or 10k/20k divider on 5V)
#define FLOW_USE_PULLUP       true   // true when powered at 3V3; set false if using 5V + 10k/20k divider to GND
#define FLOW_CALIBRATION      7.5    // ZJS201 / YF-S201 = 7.5 (450 pulses/L; adjust if calibrated)

#define ENABLE_RELAYS         false  // Set true once 4-ch opto-relay module is wired
#define RELAY_FLOW_PIN        16
#define RELAY_CLEAN_PIN       17
#define RELAY_AIR_PIN         18
#define RELAY_LEVEL_PIN       19
#define RELAY_ACTIVE_LOW      true   // Most Arduino 5V relay boards turn ON at LOW

#define WIFI_RESET_BTN_PIN    0      // ESP32 BOOT button
#define TELEMETRY_INTERVAL_MS 10000  // Send readings every 10s
#define CMD_POLL_INTERVAL_MS  4000   // Poll pending pump commands every 4s
#define MAX_CLEAN_MS          180000 // Safety auto-stop for jet flush (3 minutes)

OneWire oneWire(TEMP_PIN);
DallasTemperature tempSensors(&oneWire);

volatile unsigned long flowPulses = 0;
void IRAM_ATTR onFlowPulse() {
  flowPulses++;
}

unsigned long lastTelemetryMs = 0;
unsigned long lastCmdPollMs = 0;
unsigned long cleanStartedMs = 0;
unsigned long bootHoldStartMs = 0;

bool actFlowOn = true;
String actFlowLevel = "Medium";
bool actCleanRunning = false;
bool actAirOn = true;
String actAirMode = "Standard";
String actWaterLevel = "Medium";

void writeRelayPin(int pin, bool on) {
  if (!ENABLE_RELAYS) return;
  digitalWrite(pin, RELAY_ACTIVE_LOW ? (on ? LOW : HIGH) : (on ? HIGH : LOW));
}

void syncRelays() {
  writeRelayPin(RELAY_FLOW_PIN, actFlowOn);
  writeRelayPin(RELAY_CLEAN_PIN, actCleanRunning);
  writeRelayPin(RELAY_AIR_PIN, actAirOn);
  writeRelayPin(RELAY_LEVEL_PIN, actWaterLevel == "High");
}

float readWaterTempC() {
  if (!ENABLE_TEMP_SENSOR) return NAN;
  if (tempSensors.getDeviceCount() == 0) {
    if (USE_INTERNAL_PULLUP) pinMode(TEMP_PIN, INPUT_PULLUP);
    tempSensors.begin();
  }
  tempSensors.requestTemperatures();
  float t = tempSensors.getTempCByIndex(0);
  if (t == DEVICE_DISCONNECTED_C || t < -50.0 || t > 85.0) {
    return NAN;
  }
  return round(t * 100.0) / 100.0;
}

float readFlowLph(unsigned long elapsedMs, unsigned long& outPulses) {
  outPulses = 0;
  if (!ENABLE_FLOW_SENSOR) return NAN;
  noInterrupts();
  outPulses = flowPulses;
  flowPulses = 0;
  interrupts();
  if (elapsedMs == 0) return 0.0;
  float secs = elapsedMs / 1000.0;
  float lpm = (outPulses / secs) / FLOW_CALIBRATION;
  return round(lpm * 60.0);
}

bool beginIoTHttp(HTTPClient& http, WiFiClient& plainClient, WiFiClientSecure& secClient, const String& url) {
  if (url.startsWith("https://")) {
    secClient.setInsecure();
    return http.begin(secClient, url);
  }
  return http.begin(plainClient, url);
}

void sendCommandAck(long cmdId, const char* statusStr) {
  if (WiFi.status() != WL_CONNECTED) return;
  WiFiClient plainClient;
  WiFiClientSecure secClient;
  HTTPClient http;
  String url = String(SERVER_BASE_URL) + "/api/device/ack";
  if (!beginIoTHttp(http, plainClient, secClient, url)) return;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-IOT-ID", IOT_ID);
  http.addHeader("X-IOT-KEY", DEVICE_SECRET);

  JsonDocument doc;
  doc["commandId"] = cmdId;
  doc["status"] = statusStr;
  JsonObject act = doc["actuators"].to<JsonObject>();
  act["flow"]["on"] = actFlowOn;
  act["flow"]["level"] = actFlowLevel;
  act["clean"]["running"] = actCleanRunning;
  act["air"]["on"] = actAirOn;
  act["air"]["mode"] = actAirMode;
  act["level"]["level"] = actWaterLevel;

  String body;
  serializeJson(doc, body);
  http.POST(body);
  http.end();
}

void processCommandsArray(JsonArray cmds) {
  for (JsonObject c : cmds) {
    long cmdId = c["id"] | 0L;
    String target = c["target"] | "";
    JsonObject p = c["payload"];

    if (target == "flow") {
      if (p["on"].is<bool>()) actFlowOn = p["on"].as<bool>();
      if (p["level"].is<const char*>()) actFlowLevel = p["level"].as<String>();
    } else if (target == "air") {
      if (p["on"].is<bool>()) actAirOn = p["on"].as<bool>();
      if (p["mode"].is<const char*>()) actAirMode = p["mode"].as<String>();
    } else if (target == "level") {
      if (p["level"].is<const char*>()) actWaterLevel = p["level"].as<String>();
    } else if (target == "clean") {
      String action = p["action"] | "";
      if (action == "start") {
        actCleanRunning = true;
        cleanStartedMs = millis();
      } else {
        actCleanRunning = false;
      }
    }
    syncRelays();
    if (cmdId > 0) sendCommandAck(cmdId, "applied");
  }
}

void postTelemetry(unsigned long elapsedMs) {
  if (WiFi.status() != WL_CONNECTED) return;

  float tempC = readWaterTempC();
  unsigned long pulses = 0;
  float flowLph = readFlowLph(elapsedMs, pulses);

  WiFiClient plainClient;
  WiFiClientSecure secClient;
  HTTPClient http;
  String url = String(SERVER_BASE_URL) + "/api/device/telemetry";
  if (!beginIoTHttp(http, plainClient, secClient, url)) {
    Serial.printf("[HTTP] Invalid URL: %s\n", url.c_str());
    return;
  }
  http.setTimeout(5000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-IOT-ID", IOT_ID);
  http.addHeader("X-IOT-KEY", DEVICE_SECRET);

  JsonDocument doc;
  doc["sensorName"] = SENSOR_LABEL;
  if (!isnan(tempC)) doc["temp"] = tempC; else doc["temp"] = nullptr;
  if (!isnan(flowLph)) doc["flow_lph"] = flowLph; else doc["flow_lph"] = nullptr;
  doc["ph"] = nullptr;
  doc["do"] = nullptr;
  doc["salinity"] = nullptr;
  doc["nh3"] = nullptr;

  JsonObject act = doc["actuators"].to<JsonObject>();
  act["flow"]["on"] = actFlowOn;
  act["flow"]["level"] = actFlowLevel;
  act["clean"]["running"] = actCleanRunning;
  act["air"]["on"] = actAirOn;
  act["air"]["mode"] = actAirMode;
  act["level"]["level"] = actWaterLevel;

  String body;
  serializeJson(doc, body);
  int code = http.POST(body);
  Serial.printf("[Telemetry] HTTP %d | Temp: %.2f C | Flow: %.1f L/h (%lu pulses)\n",
                code, tempC, isnan(flowLph) ? 0.0 : flowLph, pulses);
  if (code < 0) {
    Serial.printf("[HTTP Error] %s -> %s\n", url.c_str(), http.errorToString(code).c_str());
  } else if (isnan(tempC) && ENABLE_TEMP_SENSOR) {
    Serial.printf("[Temp Debug] DS18B20 found on GPIO %d: %d\n", TEMP_PIN, tempSensors.getDeviceCount());
  }

  if (code == 200) {
    String resp = http.getString();
    JsonDocument resDoc;
    if (!deserializeJson(resDoc, resp) && resDoc["commands"].is<JsonArray>()) {
      processCommandsArray(resDoc["commands"].as<JsonArray>());
    }
  }
  http.end();
}

void pollCommands() {
  if (WiFi.status() != WL_CONNECTED) return;
  WiFiClient plainClient;
  WiFiClientSecure secClient;
  HTTPClient http;
  String url = String(SERVER_BASE_URL) + "/api/device/commands";
  if (!beginIoTHttp(http, plainClient, secClient, url)) return;
  http.setTimeout(4000);
  http.addHeader("X-IOT-ID", IOT_ID);
  http.addHeader("X-IOT-KEY", DEVICE_SECRET);

  int code = http.GET();
  if (code == 200) {
    String resp = http.getString();
    JsonDocument resDoc;
    if (!deserializeJson(resDoc, resp) && resDoc["commands"].is<JsonArray>()) {
      processCommandsArray(resDoc["commands"].as<JsonArray>());
    }
  }
  http.end();
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== Crab Farm IoT Controller Starting ===");

  pinMode(WIFI_RESET_BTN_PIN, INPUT_PULLUP);
  if (ENABLE_TEMP_SENSOR) {
    if (USE_INTERNAL_PULLUP) pinMode(TEMP_PIN, INPUT_PULLUP);
    tempSensors.begin();
    Serial.printf("DS18B20 sensors found on GPIO %d: %d\n", TEMP_PIN, tempSensors.getDeviceCount());
  }

  if (ENABLE_FLOW_SENSOR) {
    pinMode(FLOW_PIN, FLOW_USE_PULLUP ? INPUT_PULLUP : INPUT);
    attachInterrupt(digitalPinToInterrupt(FLOW_PIN), onFlowPulse, FALLING);
    Serial.printf("Flow sensor (ZJS201) enabled on GPIO %d (pullup=%s, cal=%.1f)\n",
                  FLOW_PIN, FLOW_USE_PULLUP ? "ON" : "OFF", (double)FLOW_CALIBRATION);
  }
  if (ENABLE_RELAYS) {
    pinMode(RELAY_FLOW_PIN, OUTPUT);
    pinMode(RELAY_CLEAN_PIN, OUTPUT);
    pinMode(RELAY_AIR_PIN, OUTPUT);
    pinMode(RELAY_LEVEL_PIN, OUTPUT);
    syncRelays();
  }

  WiFiManager wm;
  wm.setConfigPortalTimeout(180);
  String apName = String("CrabFarm-") + IOT_ID;
  if (!wm.autoConnect(apName.c_str(), "crabfarm123")) {
    Serial.println("Wi-Fi portal timeout, continuing & retrying...");
  } else {
    Serial.print("Connected to Wi-Fi! IP: ");
    Serial.println(WiFi.localIP());
  }

  postTelemetry(0);
  lastTelemetryMs = millis();
  lastCmdPollMs = millis();
}

void loop() {
  unsigned long now = millis();

  // Hold BOOT button 5 seconds to clear saved Wi-Fi and reopen setup hotspot
  if (digitalRead(WIFI_RESET_BTN_PIN) == LOW) {
    if (bootHoldStartMs == 0) bootHoldStartMs = now;
    if (now - bootHoldStartMs >= 5000) {
      Serial.println("Resetting saved Wi-Fi credentials...");
      WiFiManager wm;
      wm.resetSettings();
      ESP.restart();
    }
  } else {
    bootHoldStartMs = 0;
  }

  // Hardware safety cutoff for Jet Flush
  if (actCleanRunning && (now - cleanStartedMs >= MAX_CLEAN_MS)) {
    actCleanRunning = false;
    syncRelays();
    Serial.println("[SAFETY] Max clean timer reached; flush valve closed.");
  }

  if (now - lastTelemetryMs >= TELEMETRY_INTERVAL_MS) {
    unsigned long elapsed = now - lastTelemetryMs;
    lastTelemetryMs = now;
    postTelemetry(elapsed);
  } else if (now - lastCmdPollMs >= CMD_POLL_INTERVAL_MS) {
    lastCmdPollMs = now;
    pollCommands();
  }

  delay(50);
}
