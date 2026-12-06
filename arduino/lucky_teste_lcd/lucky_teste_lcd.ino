// LUCKY - testes de fiação do LCD 16x2 (4 bits) no Uno + Ethernet Shield.
// Controlado pelo app LUCKY via ponte USB (9600 baud). Comandos: i = ping, l = LCD, p = pulsos.
// Não usa D7 para o sensor HC-SR04: D7 é a linha D6 do LCD neste teste.
#include <LiquidCrystal.h>

// RS, E, D4, D5, D6, D7  ->  A3, A4, D5, D6, D7, A0
const uint8_t PIN_RS = A3;
const uint8_t PIN_E = A4;
const uint8_t PIN_D4 = 5;
const uint8_t PIN_D5 = 6;
const uint8_t PIN_D6 = 7;
const uint8_t PIN_D7 = A0;

const uint8_t PIN_CONTRAST = 3;
uint8_t contrastLevel = 2;

LiquidCrystal lcd(PIN_RS, PIN_E, PIN_D4, PIN_D5, PIN_D6, PIN_D7);


struct TestPin {
  uint8_t arduinoPin;
  const char *arduinoName;
  const char *lcdName;
  uint8_t lcdPin;
};

const TestPin TEST_PINS[] = {
  {PIN_RS, "A3", "RS", 4},
  {PIN_E, "A4", "E", 6},
  {PIN_D4, "D5", "D4", 11},
  {PIN_D5, "D6", "D5", 12},
  {PIN_D6, "D7", "D6", 13},
  {PIN_D7, "A0", "D7", 14},
};
const uint8_t TEST_COUNT = sizeof(TEST_PINS) / sizeof(TEST_PINS[0]);
const unsigned long PULSE_MS = 2000;

void sendEvent(const __FlashStringHelper *name, const __FlashStringHelper *status) {
  Serial.print(F("{\"type\":\"test\",\"name\":\""));
  Serial.print(name);
  Serial.print(F("\",\"status\":\""));
  Serial.print(status);
  Serial.println(F("\"}"));
}

void applyContrast(uint8_t level) {
  contrastLevel = level;
  analogWrite(PIN_CONTRAST, level * 28);
  Serial.print(F("{\"type\":\"test\",\"name\":\"contrast\",\"status\":\"set\",\"level\":"));
  Serial.print(level);
  Serial.println(F("}"));
}

void lcdInit() {
  delay(50);
  lcd.begin(16, 2);
  lcd.noAutoscroll();
  lcd.display();
}

void lcdShow() {
  lcd.clear();
  delay(5);
  lcd.setCursor(0, 0);
  lcd.print(F("LUCKY OK"));
  lcd.setCursor(0, 1);
  lcd.print(F("LCD 16x2 teste"));
  sendEvent(F("lcd"), F("sent"));
}

// Só reescreve o texto; a inicialização acontece uma vez, após o ciclo de energia.
void lcdTest() {
  lcdShow();
}

// Exige o RW (pino 5 do LCD) ligado ao A2. Lê o contador de endereço do LCD (RW=1, RS=0).
const uint8_t PIN_RW = A2;

uint8_t readNibble(const uint8_t dataPins[4]) {
  digitalWrite(PIN_E, HIGH);
  delayMicroseconds(5);
  uint8_t value = 0;
  for (uint8_t i = 0; i < 4; i++) {
    value |= digitalRead(dataPins[i]) << i;
  }
  digitalWrite(PIN_E, LOW);
  delayMicroseconds(5);
  return value;
}

uint8_t readAddress(bool pullup, uint8_t &low) {
  const uint8_t dataPins[4] = {PIN_D4, PIN_D5, PIN_D6, PIN_D7};
  pinMode(PIN_RW, OUTPUT);
  digitalWrite(PIN_RW, HIGH);
  digitalWrite(PIN_RS, LOW);
  for (uint8_t i = 0; i < 4; i++) {
    pinMode(dataPins[i], pullup ? INPUT_PULLUP : INPUT);
  }
  const uint8_t high = readNibble(dataPins);
  low = readNibble(dataPins);
  digitalWrite(PIN_RW, LOW);
  return high;
}

void busyTest() {
  lcdTest();
  lcd.setCursor(5, 0);
  delay(5);
  uint8_t lowPull = 0;
  const uint8_t highPull = readAddress(true, lowPull);
  lcdInit();
  lcd.setCursor(5, 0);
  delay(5);
  uint8_t lowFloat = 0;
  const uint8_t highFloat = readAddress(false, lowFloat);
  pinMode(PIN_RW, OUTPUT);
  digitalWrite(PIN_RW, LOW);
  lcdReset();
  // Se o LCD responde, lê endereço 5 (alto 0, baixo 5) nas duas leituras.
  const bool ok = highPull == 0 && lowPull == 5 && highFloat == 0 && lowFloat == 5;
  const bool dead = highPull == 15 && lowPull == 15;
  Serial.print(F("{\"type\":\"test\",\"name\":\"busy\",\"status\":\""));
  Serial.print(ok ? F("alive") : (dead ? F("mute") : F("odd")));
  Serial.print(F("\",\"hi\":"));
  Serial.print(highPull);
  Serial.print(F(",\"lo\":"));
  Serial.print(lowPull);
  Serial.println(F("}"));
}

const uint8_t PIN_POWER = 2;

// Reset real do controlador: tira a alimentação do VDD (pino 2 do LCD ligado ao D2) e a devolve.
void lcdReset() {
  const uint8_t signals[6] = {PIN_RS, PIN_E, PIN_D4, PIN_D5, PIN_D6, PIN_D7};
  for (uint8_t i = 0; i < 6; i++) {
    pinMode(signals[i], OUTPUT);
    digitalWrite(signals[i], LOW);
  }
  pinMode(PIN_POWER, OUTPUT);
  digitalWrite(PIN_POWER, LOW);
  delay(1500);
  digitalWrite(PIN_POWER, HIGH);
  delay(300);
  lcdInit();
  lcdShow();
  sendEvent(F("reset"), F("done"));
}

void sendPulse(const TestPin &pin, const __FlashStringHelper *state) {
  Serial.print(F("{\"type\":\"test\",\"name\":\"pulse\",\"status\":\""));
  Serial.print(state);
  Serial.print(F("\",\"arduino\":\""));
  Serial.print(pin.arduinoName);
  Serial.print(F("\",\"lcd\":\""));
  Serial.print(pin.lcdName);
  Serial.print(F("\",\"lcdPin\":"));
  Serial.print(pin.lcdPin);
  Serial.println(F("}"));
}

void pulseTest() {
  sendEvent(F("pulse"), F("start"));
  for (uint8_t i = 0; i < TEST_COUNT; i++) {
    const TestPin &pin = TEST_PINS[i];
    pinMode(pin.arduinoPin, OUTPUT);
    digitalWrite(pin.arduinoPin, HIGH);
    sendPulse(pin, F("high"));
    delay(PULSE_MS);
    digitalWrite(pin.arduinoPin, LOW);
    sendPulse(pin, F("low"));
    delay(300);
  }
  sendEvent(F("pulse"), F("done"));
}

void sendSelfPin(const TestPin &pin, bool ok) {
  Serial.print(F("{\"type\":\"test\",\"name\":\"selftest\",\"status\":\"pin\",\"arduino\":\""));
  Serial.print(pin.arduinoName);
  Serial.print(F("\",\"lcd\":\""));
  Serial.print(pin.lcdName);
  Serial.print(F("\",\"lcdPin\":"));
  Serial.print(pin.lcdPin);
  Serial.print(F(",\"ok\":"));
  Serial.print(ok ? F("true") : F("false"));
  Serial.println(F("}"));
}

void sendSelfBridge(const TestPin &a, const TestPin &b) {
  Serial.print(F("{\"type\":\"test\",\"name\":\"selftest\",\"status\":\"bridge\",\"arduino\":\""));
  Serial.print(a.arduinoName);
  Serial.print(F("\",\"lcd\":\""));
  Serial.print(b.arduinoName);
  Serial.println(F("\",\"ok\":false}"));
}

// Cada pino deve ir a 5 V e a 0 V quando comandado, e dois pinos não podem estar ligados entre si.
void selfTest() {
  sendEvent(F("selftest"), F("start"));
  bool allOk = true;
  digitalWrite(PIN_CONTRAST, LOW);
  pinMode(PIN_CONTRAST, INPUT);

  for (uint8_t i = 0; i < TEST_COUNT; i++) {
    pinMode(TEST_PINS[i].arduinoPin, OUTPUT);
    digitalWrite(TEST_PINS[i].arduinoPin, HIGH);
    delay(5);
    const bool high = digitalRead(TEST_PINS[i].arduinoPin) == HIGH;
    digitalWrite(TEST_PINS[i].arduinoPin, LOW);
    delay(5);
    const bool low = digitalRead(TEST_PINS[i].arduinoPin) == LOW;
    sendSelfPin(TEST_PINS[i], high && low);
    allOk = allOk && high && low;
  }

  for (uint8_t i = 0; i < TEST_COUNT; i++) {
    for (uint8_t j = 0; j < TEST_COUNT; j++) {
      pinMode(TEST_PINS[j].arduinoPin, j == i ? OUTPUT : INPUT_PULLUP);
    }
    delay(20);
    digitalWrite(TEST_PINS[i].arduinoPin, LOW);
    delay(20);
    for (uint8_t j = i + 1; j < TEST_COUNT; j++) {
      if (digitalRead(TEST_PINS[j].arduinoPin) == LOW) {
        sendSelfBridge(TEST_PINS[i], TEST_PINS[j]);
        allOk = false;
      }
    }
  }

  pinMode(PIN_CONTRAST, OUTPUT);
  applyContrast(contrastLevel);

  Serial.print(F("{\"type\":\"test\",\"name\":\"selftest\",\"status\":\"done\",\"ok\":"));
  Serial.print(allOk ? F("true") : F("false"));
  Serial.println(F("}"));
}

const uint8_t SCAN_PINS[6] = {A3, A4, 5, 6, 7, A0};
const char *const SCAN_NAMES[6] = {"A3", "A4", "D5", "D6", "D7", "A0"};
const int SCAN_TOTAL = 720;
const unsigned long SCAN_HOLD_MS = 900;
bool scanning = false;
int scanIndex = 0;
unsigned long lastScanMs = 0;

// Converte um índice (0..719) em uma permutação dos 6 pinos: RS, E, D4, D5, D6, D7.
void permutationFor(int index, uint8_t out[6]) {
  uint8_t pool[6] = {0, 1, 2, 3, 4, 5};
  uint8_t size = 6;
  int fact = 120;
  for (uint8_t i = 0; i < 6; i++) {
    const uint8_t pick = index / fact;
    out[i] = pool[pick];
    for (uint8_t j = pick; j + 1 < size; j++) {
      pool[j] = pool[j + 1];
    }
    size--;
    index %= fact;
    if (i < 5) {
      fact /= (5 - i);
    }
  }
}

void showScan(int index) {
  uint8_t p[6];
  permutationFor(index, p);
  LiquidCrystal *probe = new LiquidCrystal(
      SCAN_PINS[p[0]], SCAN_PINS[p[1]], SCAN_PINS[p[2]], SCAN_PINS[p[3]], SCAN_PINS[p[4]],
      SCAN_PINS[p[5]]);
  probe->begin(16, 2);
  probe->clear();
  probe->print(F("LUCKY #"));
  probe->print(index);
  delete probe;

  Serial.print(F("{\"type\":\"test\",\"name\":\"scan\",\"status\":\"perm\",\"idx\":"));
  Serial.print(index);
  Serial.print(F(",\"map\":\"RS="));
  Serial.print(SCAN_NAMES[p[0]]);
  Serial.print(F(" E="));
  Serial.print(SCAN_NAMES[p[1]]);
  Serial.print(F(" D4="));
  Serial.print(SCAN_NAMES[p[2]]);
  Serial.print(F(" D5="));
  Serial.print(SCAN_NAMES[p[3]]);
  Serial.print(F(" D6="));
  Serial.print(SCAN_NAMES[p[4]]);
  Serial.print(F(" D7="));
  Serial.print(SCAN_NAMES[p[5]]);
  Serial.println(F("\"}"));
}

void setup() {
  Serial.begin(9600);
  pinMode(PIN_POWER, OUTPUT);
  digitalWrite(PIN_POWER, HIGH);
  pinMode(PIN_CONTRAST, OUTPUT);
  analogWrite(PIN_CONTRAST, contrastLevel * 28);
  delay(500);
  lcdInit();
  lcdShow();
  sendEvent(F("boot"), F("ready"));
}

void loop() {
  if (scanning && millis() - lastScanMs >= SCAN_HOLD_MS) {
    lastScanMs = millis();
    if (scanIndex >= SCAN_TOTAL) {
      scanning = false;
      sendEvent(F("scan"), F("done"));
    } else {
      showScan(scanIndex++);
    }
  }

  if (!Serial.available()) {
    return;
  }

  const char command = Serial.read();
  if (command == 'c') {
    scanning = true;
    scanIndex = 0;
    lastScanMs = 0;
    sendEvent(F("scan"), F("start"));
  } else if (command == 's') {
    scanning = false;
    sendEvent(F("scan"), F("stopped"));
  } else if (command == 'n' || command == 'b') {
    scanning = false;
    const int current = scanIndex - 1;
    int target = command == 'n' ? current + 1 : current - 1;
    target = target < 0 ? 0 : (target >= SCAN_TOTAL ? SCAN_TOTAL - 1 : target);
    showScan(target);
    scanIndex = target + 1;
  } else if (command == 'i') {
    sendEvent(F("ping"), F("ok"));
  } else if (command == 'l') {
    lcdTest();
  } else if (command >= '0' && command <= '9') {
    applyContrast(command - '0');
  } else if (command == 't') {
    selfTest();
    lcdReset();
  } else if (command == 'x') {
    lcdReset();
  } else if (command == 'r') {
    busyTest();
  } else if (command == 'p') {
    pulseTest();
    lcdReset();
  }
}
