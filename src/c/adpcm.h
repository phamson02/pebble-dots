#pragma once

#include <stdint.h>

// Yamaha ADPCM: each sample is 4 bits, a sign and a size relative to the previous sample.
// adpcm.js does the same on the phone.
typedef struct {
  int sample;
  int step;
} Adpcm;

Adpcm adpcm_start(void);
int16_t adpcm_decode(Adpcm* state, uint8_t code);
uint8_t adpcm_encode(Adpcm* state, int sample);
