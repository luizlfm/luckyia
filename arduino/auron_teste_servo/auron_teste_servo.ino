#include <Servo.h>

// Servo SG90: sinal (laranja) no D5, vermelho no 5V, marrom no GND.
const uint8_t PIN_SERVO = 6;

Servo servo;

void sendEvent(const __FlashStringHelper *name, const __FlashStringHelper *status) {
  Serial.print(F("{\"type\":\"test\",\"name\":\""));
  Serial.print(name);
  Serial.print(F("\",\"status\":\""));
  Serial.print(status);
  Serial.println(F("\"}"));
}

void moveTo(int angle) {
  servo.write(angle);
  delay(700);
}

void setup() {
  Serial.begin(9600);
  sendEvent(F("servo"), F("ready"));
}

void loop() {
  if (!Serial.available()) {
    return;
  }
  const char command = Serial.read();
  if (command == 'i') {
    sendEvent(F("ping"), F("ok"));
  } else if (command == 'm') {
    servo.attach(PIN_SERVO);
    moveTo(90);
    moveTo(0);
    moveTo(180);
    moveTo(90);
    servo.detach();
    sendEvent(F("servo"), F("done"));
  }
}
