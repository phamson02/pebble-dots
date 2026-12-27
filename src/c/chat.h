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
bool chat_needs_setup(void);
void chat_set_needs_setup(bool needs_setup);
// Without the phone, the Dot shuts its eyes and nothing can be sent.
bool chat_away(void);
void chat_set_away(bool away);
void chat_show_end(void);
void chat_status_changed(void);
void chat_set_emoji(const char* emoji);
void chat_show_error(const char* error);
bool chat_add_question(const char* text, int32_t turn);
void chat_open_selected(void);
void chat_collapse(void);
void chat_refresh(void);
void chat_appear(Window* window);
void chat_disappear(Window* window);

// Store before resolving the question. Show it after the question state is up to date.
typedef enum { ChatAdded, ChatUpdated, ChatIgnored, ChatNoRoom } ChatChange;
ChatChange chat_store_latest(bool mine, const char* text, int32_t number, time_t sent, bool edit);
ChatChange chat_store_reaction(int32_t number, const char* emoji);
void chat_show_latest(bool mine, bool first, bool answer);
// For a new reaction. It can be the whole answer.
void chat_show_reaction(bool answer);
void chat_clear(void);
void chat_remove(int32_t number);
void chat_show_history(bool mine, const char* text, int32_t number, time_t time, int32_t after);
void chat_finish_history(HistoryStatus status);
