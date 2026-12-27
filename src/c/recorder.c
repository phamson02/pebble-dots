#include "recorder.h"

#include "adpcm.h"
#include "phone.h"
#include "profile.h"
#include "util.h"

#define PACKET_MIN 800
#define PACKET_MAX (QUESTION_SIZE - 296)
#define SEND_MS 100
#define GAIN 3

static Adpcm s_adpcm;
static uint32_t s_recorded;
static uint32_t s_sent;
static uint32_t s_packet_length;
static bool s_sending;
static int32_t s_index;
static bool s_phone_ready;
static AppTimer* s_timer;
static void (*s_failed)(const char* error);
static void (*s_flushed)(void);

static void prv_send(void) {
  const uint32_t waiting = s_recorded - s_sent;
  if (!s_phone_ready || s_sending) return;
  if (!waiting && s_flushed) {
    void (*flushed)(void) = s_flushed;
    recorder_cancel();
    flushed();
    return;
  }
  if (waiting < (mic_capture_is_active() ? PACKET_MIN : 1)) return;
  const uint32_t start = s_sent % AUDIO_BUFFER_SIZE;
  // A missing ACK can mean the phone already decoded this index. Retry
  // the same bytes even if the microphone has appended more samples.
  const uint32_t length =
      s_packet_length ? s_packet_length : MIN(MIN(waiting, PACKET_MAX), AUDIO_BUFFER_SIZE - start);
  if (phone_sound(g_audio + start, length, s_index)) {
    s_packet_length = length;
    s_sending = true;
    profile_once(FirstAudioSent);
  }
}

static void prv_tick(void* context) {
  s_timer = app_timer_register(SEND_MS, prv_tick, NULL);
  prv_send();
}

static void prv_data(const int16_t* samples, size_t count, void* context) {
  if (!s_recorded) profile_once(FirstSample);
  if (s_recorded - s_sent + count / 2 > AUDIO_BUFFER_SIZE) {
    s_failed("Check your phone connection");
    return;
  }
  for (size_t i = 0; i + 1 < count; i += 2) {
    const uint8_t first = adpcm_encode(&s_adpcm, samples[i] * GAIN);
    g_audio[s_recorded++ % AUDIO_BUFFER_SIZE] =
        first << 4 | adpcm_encode(&s_adpcm, samples[i + 1] * GAIN);
  }
}

static void prv_stopped(MicCaptureStopReason reason, void* context) {
  s_failed("Recording interrupted");
}

MicCaptureStartResult recorder_start(void (*failed)(const char* error)) {
  recorder_cancel();
  s_failed = failed;
  s_adpcm = adpcm_start();
  const MicCaptureHandlers handlers = {.data = prv_data, .stopped = prv_stopped};
  const MicCaptureStartResult result = mic_capture_start(handlers, NULL);
  profile_mic(result);
  if (result != MicCaptureStartOk) return result;
  app_comm_set_sniff_interval(SNIFF_INTERVAL_REDUCED);
  s_timer = app_timer_register(SEND_MS, prv_tick, NULL);
  return result;
}

void recorder_stop(void) { mic_capture_stop(); }

void recorder_cancel(void) {
  recorder_stop();
  cancel_timer(&s_timer);
  s_flushed = NULL;
  s_recorded = s_sent = s_packet_length = 0;
  s_sending = false;
  s_index = 0;
  app_comm_set_sniff_interval(SNIFF_INTERVAL_NORMAL);
}

void recorder_flush(void (*sent)(void)) {
  s_flushed = sent;
  prv_send();
}

bool recorder_busy(void) { return s_recorded != s_sent; }

void recorder_phone_ready(void) {
  s_phone_ready = true;
  prv_send();
}

void recorder_packet_done(bool sent) {
  if (sent && s_sending) {
    profile_once(FirstAudioAck);
    s_sent += s_packet_length;
    s_packet_length = 0;
    s_index++;
  }
  s_sending = false;
  if (sent) prv_send();
}
