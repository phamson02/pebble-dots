#include "adpcm.h"

#include "util.h"

#define STEP_MIN 16
#define STEP_MAX 24576

static const uint8_t STEP_CHANGES[] = {57, 57, 57, 57, 77, 102, 128, 153};

uint8_t g_audio[AUDIO_BUFFER_SIZE];

Adpcm adpcm_start(void) { return (Adpcm){.step = STEP_MIN}; }

int16_t adpcm_decode(Adpcm* state, uint8_t code) {
  const int size = code & 7;
  const int change = state->step * (2 * size + 1) / 8;
  state->sample =
      clamp(state->sample + (code & 8 ? -change : change), INT16_MIN, INT16_MAX);
  state->step = clamp(state->step * STEP_CHANGES[size] / 64, STEP_MIN, STEP_MAX);
  return state->sample;
}

uint8_t adpcm_encode(Adpcm* state, int sample) {
  const int difference = clamp(sample, INT16_MIN, INT16_MAX) - state->sample;
  const uint8_t size = clamp(abs(difference) * 4 / state->step, 0, 7);
  const uint8_t code = difference < 0 ? size | 8 : size;
  adpcm_decode(state, code);
  return code;
}
