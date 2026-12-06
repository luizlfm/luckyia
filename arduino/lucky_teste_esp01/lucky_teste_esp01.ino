#include <SoftwareSerial.h>

// ESP-01: TX do módulo -> D6 (RX do Arduino); RX do módulo <- D7 (TX do Arduino) via divisor de tensão.
SoftwareSerial esp(6, 7);

const long BAUDS[] = {115200, 57600, 9600};

void sendEvent(const __FlashStringHelper *name, const __FlashStringHelper *status) {
  Serial.print(F("{\"type\":\"test\",\"name\":\""));
  Serial.print(name);
  Serial.print(F("\",\"status\":\""));
  Serial.print(status);
  Serial.println(F("\"}"));
}

String readReply(unsigned long timeoutMs) {
  String reply = "";
  const unsigned long start = millis();
  while (millis() - start < timeoutMs && reply.length() < 120) {
    while (esp.available() && reply.length() < 120) {
      const char c = esp.read();
      reply += (c >= 32 && c < 127 && c != '"' && c != '\\') ? c : ' ';
    }
  }
  reply.trim();
  return reply;
}

void espTest() {
  for (uint8_t i = 0; i < 3; i++) {
    esp.begin(BAUDS[i]);
    delay(50);
    while (esp.available()) esp.read();
    esp.print(F("AT\r\n"));
    const String reply = readReply(700);
    if (reply.indexOf(F("OK")) >= 0) {
      esp.print(F("AT+GMR\r\n"));
      const String version = readReply(900);
      Serial.print(F("{\"type\":\"test\",\"name\":\"esp\",\"status\":\"ok\",\"baud\":"));
      Serial.print(BAUDS[i]);
      Serial.print(F(",\"info\":\""));
      Serial.print(version);
      Serial.println(F("\"}"));
      return;
    }
  }
  sendEvent(F("esp"), F("mute"));
}

void setup() {
  Serial.begin(9600);
}

void loop() {
  if (!Serial.available()) return;
  const char command = Serial.read();
  if (command == 'i') {
    sendEvent(F("ping"), F("ok"));
  } else if (command == 'a') {
    espTest();
  }
}
