#pragma once

#include <pebble.h>

#ifdef DOTS_PROFILE
typedef enum {
  WindowLoaded,
  MicStarted,
  FirstFrame,
  FirstSample,
  PhoneReady,
  FirstChat,
  FirstAudioSent,
  FirstAudioAck,
  BootEvents
} BootEvent;

void profile_start(void);
void profile_mic(MicCaptureStartResult result);
void profile_once(BootEvent event);
void profile_turn(const char* event, int32_t turn);
void profile_answer(int32_t turn, int32_t number);
void profile_drawn(int32_t number);
#else
#define profile_mic(result) ((void)0)
#define profile_start() ((void)0)
#define profile_once(event) ((void)0)
#define profile_turn(event, turn) ((void)0)
#define profile_answer(turn, number) ((void)0)
#define profile_drawn(number) ((void)0)
#endif
