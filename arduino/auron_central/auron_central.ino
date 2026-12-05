#include <SPI.h>
#include <MFRC522.h>
#include <Servo.h>
#include <DHT.h>

// RC522: SDA/SS=D9, RST=D8, SCK=D13, MOSI=D11, MISO=D12, alimentação 3,3 V.
// Servo SG90 (trava): sinal D6. HC-SR04: TRIG=A1, ECHO=A2. Buzzer/LED: D3.
const uint8_t PIN_SS = 9;
const uint8_t PIN_RST = 8;
const uint8_t PIN_ETH_CS = 10;
const uint8_t PIN_SD_CS = 4;
const uint8_t PIN_OUT = 3;
const uint8_t PIN_SERVO = 6;
const uint8_t PIN_DHT = 7;
const uint8_t PIN_TRIG = A1;
const uint8_t PIN_ECHO = A2;
const uint8_t PIN_RAIN = A0;
const int ANGLE_OPEN = 150;
const int ANGLE_LOCKED = 30;

MFRC522 rfid(PIN_SS, PIN_RST);
Servo servo;
DHT dht(PIN_DHT, DHT11);
String lastUid = "";
unsigned long lastSeenMs = 0;
unsigned long lastDistanceMs = 0;
unsigned long lastTemperatureMs = 0;
unsigned long lastRainMs = 0;
enum DoorState { DOOR_UNKNOWN, DOOR_OPEN, DOOR_CLOSED };
DoorState doorState = DOOR_UNKNOWN;

void sendEvent(const __FlashStringHelper *name, const __FlashStringHelper *status) {
  Serial.print(F("{\"type\":\"test\",\"name\":\""));
  Serial.print(name);
  Serial.print(F("\",\"status\":\""));
  Serial.print(status);
  Serial.println(F("\"}"));
}

void sendVersion() {
  const byte version = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  const bool ok = version == 0x91 || version == 0x92 || version == 0x88 || version == 0xB2;
  Serial.print(F("{\"type\":\"test\",\"name\":\"rfid\",\"status\":\"version\",\"ok\":"));
  Serial.print(ok ? F("true") : F("false"));
  Serial.print(F(",\"version\":\""));
  Serial.print(version, HEX);
  Serial.println(F("\"}"));
}

// O volume muda a largura do pulso (duty) da onda quadrada: pulso mais curto = som mais baixo.
const uint8_t DUTY_BY_LEVEL[] = {2, 6, 14, 28, 50};
uint8_t volumeLevel = 3;

void playTone(unsigned int freq, unsigned int ms) {
  const unsigned long period = 1000000UL / freq;
  unsigned long high = period * DUTY_BY_LEVEL[volumeLevel - 1] / 100;
  if (high < 4) high = 4;
  const unsigned long cycles = (unsigned long)freq * ms / 1000;
  for (unsigned long i = 0; i < cycles; i++) {
    digitalWrite(PIN_OUT, HIGH);
    delayMicroseconds(high);
    digitalWrite(PIN_OUT, LOW);
    delayMicroseconds(period - high);
  }
}

void beep() {
  playTone(2000, 120);
  delay(40);
  playTone(2600, 160);
}

void playMelody() {
  const unsigned int notes[] = {523, 659, 784, 1047, 784, 1047};
  for (uint8_t i = 0; i < 6; i++) {
    playTone(notes[i], i == 5 ? 450 : 220);
    delay(30);
  }
}

// ---------- Sons de alerta (comando 'y' + dígito 0–9) ----------

void sweep(unsigned int from, unsigned int to, unsigned int totalMs) {
  const int steps = totalMs / 15;
  for (int i = 0; i <= steps; i++) {
    playTone(from + (long)(to - (long)from) * i / steps, 15);
  }
}

void playAlertSound(uint8_t sound) {
  switch (sound) {
    case 0:  // Bipe duplo
      playTone(2000, 120); delay(40); playTone(2600, 160);
      break;
    case 1:  // Sirene
      for (uint8_t i = 0; i < 2; i++) { sweep(600, 1500, 450); sweep(1500, 600, 450); }
      break;
    case 2:  // Alarme rápido
      for (uint8_t i = 0; i < 5; i++) { playTone(2800, 70); delay(60); }
      break;
    case 3:  // Campainha (dim-dom)
      playTone(1319, 320); delay(30); playTone(1047, 520);
      break;
    case 4:  // Subida
      { const unsigned int n[] = {523, 659, 784, 1047}; for (uint8_t i = 0; i < 4; i++) { playTone(n[i], 140); delay(20); } }
      break;
    case 5:  // Descida
      { const unsigned int n[] = {1047, 784, 659, 523}; for (uint8_t i = 0; i < 4; i++) { playTone(n[i], 140); delay(20); } }
      break;
    case 6:  // Alerta grave
      for (uint8_t i = 0; i < 3; i++) { playTone(440, 300); delay(150); }
      break;
    case 7:  // Pássaro
      for (uint8_t i = 0; i < 6; i++) { sweep(2800, 3600, 60); delay(30); }
      break;
    case 8:  // Viatura (uí-ú)
      for (uint8_t i = 0; i < 4; i++) { playTone(950, 220); playTone(1350, 220); }
      break;
    case 9:  // Bipe longo
      playTone(1500, 800);
      break;
  }
}

void sendDoorState() {
  if (doorState == DOOR_OPEN) {
    sendEvent(F("door"), F("open"));
  } else if (doorState == DOOR_CLOSED) {
    sendEvent(F("door"), F("closed"));
  } else {
    sendEvent(F("door"), F("unknown"));
  }
}

void toggleDoor() {
  const bool opening = doorState != DOOR_OPEN;
  servo.attach(PIN_SERVO);
  servo.write(opening ? ANGLE_OPEN : ANGLE_LOCKED);
  delay(600);
  servo.detach();
  doorState = opening ? DOOR_OPEN : DOOR_CLOSED;
  sendDoorState();
}

void sendDistance() {
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  const unsigned long duration = pulseIn(PIN_ECHO, HIGH, 25000UL);
  if (duration == 0) {
    Serial.println(F("{\"type\":\"distance\",\"cm\":null}"));
  } else {
    Serial.print(F("{\"type\":\"distance\",\"cm\":"));
    Serial.print(duration * 0.0343f / 2.0f, 1);
    Serial.println(F("}"));
  }
}

void sendRain() {
  Serial.print(F("{\"type\":\"rain\",\"value\":"));
  Serial.print(analogRead(PIN_RAIN));
  Serial.println(F("}"));
}

void sendTemperature() {
  const float humidity = dht.readHumidity();
  const float temperature = dht.readTemperature();
  if (isnan(humidity) || isnan(temperature)) {
    Serial.println(F("{\"type\":\"climate\",\"status\":\"error\"}"));
    return;
  }
  Serial.print(F("{\"type\":\"climate\",\"status\":\"ok\",\"temperature\":"));
  Serial.print(temperature, 1);
  Serial.print(F(",\"humidity\":"));
  Serial.print(humidity, 1);
  Serial.println(F("}"));
}

void handleCommand(char command) {
  if (command == 'i') {
    sendEvent(F("ping"), F("ok"));
  } else if (command == 'z') {
    playMelody();
    sendEvent(F("beep"), F("done"));
  } else if (command == 'y') {
    // Próximo byte = número do som. Espera até 200 ms por ele.
    const unsigned long start = millis();
    while (!Serial.available() && millis() - start < 200) {}
    const char digit = Serial.available() ? Serial.read() : '0';
    if (digit >= '0' && digit <= '9') {
      playAlertSound(digit - '0');
      sendEvent(F("alert"), F("done"));
    }
  } else if (command >= '1' && command <= '5') {
    volumeLevel = command - '0';
    beep();
    sendEvent(F("volume"), F("set"));
  } else if (command == 'd') {
    digitalWrite(PIN_OUT, HIGH);
    delay(3000);
    digitalWrite(PIN_OUT, LOW);
    sendEvent(F("led"), F("done"));
  } else if (command == 'm') {
    toggleDoor();
    sendEvent(F("servo"), F("done"));
  } else if (command == 'q') {
    sendDoorState();
  } else if (command == 'v') {
    rfid.PCD_Init();
    delay(50);
    sendVersion();
    sendDoorState();
  }
}

void setup() {
  Serial.begin(9600);
  pinMode(PIN_OUT, OUTPUT);
  digitalWrite(PIN_OUT, LOW);
  pinMode(PIN_TRIG, OUTPUT);
  pinMode(PIN_ECHO, INPUT);
  pinMode(PIN_ETH_CS, OUTPUT);
  digitalWrite(PIN_ETH_CS, HIGH);
  pinMode(PIN_SD_CS, OUTPUT);
  digitalWrite(PIN_SD_CS, HIGH);
  SPI.begin();
  dht.begin();
  rfid.PCD_Init();
  delay(50);
  sendVersion();
}

void loop() {
  if (Serial.available()) {
    handleCommand(Serial.read());
  }

  if (millis() - lastDistanceMs > 500) {
    lastDistanceMs = millis();
    sendDistance();
  }

  if (millis() - lastTemperatureMs >= 3000) {
    lastTemperatureMs = millis();
    sendTemperature();
  }

  if (millis() - lastRainMs >= 3000) {
    lastRainMs = millis();
    sendRain();
  }

  byte atqa[2];
  byte atqaSize = sizeof(atqa);
  MFRC522::StatusCode status = rfid.PICC_WakeupA(atqa, &atqaSize);
  if ((status != MFRC522::STATUS_OK && status != MFRC522::STATUS_COLLISION) || !rfid.PICC_ReadCardSerial()) {
    if (millis() - lastSeenMs > 800) lastUid = "";
    return;
  }

  String uid = "";
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (i) uid += ':';
    if (rfid.uid.uidByte[i] < 0x10) uid += '0';
    uid += String(rfid.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  if (uid != lastUid) {
    Serial.print(F("{\"type\":\"test\",\"name\":\"rfid\",\"status\":\"card\",\"uid\":\""));
    Serial.print(uid);
    Serial.println(F("\",\"kind\":\"MIFARE\"}"));
    beep();
    toggleDoor();
  }
  lastUid = uid;
  lastSeenMs = millis();
}
