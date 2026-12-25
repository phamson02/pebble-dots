#pragma once

#include "chat_types.h"

typedef void (*ReadAloud)(int32_t number);
typedef void (*Reply)(const char* text, int32_t number);

typedef struct {
  ClickHandler select;
  ClickHandler listen;
  ClickHandler back;
  ReadAloud read_aloud;
  Reply reply;
  bool (*older)(void);
} ChatHandlers;

void chat_load(Window* window, ChatHandlers handlers);
void chat_unload(Window* window);
State chat_state(void);
bool chat_sending(void);
bool chat_waiting(void);
bool chat_needs_setup(void);
void chat_set_needs_setup(bool needs_setup);
void chat_set_state(State state);
void chat_set_emoji(const char* emoji);
void chat_fail(const char* error);
bool chat_add_question(const char* text, int32_t turn);
void chat_open_selected(void);
void chat_collapse(void);
void chat_refresh(void);
void chat_appear(Window* window);
void chat_disappear(Window* window);
bool chat_show_latest(bool mine, const char* text, int32_t number, time_t sent, bool current,
                      bool quiet);
void chat_clear(void);
void chat_remove(int32_t number);
void chat_show_history(bool mine, const char* text, int32_t number, time_t time, int32_t after);
void chat_finish_history(HistoryStatus status);
