/*
 * Crab Farm - Step 1 Hardware Bench Test: ESP32 + DS18B20 Water Temperature
 * -------------------------------------------------------------------------
 * Wiring (with USB UNPLUGGED while wiring!):
 *   DS18B20 Red    -> ESP32 3V3
 *   DS18B20 Black  -> ESP32 GND
 *   DS18B20 Yellow -> ESP32 GPIO 4
 *   Pull-up        -> 4.7k (or two 10k in parallel = 5k) between GPIO 4 & 3V3
 *
 * Arduino IDE Libraries Needed (Sketch -> Include Library -> Manage Libraries):
 *   1. OneWire (by Paul Stoffregen)
 *   2. DallasTemperature (by Miles Burton)
 */

#include <OneWire.h>
#include <DallasTemperature.h>

#define ONE_WIRE_BUS 4

// Set to true ONLY for short 1m table tests if you have NOT added a 4.7k/10k pull-up resistor yet.
// Set to false once you wire a physical 4.7k / 5k / 10k pull-up resistor between GPIO 4 and 3V3.
#define USE_INTERNAL_PULLUP true

OneWire oneWire(ONE_WIRE_BUS);
DallasTemperature sensors(&oneWire);

void setup() {
  Serial.begin(115200);
  delay(800);
  Serial.println("\n=== Crab Farm DS18B20 Temperature Test ===");

  if (USE_INTERNAL_PULLUP) {
    pinMode(ONE_WIRE_BUS, INPUT_PULLUP);
  }

  sensors.begin();
  int count = sensors.getDeviceCount();
  Serial.print("Probes found on GPIO 4: ");
  Serial.println(count);
  if (count == 0) {
    Serial.println("WARNING: No probe detected. Check Red->3V3, Black->GND, Yellow->GPIO4 & pull-up resistor!");
  }
}

void loop() {
  if (USE_INTERNAL_PULLUP) {
    pinMode(ONE_WIRE_BUS, INPUT_PULLUP);
  }

  sensors.requestTemperatures();
  float tempC = sensors.getTempCByIndex(0);

  if (tempC == DEVICE_DISCONNECTED_C || tempC < -50.0 || tempC > 85.0) {
    Serial.println("Error: Sensor disconnected (-127C). Add a 4.7k / 10k resistor between GPIO 4 and 3V3.");
  } else {
    Serial.print("Water Temperature: ");
    Serial.print(tempC, 2);
    Serial.println(" C");
  }

  delay(2000);
}
