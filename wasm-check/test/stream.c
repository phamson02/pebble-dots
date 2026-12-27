// The real watch receiver and Dots decoder, with a simulated 16 kHz speaker.
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "playback.h"

static AppTimer callback;
static SpeakerStatus state;
static unsigned budget, total, requests;
static uint8_t sound[40000], pcm[160000];

AppTimer* app_timer_register(int delay, AppTimer fn, void* context) {
  assert(!callback && delay == 20);
  callback = fn;
  return &callback;
}
void app_timer_cancel(AppTimer* timer) { *timer = NULL; }
void playback_changed(void) {}
void playback_command(uint16_t id, bool stop) {
  if (!stop) requests++;
}
SpeakerStatus speaker_get_status(void) { return state; }
bool speaker_stream_open(int format, int volume) {
  assert(format == SpeakerPcmFormat_16kHz_16bit && volume == 100);
  total = 0;
  if (state != SpeakerStatusIdle) return false;
  state = SpeakerStatusPlaying;
  return true;
}
uint32_t speaker_stream_write(const void* data, uint32_t length) {
  assert(state == SpeakerStatusPlaying);
  unsigned n = length < budget ? length : budget;
  budget -= n;
  assert(total + n <= sizeof(pcm));
  memcpy(pcm + total, data, n);
  total += n;
  return n;
}
void speaker_stream_close(void) {
  assert(total == sizeof(pcm));
  state = SpeakerStatusDraining;
}
void speaker_stop(void) { state = SpeakerStatusIdle; }
static void tick(void) {
  AppTimer fn = callback;
  assert(fn);
  callback = NULL;
  budget = 640;  // Causes partial writes across most 512-byte PCM block boundaries.
  fn(NULL);
}
static void packet(int id, int index) {
  playback_receive(id, index, sound + index * 1900, index == 21 ? 100 : 1900, 0);
}
int main(int argc, char** argv) {
  FILE* input = fopen(argv[1], "rb");
  assert(input && fread(sound, 1, sizeof(sound), input) == sizeof(sound));
  fclose(input);
  playback_start(1);
  for (int i = 0; i < 60; ++i) tick();
  assert(requests == 2);
  packet(1, 0);
  playback_cancel();
  assert(!callback && state == SpeakerStatusIdle);
  playback_start(2);
  packet(1, 0);
  assert(state == SpeakerStatusIdle);
  int ms, index, clock = 0;
  while (scanf("%d %d", &ms, &index) == 2) {
    while (clock + 20 <= ms) {
      tick();
      clock += 20;
    }
    packet(2, index);
  }
  while (clock < 5000) {
    tick();
    clock += 20;
  }
  assert(state == SpeakerStatusDraining && playback_active());
  tick();
  assert(playback_active());
  state = SpeakerStatusIdle;
  tick();
  assert(!playback_active() && !callback && !strcmp(playback_status(), "Stream ended"));
  assert(fwrite(pcm, 1, total, stdout) == sizeof(pcm));
  playback_start(3);
  packet(3, 1);
  assert(!strcmp(playback_status(), "Bad packet"));
  playback_start(4);
  for (int i = 0; i < 600 && callback; i++) tick();
  assert(!strcmp(playback_status(), "No audio reply"));
  playback_start(5);
  packet(5, 0);
  for (int i = 0; i < 650 && callback; i++) tick();
  assert(!strcmp(playback_status(), "Link timeout"));
  playback_start(6);
  playback_receive(6, 0, NULL, 0, 1);
  assert(!strcmp(playback_status(), "Audio decode"));
  playback_start(7);
  for (int i = 0; i < 21; ++i) packet(7, i);
  assert(!strcmp(playback_status(), "Buffer full") && !callback);
}
