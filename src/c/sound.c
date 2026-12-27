#include "sound.h"

#include "adpcm.h"
#include "notice.h"
#include "phone.h"
#include "util.h"

#define BLOCK_SAMPLES 256
#define PLAY_MS 30
// Longer than the phone waits for a download.
#define EXPIRY_MS 30000
#define SPEAKER_MAX 100
#define VOLUME_KEY 2

static uint32_t s_received;
static uint32_t s_decoded;
static bool s_complete;
// Each request has its own number, and the phone repeats it. So packets of an old one can't matter.
static int32_t s_reading;
static bool s_wanted;
static int s_silent_ms;
static int16_t s_block[BLOCK_SAMPLES];
static uint32_t s_block_size;
static uint32_t s_block_written;
static Adpcm s_adpcm;
static int s_volume;
static AppTimer* s_timer;

// The speaker stops at 100%, so louder volumes amplify the samples.
static int16_t prv_amplify(int sample) {
  if (s_volume > SPEAKER_MAX) sample = sample * s_volume / SPEAKER_MAX;
  return clamp(sample, INT16_MIN, INT16_MAX);
}

static void prv_decode_block(void) {
  int count = 0;
  while (count < BLOCK_SAMPLES && s_decoded < s_received) {
    const uint8_t pair = g_audio[s_decoded++ % AUDIO_BUFFER_SIZE];
    s_block[count++] = prv_amplify(adpcm_decode(&s_adpcm, pair >> 4));
    s_block[count++] = prv_amplify(adpcm_decode(&s_adpcm, pair & 15));
  }
  s_block_size = count * sizeof(int16_t);
  s_block_written = 0;
}

static void prv_show_failure(void) { notice_show("Couldn't read aloud. Try again."); }

// Only the watch knows that it is silent, so it tells the phone too.
static void prv_silent(void* context) {
  s_timer = NULL;
  sound_cancel();
  prv_show_failure();
}

static void prv_play(void* context) {
  s_timer = NULL;
  if (!sound_playing()) return;
  while (true) {
    if (s_block_written == s_block_size) prv_decode_block();
    if (!s_block_size) break;
    s_block_written +=
        speaker_stream_write((uint8_t*)s_block + s_block_written, s_block_size - s_block_written);
    if (s_block_written < s_block_size) break;
  }
  if (!s_block_size) s_silent_ms += PLAY_MS;
  if (!s_block_size && s_complete) {
    s_wanted = false;
    speaker_stream_close();
  } else if (s_silent_ms >= EXPIRY_MS) {
    prv_silent(NULL);
  } else {
    s_timer = app_timer_register(PLAY_MS, prv_play, NULL);
  }
}

void sound_read(int32_t number) {
  sound_stop();
  s_wanted = phone_speak(number, ++s_reading);
  if (s_wanted) {
    vibes_short_pulse();
    s_timer = app_timer_register(EXPIRY_MS, prv_silent, NULL);
  } else {
    prv_show_failure();
  }
}

void sound_receive(int32_t reading, const uint8_t* data, uint16_t length, bool first, bool last) {
  if (!s_wanted) {
    // The phone missed that its reading was cancelled.
    phone_speak(0, s_reading);
    return;
  }
  if (reading != s_reading) return;
  if (first) {
    s_volume = sound_volume();
    const int volume = clamp(s_volume, 0, SPEAKER_MAX);
    if (!speaker_stream_open(SpeakerPcmFormat_16kHz_16bit, volume)) return;
    s_received = s_decoded = 0;
    s_block_size = s_block_written = 0;
    s_adpcm = adpcm_start();
  }
  if (!sound_playing()) return;
  for (int i = 0; i < length; i++) g_audio[s_received++ % AUDIO_BUFFER_SIZE] = data[i];
  s_complete = last;
  s_silent_ms = 0;
  if (first) {
    cancel_timer(&s_timer);
    prv_play(NULL);
  }
}

void sound_stop(void) {
  cancel_timer(&s_timer);
  s_wanted = false;
  speaker_stop();
}

void sound_cancel(void) {
  // The speaker can still play its last sound after the reading is complete.
  const bool wanted = s_wanted;
  sound_stop();
  if (wanted) phone_speak(0, s_reading);
}

void sound_ended(int32_t reading, bool failed) {
  if (reading != s_reading || !s_wanted) return;
  sound_stop();
  if (failed) prv_show_failure();
}

// Sound proves that the phone got the request, even if its acknowledgement is lost.
void sound_request_failed(int32_t reading) {
  if (!sound_playing()) sound_ended(reading, true);
}

bool sound_playing(void) { return speaker_get_status() != SpeakerStatusIdle; }

int sound_volume(void) {
  return persist_exists(VOLUME_KEY) ? persist_read_int(VOLUME_KEY) : SPEAKER_MAX;
}

void sound_set_volume(int volume) {
  s_volume = volume;
  persist_write_int(VOLUME_KEY, volume);
  speaker_set_volume(clamp(volume, 0, SPEAKER_MAX));
}
