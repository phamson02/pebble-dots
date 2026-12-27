#include "profile.h"

#ifdef DOTS_PROFILE
static uint32_t s_start;
static int s_result = -1;
static int s_ms[BootEvents];
static int32_t s_answer, s_turn;
static AppTimer* s_report;

static uint32_t prv_now(void) {
  time_t seconds;
  uint16_t ms;
  time_ms(&seconds, &ms);
  return (uint32_t)seconds * 1000 + ms;
}

// Keep logging out of the first frame and microphone callbacks. A late
// milestone schedules a fresh snapshot. Missing events stay at -1.
static void prv_report(void* context) {
  s_report = NULL;
  APP_LOG(APP_LOG_LEVEL_INFO, "Dots boot result=%d window=%d mic=%d frame=%d sample=%d", s_result,
          s_ms[WindowLoaded], s_ms[MicStarted], s_ms[FirstFrame], s_ms[FirstSample]);
  APP_LOG(APP_LOG_LEVEL_INFO, "Dots boot ready=%d chat=%d tx=%d ack=%d heap=%u", s_ms[PhoneReady],
          s_ms[FirstChat], s_ms[FirstAudioSent], s_ms[FirstAudioAck], (unsigned)heap_bytes_free());
}

void profile_start(void) {
  s_start = prv_now();
  for (int i = 0; i < BootEvents; ++i) s_ms[i] = -1;
  s_report = app_timer_register(1800, prv_report, NULL);
}

void profile_once(BootEvent event) {
  if (s_ms[event] >= 0) return;
  s_ms[event] = prv_now() - s_start;
  if (!s_report) s_report = app_timer_register(500, prv_report, NULL);
}

void profile_mic(MicCaptureStartResult result) {
  s_result = result;
  if (result == MicCaptureStartOk) profile_once(MicStarted);
}

void profile_turn(const char* event, int32_t turn) {
  APP_LOG(APP_LOG_LEVEL_INFO, "Dots timing watch %s turn=%ld ms=%lu", event, (long)turn,
          (unsigned long)(prv_now() - s_start));
}

void profile_answer(int32_t turn, int32_t number) {
  s_turn = turn;
  s_answer = number;
  profile_turn("answer", turn);
}

void profile_drawn(int32_t number) {
  if (!s_answer || s_answer != number) return;
  s_answer = 0;
  profile_turn("drawn", s_turn);
}
#endif
