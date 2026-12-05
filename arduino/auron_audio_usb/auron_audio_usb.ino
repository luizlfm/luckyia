#include <Arduino.h>
#include <avr/interrupt.h>

const uint8_t AUDIO_PIN = 3;
const uint8_t BLOCK_SIZE = 64;
volatile uint8_t samples[256];
volatile uint8_t writeIndex = 0;
volatile uint8_t readIndex = 0;
volatile uint8_t used = 0;
uint8_t remaining = 0;

ISR(TIMER1_COMPA_vect) {
  if (used > 0) {
    OCR2B = samples[readIndex++];
    used--;
  } else {
    OCR2B = 128;
  }
}

void setup() {
  pinMode(AUDIO_PIN, OUTPUT);
  // Fast PWM no D3, aproximadamente 62,5 kHz; Timer1 fornece amostras a 8 kHz.
  TCCR2A = _BV(COM2B1) | _BV(WGM21) | _BV(WGM20);
  TCCR2B = _BV(CS20);
  OCR2B = 128;
  TCCR1A = 0;
  TCCR1B = _BV(WGM12) | _BV(CS10);
  OCR1A = 1999;
  TIMSK1 = _BV(OCIE1A);
  Serial.begin(115200);
}

void loop() {
  if (remaining == 0) {
    uint8_t queued;
    noInterrupts();
    queued = used;
    interrupts();
    if (queued <= 160) {
      remaining = BLOCK_SIZE;
      Serial.write('R');
    }
  }

  while (remaining > 0 && Serial.available() > 0) {
    uint8_t sample = Serial.read();
    noInterrupts();
    samples[writeIndex++] = sample;
    used++;
    interrupts();
    remaining--;
  }
}
