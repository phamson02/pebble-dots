#pragma once

#include "chat_types.h"
#include "watch.h"

typedef struct {
  void (*ready)(bool is_ios);
  void (*clear)(void);
  void (*remove)(int32_t number);
  void (*name)(const char* name);
  void (*color)(int32_t color);
  void (*transcript)(int32_t turn, const char* text);
  void (*status)(int32_t turn, State state, const char* emoji);
  void (*read_receipt)(int32_t turn);
  void (*reaction)(int32_t turn, int32_t number, const char* emoji, bool live);
  void (*error)(int32_t turn, const char* error);
  void (*history)(HistoryStatus status);
  void (*older)(bool mine, const char* text, int32_t number, time_t sent, int32_t after);
  bool (*latest)(int32_t turn, bool mine, const char* text, int32_t number, time_t sent, bool edit);
  void (*sound)(int32_t reading, const uint8_t* data, uint16_t length, bool first, bool last);
  void (*reading_ended)(int32_t reading, bool failed);
  // The phone didn't acknowledge the request.
  void (*reading_failed)(int32_t reading);
  void (*send_failed)(int32_t turn);
  void (*history_failed)(void);
  void (*packet_done)(bool sent);
} PhoneHandlers;

void phone_open(PhoneHandlers handlers);
bool phone_ask(int32_t turn, const char* text, int32_t reply_to);
void phone_refresh(int32_t turn);
bool phone_speak(int32_t number, int32_t reading);
bool phone_sound(const uint8_t* data, uint16_t length, int32_t index);
bool phone_older(void);
