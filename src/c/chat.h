#pragma once

#include <pebble.h>

typedef enum {
  StateIdle,
  StateSending,
  StateSent,
  StateTyping,
  StateFailed,
} State;

typedef enum {
  HistorySetup = -2,
  HistoryFailed = -1,
  HistoryEnd = 0,
  HistoryMore = 1,
} HistoryStatus;

void chat_load(Window* window, ClickHandler select);
void chat_unload(Window* window);
State chat_state(void);
bool chat_waiting(void);
bool chat_needs_setup(void);
void chat_set_needs_setup(bool needs_setup);
void chat_set_state(State state);
void chat_fail(const char* error);
bool chat_add_question(const char* text);
bool chat_show_answer(const char* text);
void chat_prepend(bool mine, const char* text);
void chat_finish_history(HistoryStatus status);
