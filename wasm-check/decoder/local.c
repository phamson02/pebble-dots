#include <opus.h>
#include <stdint.h>
_Alignas(16) static unsigned char state[20480];
static unsigned char inbuf[4096];
static float pcm[1920];
#define EXPORT(s) __attribute__((export_name(s)))
EXPORT("input") unsigned char* input(void) { return inbuf; }
EXPORT("output") float* output(void) { return pcm; }
EXPORT("init") int init(void) {
  if (opus_decoder_get_size(1) > sizeof state) return -8;
  return opus_decoder_init((OpusDecoder*)state, 16000, 1);
}
EXPORT("decode") int decode(int n) {
  if (n < 1 || n > sizeof inbuf) return -1;
  return opus_decode_float((OpusDecoder*)state, inbuf, n, pcm, 1920, 0);
}
