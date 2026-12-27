#include "playback.h"

#include "../../../src/c/adpcm.h"

#define CHUNK 1900
#define TOTAL 40000
#define TICK_MS 20
#define TIMEOUT_MS 12000

static uint16_t session;
static AppTimer* timer;
static const char* status;
static bool opened, draining;
static int received, decoded, stalled;
static Adpcm decoder;
static int16_t block[256];
static uint32_t written, size;

static void update(const char* message) {
  status = message;
  playback_changed();
}

static void finish(const char* message, bool cancel) {
  if (timer) app_timer_cancel(timer);
  timer = NULL;
  if (cancel) {
    if (opened) speaker_stop();
    playback_command(session, true);
  }
  session = 0;
  update(message);
}

bool playback_active(void) { return session != 0; }
const char* playback_status(void) { return status; }

void playback_cancel(void) {
  if (session)
    finish("Stopped", true);
  else
    status = NULL;
}

static void fill(void) {
  int n = 0;
  while (n < 256 && decoded < received) {
    uint8_t pair = g_audio[decoded++ % AUDIO_BUFFER_SIZE];
    block[n++] = adpcm_decode(&decoder, pair >> 4);
    block[n++] = adpcm_decode(&decoder, pair & 15);
  }
  size = n * sizeof(int16_t);
  written = 0;
}

static void tick(void* context) {
  timer = NULL;
  stalled += TICK_MS;
  if (stalled >= TIMEOUT_MS) {
    finish(!opened                      ? "No audio reply"
           : draining || written < size ? "Speaker timeout"
                                        : "Link timeout",
           true);
    return;
  }
  if (!opened) {
    if (stalled % 1000 == 0) playback_command(session, false);
  } else if (draining) {
    if (speaker_get_status() == SpeakerStatusIdle) {
      finish("Stream ended", false);
      return;
    }
  } else {
    if (speaker_get_status() == SpeakerStatusIdle) {
      finish("Speaker stopped", true);
      return;
    }
    while (true) {
      if (written == size) fill();
      if (!size) break;
      uint32_t accepted = speaker_stream_write((uint8_t*)block + written, size - written);
      if (accepted) stalled = 0;
      written += accepted;
      if (written < size) break;
    }
    // Keep the PCM block across partial writes, including the last block.
    if (decoded == TOTAL && written == size) {
      speaker_stream_close();
      draining = true;
    }
  }
  timer = app_timer_register(TICK_MS, tick, NULL);
  if (!timer) finish("Timer error", true);
}

void playback_start(uint16_t id) {
  if (session || !id) return;
  session = id;
  opened = draining = false;
  received = decoded = stalled = 0;
  size = written = 0;
  decoder = adpcm_start();
  update("Waiting for audio");
  playback_command(session, false);
  tick(NULL);
}

void playback_receive(int id, int index, const uint8_t* data, int length, int error) {
  if (!session || session != id || received == TOTAL) return;
  if (error > 0) {
    finish(error == 1 ? "Audio decode" : "Transfer failed", true);
    return;
  }
  if (index >= 0 && index < received / CHUNK) return;
  int expected = TOTAL - received < CHUNK ? TOTAL - received : CHUNK;
  if (index != received / CHUNK || length != expected || !data) {
    finish("Bad packet", true);
    return;
  }
  if (received - decoded + length > AUDIO_BUFFER_SIZE) {
    finish("Buffer full", true);
    return;
  }
  if (!opened) {
    opened = speaker_stream_open(SpeakerPcmFormat_16kHz_16bit, 100);
    if (!opened) {
      finish("Speaker busy", true);
      return;
    }
    update("Playing");
  }
  for (int i = 0; i < length; ++i) g_audio[received++ % AUDIO_BUFFER_SIZE] = data[i];
  stalled = 0;
}
