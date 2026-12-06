const byte TRIG_PIN = A1;
const byte ECHO_PIN = A2;

void setup() {
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  digitalWrite(TRIG_PIN, LOW);

  Serial.begin(9600);
}

void loop() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  const unsigned long duration = pulseIn(ECHO_PIN, HIGH, 30000UL);

  if (duration == 0) {
    Serial.println("{\"type\":\"distance\",\"cm\":null}");
  } else {
    const float distanceCm = duration * 0.0343f / 2.0f;
    Serial.print("{\"type\":\"distance\",\"cm\":");
    Serial.print(distanceCm, 1);
    Serial.println("}");
  }

  delay(250);
}
