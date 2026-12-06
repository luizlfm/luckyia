#include <SPI.h>
#include <MFRC522.h>
#include <Servo.h>

// RC522: SDA/SS=D9, RST=D8, SCK=D13, MOSI=D11, MISO=D12, alimentação 3,3 V.
// Servo SG90: sinal no D5, vermelho no 5V, marrom no GND.
const uint8_t PIN_SERVO = 5;
Servo servo;

void moveServo(int angle) {
  servo.write(angle);
  delay(600);
}

void openAndClose() {
  servo.attach(PIN_SERVO);
  moveServo(150);
  delay(1000);
  moveServo(30);
  servo.detach();
}

const uint8_t PIN_SS = 9;
const uint8_t PIN_RST = 8;
const uint8_t PIN_ETH_CS = 10;
const uint8_t PIN_SD_CS = 4;
const uint8_t PIN_BUZZER = 3;

MFRC522 rfid(PIN_SS, PIN_RST);
String lastUid = "";
unsigned long lastSeenMs = 0;

void sendEvent(const __FlashStringHelper *name, const __FlashStringHelper *status) {
  Serial.print(F("{\"type\":\"test\",\"name\":\""));
  Serial.print(name);
  Serial.print(F("\",\"status\":\""));
  Serial.print(status);
  Serial.println(F("\"}"));
}

void sendVersion() {
  const byte version = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  // 0x00 ou 0xFF significa que o chip não respondeu pelo SPI.
  const bool ok = version == 0x91 || version == 0x92 || version == 0x88 || version == 0xB2;
  Serial.print(F("{\"type\":\"test\",\"name\":\"rfid\",\"status\":\"version\",\"ok\":"));
  Serial.print(ok ? F("true") : F("false"));
  Serial.print(F(",\"version\":\""));
  Serial.print(version, HEX);
  Serial.println(F("\"}"));
}

void beep(bool ok) {
  if (ok) {
    tone(PIN_BUZZER, 2000, 120);
    delay(160);
    tone(PIN_BUZZER, 2600, 160);
    delay(200);
  } else {
    tone(PIN_BUZZER, 400, 400);
    delay(450);
  }
  noTone(PIN_BUZZER);
  digitalWrite(PIN_BUZZER, LOW);
}

void setup() {
  Serial.begin(9600);
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
  pinMode(PIN_ETH_CS, OUTPUT);
  digitalWrite(PIN_ETH_CS, HIGH);
  pinMode(PIN_SD_CS, OUTPUT);
  digitalWrite(PIN_SD_CS, HIGH);
  SPI.begin();
  rfid.PCD_Init();
  delay(50);
  sendVersion();
}

void loop() {
  if (Serial.available()) {
    const char command = Serial.read();
    if (command == 'i') {
      sendEvent(F("ping"), F("ok"));
    } else if (command == 'z') {
      tone(PIN_BUZZER, 2000);
      delay(3000);
      noTone(PIN_BUZZER);
      digitalWrite(PIN_BUZZER, LOW);
      sendEvent(F("beep"), F("done"));
    } else if (command == 'd') {
      pinMode(PIN_BUZZER, OUTPUT);
      digitalWrite(PIN_BUZZER, HIGH);
      delay(3000);
      digitalWrite(PIN_BUZZER, LOW);
      sendEvent(F("led"), F("done"));
    } else if (command == 'm') {
      openAndClose();
      sendEvent(F("servo"), F("done"));
    } else if (command == 'v') {
      rfid.PCD_Init();
      delay(50);
      sendVersion();
    }
  }

  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) {
    return;
  }

  String uid = "";
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (i) uid += ':';
    if (rfid.uid.uidByte[i] < 0x10) uid += '0';
    uid += String(rfid.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();

  if (uid != lastUid || millis() - lastSeenMs > 1500) {
    Serial.print(F("{\"type\":\"test\",\"name\":\"rfid\",\"status\":\"card\",\"uid\":\""));
    Serial.print(uid);
    Serial.print(F("\",\"kind\":\""));
    Serial.print(rfid.PICC_GetTypeName(rfid.PICC_GetType(rfid.uid.sak)));
    Serial.println(F("\"}"));
    beep(true);
    openAndClose();
  }
  lastUid = uid;
  lastSeenMs = millis();
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();
}
